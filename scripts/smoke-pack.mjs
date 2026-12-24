// Packs the project, installs it into an empty project and uses it the way a user would.
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'json-column-parser-'));
const run = (command, cwd = dir) =>
	execSync(command, { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
		.toString()
		.trim();

const checks = `
const expected = '{"a":["int"]}';
for (const parse of [parser.parseColumnType, deep.parseColumnType]) {
	const actual = JSON.stringify(parse('struct<a:array<int>>'));
	if (actual !== expected) throw new Error('Unexpected output: ' + actual);
}
`;

try {
	run('npm run build', process.cwd());
	const [{ filename }] = JSON.parse(
		run(
			`npm pack --json --ignore-scripts --pack-destination "${dir}"`,
			process.cwd()
		)
	);
	writeFileSync(join(dir, 'package.json'), '{"private":true}');
	run(`npm install --no-audit --no-fund "./${filename}"`);

	writeFileSync(
		join(dir, 'check.cjs'),
		`const { parser } = require('json-column-parser');
const deep = require('json-column-parser/lib/src/utils/parseColumn.util');
${checks}`
	);
	writeFileSync(
		join(dir, 'check.mjs'),
		`import { parser } from 'json-column-parser';
import deep from 'json-column-parser/lib/src/utils/parseColumn.util.js';
${checks}`
	);
	run('node check.cjs');
	run('node check.mjs');
	console.log('Packed package works with require, import and deep paths');
} finally {
	rmSync(dir, { recursive: true, force: true });
}
