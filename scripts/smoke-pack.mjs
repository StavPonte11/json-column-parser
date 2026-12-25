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
const write = (name, content) => writeFileSync(join(dir, name), content);

const checks = `
const expected = '{"a":["int"]}';
for (const actual of [
	parser.parseColumnType('struct<a:array<int>>'),
	toJson(parseType('struct<a:array<int>>'))
]) {
	if (JSON.stringify(actual) !== expected) throw new Error('Unexpected: ' + JSON.stringify(actual));
}
if (safeParseType('array<').ok) throw new Error('Expected a parse error');
`;
const names = '{ parser, parseType, safeParseType, toJson }';

const types = `
import { flatten, parser, parseType, JSONType, TypeNode, types } from 'json-column-parser';
import type { JSONType as Deep } from 'json-column-parser/lib/common/types/type.common';
const node: TypeNode = parseType('int');
const json: JSONType = parser.parseColumnType('int');
const same: Deep = json;
const old: types.JSONType = same;
const paths: string[] = flatten(node).map(({ path }) => path);
export { old, paths };
`;

try {
	run('npm run build', process.cwd());
	const [{ filename }] = JSON.parse(
		run(
			`npm pack --json --ignore-scripts --pack-destination "${dir}"`,
			process.cwd()
		)
	);
	write('package.json', '{"private":true}');
	run(`npm install --no-audit --no-fund "./${filename}"`);

	write('check.cjs', `const ${names} = require('json-column-parser');${checks}`);
	write(
		'check.mjs',
		`import ${names} from 'json-column-parser';
import { createRequire } from 'node:module';
${checks}
if (!import.meta.resolve('json-column-parser').endsWith('.mjs')) {
	throw new Error('Expected the ES module');
}
let code;
try {
	createRequire(import.meta.url)('json-column-parser/lib/src/index.js');
} catch (error) {
	code = error.code;
}
if (code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw new Error('Inner files are exposed');
`
	);
	run('node check.cjs');
	run('node check.mjs');

	// Each way in which TypeScript finds the types of a package.
	write('types.ts', types);
	write('types.mts', types);
	const tsc = `node "${join(process.cwd(), 'node_modules/typescript/bin/tsc')}" --noEmit --strict --target es2022`;
	run(`${tsc} --module nodenext types.ts types.mts`);
	run(`${tsc} --module esnext --moduleResolution bundler types.ts`);
	run(`${tsc} --module commonjs --moduleResolution node10 types.ts`);

	const output = run('npx --no-install json-column-parser convert int --to trino');
	if (output !== 'integer') throw new Error('Unexpected output: ' + output);
	console.log('Packed package works with require, import, TypeScript and npx');
} finally {
	rmSync(dir, { recursive: true, force: true });
}
