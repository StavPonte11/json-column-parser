import * as ts from 'typescript';
import * as zod from 'zod';
import {
	CodeOptions,
	Dialect,
	parseType,
	toTypeScript,
	toZod
} from '../src/index';

const TYPE =
	'struct<id:bigint,`first name`:string comment \'evil */ comment\',price:decimal(10,2),tags:array<string>,scores:map<string,int>,at:timestamp,u:uniontype<int,string>>';

/** Compile code with the real compiler and return its errors. */
const compile = (code: string): Array<string> => {
	const file = 'generated.ts';
	const host = ts.createCompilerHost({});
	const { getSourceFile } = host;
	host.getSourceFile = (name, version) =>
		name === file
			? ts.createSourceFile(name, code, version)
			: getSourceFile(name, version);
	const program = ts.createProgram(
		[file],
		{ strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2020 },
		host
	);
	return ts
		.getPreEmitDiagnostics(program)
		.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'));
};

const schemaOf = (input: string, options?: CodeOptions & { dialect?: Dialect }) => {
	const code = toZod(parseType(input, options), options);
	const js = code
		.replace(/^import .*$/m, '')
		.replace(/^export type .*$/m, '')
		.replace('export const Schema =', 'return');
	return new Function('z', js)(zod.z) as zod.ZodType;
};
const accepts = (schema: zod.ZodType, value: unknown) =>
	schema.safeParse(value).success;

describe('toTypeScript', () => {
	it('writes an interface for a struct', () => {
		expect(toTypeScript(parseType(TYPE), { name: 'Order' })).toBe(`export interface Order {
  id: string | null;
  /** evil *\\/ comment */
  'first name': string | null;
  price: string | null;
  tags: Array<string | null> | null;
  scores: Record<string, number | null> | null;
  at: string | null;
  u: number | string | null;
}
`);
	});

	it('writes a type alias for other types, with nested objects', () => {
		expect(
			toTypeScript(parseType('array<struct<a:struct<b:bigint>>>'), {
				nullable: false,
				bigint: 'bigint'
			})
		).toBe(`export type Schema = Array<{
  a: {
    b: bigint;
  };
}>;
`);
	});

	it('follows the nullability rules of the dialect', () => {
		const write = (input: string, dialect: Dialect) =>
			toTypeScript(parseType(input, { dialect }), { dialect });
		expect(write('struct<a int not null>', 'spark')).toContain('a: number;');
		expect(write('Tuple(a Int8, b Nullable(Int8))', 'clickhouse')).toContain(
			'a: number;\n  b: number | null;'
		);
	});

	it('uses tuples for unnamed fields and literals for enums', () => {
		expect(
			toTypeScript(parseType('row(bigint, x varchar)', { dialect: 'trino' }), {
				dialect: 'trino',
				bigint: 'number'
			})
		).toBe('export type Schema = [number | null, string | null];\n');
		expect(
			toTypeScript(
				parseType('Enum8(\'it\'\'s\' = 1, \'b\' = 2)', { dialect: 'clickhouse' }),
				{ dialect: 'clickhouse' }
			)
		).toBe('export type Schema = \'it\\\'s\' | \'b\';\n');
	});

	it('writes code that compiles, whatever the names are', () => {
		const code = toTypeScript(
			parseType(
				'struct<a-b:int,1:int,`x\';y`:int,`new\\n`:int,class:int,__proto__:int,שם:int,`${x}`:int,e:struct<>,h:foo>'
			)
		);
		expect(compile(code)).toEqual([]);
		expect(compile(code + 'const x: number = \'\';')).toHaveLength(1);
	});

	it('rejects bad names and duplicate fields', () => {
		for (const name of ['a b', 'x; alert(1)', '', '1a']) {
			expect(() => toTypeScript(parseType('int'), { name })).toThrow('name');
		}
		expect(() => toTypeScript(parseType('struct<a:int,a:int>'))).toThrow(
			'Duplicate field name "a"'
		);
	});
});

describe('toZod', () => {
	it('writes a schema and its type', () => {
		expect(
			toZod(parseType('struct<a:array<string>,b:tinyint>'), { name: 'Row' })
		).toBe(`import { z } from 'zod';

export const Row = z.object({
  a: z.array(z.string().nullable()).nullable(),
  b: z.int().min(-128).max(127).nullable(),
});

export type Row = z.infer<typeof Row>;
`);
	});

	it('accepts matching values and rejects others', () => {
		const schema = schemaOf(TYPE);
		const valid = {
			id: '9007199254740993',
			'first name': 'Dana',
			price: '-10.25',
			tags: ['x', null],
			scores: { math: 90 },
			at: '2024-01-01 00:00:00',
			u: 'text'
		};
		expect(accepts(schema, valid)).toBe(true);
		expect(accepts(schema, { ...valid, u: 5, tags: null })).toBe(true);
		for (const wrong of [
			{ id: 'x' },
			{ price: 'NaN' },
			{ tags: [1] },
			{ scores: { math: 1.5 } },
			{ u: true },
			{ 'first name': undefined }
		]) {
			expect(accepts(schema, { ...valid, ...wrong })).toBe(false);
		}
	});

	it.each<[string, Dialect, unknown, unknown]>([
		['date', 'hive', '2024-02-29', '2024-02-30'],
		['boolean', 'hive', true, 'true'],
		['int', 'hive', 2147483647, 2147483648],
		['double', 'hive', 1.5, '1.5'],
		['uuid', 'trino', '00000000-0000-0000-0000-000000000001', 'x'],
		['UInt8', 'clickhouse', 255, -1],
		['Enum(\'a\', \'b\')', 'clickhouse', 'a', 'c'],
		['INTEGER[2]', 'duckdb', [1, 2], [1]],
		['row(bigint, varchar)', 'trino', ['1', 'x'], ['1']]
	])('checks %s in %s', (input, dialect, good, bad) => {
		const schema = schemaOf(input, { dialect, nullable: dialect === 'clickhouse' });
		expect(accepts(schema, good)).toBe(true);
		expect(accepts(schema, bad)).toBe(false);
	});

	it('ignores a __proto__ field, as Zod does, without breaking others', () => {
		const schema = schemaOf('struct<__proto__:int,a:int>');
		expect(accepts(schema, JSON.parse('{"__proto__":1,"a":1}'))).toBe(true);
		expect(accepts(schema, { a: 'x' })).toBe(false);
	});

	it('supports other number representations', () => {
		expect(accepts(schemaOf('bigint', { bigint: 'bigint' }), BigInt(5))).toBe(true);
		expect(accepts(schemaOf('bigint', { bigint: 'number' }), 5)).toBe(true);
		expect(accepts(schemaOf('decimal(4,2)', { decimal: 'number' }), 5.25)).toBe(true);
	});
});

describe('generated code, found in review', () => {
	it('keeps backslashes in DuckDB enums, where they are not escapes', () => {
		const type = parseType('ENUM(\'a\\b\', \'it\'\'s\')', { dialect: 'duckdb' });
		expect(toTypeScript(type, { dialect: 'duckdb' })).toBe(
			'export type Schema = \'a\\\\b\' | \'it\\\'s\';\n'
		);
		const other = parseType('Enum8(\'it\\\'s\' = 1)', { dialect: 'clickhouse' });
		expect(toTypeScript(other, { dialect: 'clickhouse' })).toBe(
			'export type Schema = \'it\\\'s\';\n'
		);
	});

	it.each(['class', 'string', 'await', 'undefined'])('rejects %s as a name', name => {
		expect(() => toTypeScript(parseType('int'), { name })).toThrow('valid type name');
		expect(() => toZod(parseType('int'), { name })).toThrow('valid type name');
	});
});
