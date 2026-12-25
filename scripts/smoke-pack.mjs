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
const json = JSON.stringify(toJson(parseType('struct<a:array<int>>')));
if (json !== expected) throw new Error('Unexpected output: ' + json);
if (safeParseType('array<').ok) throw new Error('Expected a parse error');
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
		`const { parser, parseType, safeParseType, toJson } = require('json-column-parser');
const deep = require('json-column-parser/lib/src/utils/parseColumn.util');
${checks}`
	);
	writeFileSync(
		join(dir, 'check.mjs'),
		`import { parser, parseType, safeParseType, toJson } from 'json-column-parser';
import deep from 'json-column-parser/lib/src/utils/parseColumn.util.js';
${checks}`
	);
	run('node check.cjs');
	run('node check.mjs');
	const output = run('npx --no-install json-column-parser convert int --to trino');
	if (output !== 'integer') throw new Error('Unexpected output: ' + output);
	console.log('Packed package works with require, import, deep paths and npx');
} finally {
	rmSync(dir, { recursive: true, force: true });
}
