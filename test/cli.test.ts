import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../src/cli/runCli';

const cli = (args: Array<string>, stdin = '') => {
	let out = '';
	let err = '';
	const code = runCli(args, {
		readStdin: () => stdin,
		out: text => (out += text),
		err: text => (err += text)
	});
	return { code, out, err };
};

describe('command line', () => {
	const directory = mkdtempSync(join(tmpdir(), 'jcp-cli-'));
	const file = (name: string, content: string) => {
		const path = join(directory, name);
		writeFileSync(path, content);
		return path;
	};
	afterAll(() => rmSync(directory, { recursive: true }));

	it('parses an argument, a file or stdin', () => {
		const expected = { code: 0, out: 'struct<\n  a: int\n>\n', err: '' };
		expect(cli(['parse', 'struct<a:int>'])).toEqual(expected);
		expect(cli(['parse'], 'struct<a:int>\n')).toEqual(expected);
		expect(cli(['parse', '-'], 'struct<a:int>')).toEqual(expected);
		expect(cli(['parse', '--file', file('t', '\uFEFFstruct<a:int>\n')])).toEqual(expected);
		expect(JSON.parse(cli(['parse', 'int', '--json']).out)).toEqual({
			kind: 'primitive',
			name: 'int',
			params: []
		});
	});

	it('lists fields', () => {
		expect(cli(['flatten', 'row(id bigint, tags array(varchar))', '--from', 'trino']).out).toBe(
			'id      bigint\ntags[]  varchar\n'
		);
		expect(JSON.parse(cli(['flatten', 'struct<a:int>', '--json']).out)).toEqual([
			{ path: 'a', type: 'int' }
		]);
	});

	it('lists a very large number of fields', () => {
		const names = Array.from({ length: 200000 }, (_, i) => `f${i}:int`);
		expect(cli(['flatten'], `struct<${names.join(',')}>`).code).toBe(0);
	});

	it('converts to dialects, schemas and code, with warnings apart from the output', () => {
		expect(cli(['convert', 'map<string,int>', '--to', 'bigquery'])).toEqual({
			code: 0,
			out: 'ARRAY<STRUCT<key STRING, value INT64>>\n',
			err: 'Warning: map becomes an array of key and value structs\n'
		});
		expect(cli(['convert', 'struct<a:int>', '--to', 'typescript', '--name', 'Row']).out).toBe(
			'export interface Row {\n  a: number | null;\n}\n'
		);
		expect(cli(['convert', 'int', '--to', 'zod']).out).toContain('z.int32()');
		expect(JSON.parse(cli(['convert', 'int', '--to', 'avro']).out)).toBe('int');
		expect(JSON.parse(cli(['convert', 'int', '--to', 'json-schema']).out)).toMatchObject({
			type: 'integer'
		});
		expect(
			cli(['convert', '{"type":"array","items":"long"}', '--from', 'avro', '--to', 'trino']).out
		).toBe('array(bigint)\n');
		expect(
			JSON.parse(cli(['convert', 'int', '--to', 'trino', '--json']).out)
		).toEqual({ output: 'integer', warnings: [] });
	});

	it('compares files and fails only on breaking changes', () => {
		const before = file('before', 'struct<a:int,b:int>');
		const wider = file('wider', 'struct<a:bigint,b:int>');
		const removed = file('removed', 'struct<a:int>');
		expect(cli(['diff', before, before])).toEqual({ code: 0, out: 'No changes\n', err: '' });
		expect(cli(['diff', before, wider])).toEqual({
			code: 0,
			out: 'ok  type  a  int -> bigint\n',
			err: ''
		});
		expect(cli(['diff', before, removed])).toEqual({
			code: 1,
			out: 'BREAKING  removed  b  int\n',
			err: ''
		});
		expect(cli(['diff', before, '-'], 'struct<a:int>').code).toBe(1);
		expect(JSON.parse(cli(['diff', before, removed, '--json']).out)).toHaveLength(1);
	});

	it('points to the place of a syntax error', () => {
		expect(cli(['parse', 'struct<a:int>>'])).toEqual({
			code: 2,
			out: '',
			err: 'Expected end of input but found ">" at position 13\n  struct<a:int>>\n               ^\n'
		});
		const long = `struct<${'x:int,'.repeat(100)}>`;
		const [, line, caret] = cli(['parse', long]).err.split('\n');
		expect(line.length).toBeLessThan(90);
		expect(line[caret.indexOf('^')]).toBe('>');
	});

	it.each([
		[['nope'], 'Unknown command'],
		[['parse', '--wat'], '--wat'],
		[['parse', 'int', 'int'], 'one type'],
		[['parse', 'int', '--from', 'oracle'], 'oracle'],
		[['convert', 'int'], '--to'],
		[['convert', 'int', '--to', 'xml'], 'xml'],
		[['diff', 'a'], 'two files'],
		[['diff', '-', '-'], 'two files'],
		[['diff', '/does/not/exist', '/x'], '/does/not/exist'],
		[['convert', '{', '--from', 'avro', '--to', 'hive'], 'JSON']
	])('explains the problem with %j', (args, message) => {
		const { code, out, err } = cli(args);
		expect([code, out]).toEqual([2, '']);
		expect(err).toContain(message);
	});

	it('prints help', () => {
		for (const args of [['--help'], ['parse', '-h']]) {
			expect(cli(args)).toMatchObject({ code: 0, err: '' });
			expect(cli(args).out).toContain('Usage');
		}
		expect(cli([])).toMatchObject({ code: 2, out: '' });
	});
});
