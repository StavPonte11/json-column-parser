import * as zod from 'zod';
import {
	Dialect,
	flatten,
	formatType,
	inferType,
	mock,
	parseType,
	toPrompt,
	toZod
} from '../src/index';

describe('inferType', () => {
	const infer = (samples: Array<unknown>, dialect: Dialect = 'hive') => {
		const { type, warnings } = inferType(samples, { dialect });
		return [formatType(type, { dialect }), ...warnings];
	};

	it('merges fields, nulls and empty arrays of many records', () => {
		expect(
			infer([
				{ id: 1, tags: [], a: null },
				{ id: 2, tags: ['x'], note: 'hi', a: { b: [{ c: 1 }, { d: true }] } }
			])
		).toEqual([
			'struct<id:bigint,tags:array<string>,a:struct<b:array<struct<c:bigint,d:boolean>>>,note:string>'
		]);
	});

	it.each<[Array<unknown>, string]>([
		[[1, 2.5], 'double'],
		[[1e20], 'double'],
		[[BigInt(1), 2], 'bigint'],
		[[true, null], 'boolean'],
		[[{}], 'struct<>'],
		[[[[1]], []], 'array<array<bigint>>'],
		[[{ 'a b': 1 }], 'struct<`a b`:bigint>'],
		[[JSON.parse('{"__proto__": 1}')], 'struct<__proto__:bigint>']
	])('infers %p', (samples, expected) => {
		expect(infer(samples)).toEqual([expected]);
	});

	it('writes the type in another dialect', () => {
		expect(infer([{ id: 1, s: 'x' }], 'trino')).toEqual([
			'row(id bigint, s varchar)'
		]);
	});

	it('reports conflicts and unknown types with their path', () => {
		expect(infer([{ a: [1, 'x'], b: null, c: [] }, { a: [{}] }])).toEqual([
			'struct<a:array<string>,b:string,c:array<string>>',
			'a[]: found number, string and object, so string is used',
			'b: no values found, so string is used',
			'c[]: no values found, so string is used'
		]);
		expect(infer([])).toEqual(['string', 'no values found, so string is used']);
	});

	it('rejects values that are not JSON', () => {
		expect(() => infer([{ a: () => 1 }])).toThrow('a: function');
		const circular: { self?: unknown } = {};
		circular.self = circular;
		expect(() => infer([circular])).toThrow('nested');
	});
});

describe('mock', () => {
	const ALL: Array<[Dialect, string]> = [
		['hive', 'struct<id:bigint,email:string,price:decimal(5,2),f:float,d:date,t:timestamp,ok:boolean,b:binary,s:tinyint,v:varchar(3),tags:array<string>,m:map<string,struct<x:int>>,u:uniontype<int,string>>'],
		['trino', 'row(bigint, varchar, uuid)'],
		['clickhouse', 'Tuple(a UInt8, b Nullable(UInt32), c Enum8(\'x\' = 1), d UInt64)'],
		['duckdb', 'STRUCT(a INTEGER[3], h HUGEINT, j JSON)']
	];

	it.each(ALL)('creates %s data that matches the generated Zod schema', (dialect, input) => {
		for (const numbers of ['string', 'number'] as const) {
			const options = { dialect, bigint: numbers, decimal: numbers };
			const type = parseType(input, options);
			const code = toZod(type, options)
				.replace(/^import .*$/m, '')
				.replace(/^export type .*$/m, '')
				.replace('export const Schema =', 'return');
			const schema = new Function('z', code)(zod.z) as zod.ZodType;
			for (const row of mock(type, { ...options, rows: 200 })) {
				expect(schema.safeParse(row).error).toBeUndefined();
			}
		}
	});

	const type = parseType('struct<n:int,v:varchar(3),p:decimal(4,2),tags:array<string>>');
	type Row = { n: number | null; v: string | null; p: string | null; tags: Array<unknown> | null };

	it('gives the same rows for the same seed only', () => {
		const rows = mock(type, { seed: 42, rows: 5 });
		expect(rows).toHaveLength(5);
		expect(mock(type, { seed: 42, rows: 5 })).toEqual(rows);
		expect(mock(type, { seed: 43, rows: 5 })).not.toEqual(rows);
	});

	it('respects limits, null rate and array sizes', () => {
		const rows = mock(type, { rows: 500, nullRate: 0, arrayLength: [2, 4] }) as Array<Row>;
		for (const { v, p, tags } of rows) {
			expect(v?.length).toBeLessThanOrEqual(3);
			expect(p).toMatch(/^-?\d{1,2}\.\d{2}$/);
			expect([2, 3, 4]).toContain(tags?.length);
		}
		const nulls = mock(type, { rows: 10, nullRate: 1 }) as Array<Row>;
		expect(nulls[0]).toEqual({ n: null, v: null, p: null, tags: null });
		expect(
			mock(parseType('struct<a int not null>', { dialect: 'spark' }), {
				dialect: 'spark',
				nullRate: 1,
				rows: 1
			})
		).toEqual([{ a: expect.any(Number) }]);
	});

	it('uses overrides by path', () => {
		const rows = mock(type, {
			rows: 3,
			nullRate: 0,
			arrayLength: [1, 1],
			overrides: { n: ({ row }) => row + 1, 'tags[]': ['only'] }
		}) as Array<Row>;
		expect(rows.map(({ n }) => n)).toEqual([1, 2, 3]);
		expect(rows[0].tags).toEqual(['only']);
		expect(() => mock(type, { overrides: { nope: [1] } })).toThrow('nope');
		expect(() => mock(type, { overrides: { n: [] } })).toThrow('n');
	});

	it('rejects impossible options', () => {
		for (const options of [{ rows: -1 }, { rows: 1.5 }, { nullRate: 2 }, { arrayLength: [3, 1] as [number, number] }]) {
			expect(() => mock(type, options)).toThrow(RangeError);
		}
	});
});

describe('toPrompt', () => {
	const type = parseType(
		'struct<id:bigint comment \'primary\nkey\',student:struct<name:string,tags:array<string>,home:struct<city:string,zip:string>>,items:array<struct<sku:string,price:decimal(10,2)>>,m:map<string,struct<x:int>>>'
	);

	it('writes a compact outline', () => {
		expect(toPrompt(type)).toBe(
			[
				'id bigint -- primary key',
				'student struct',
				'  name string',
				'  tags array of string',
				'  home struct',
				'    city string',
				'    zip string',
				'items array of struct',
				'  sku string',
				'  price decimal(10,2)',
				'm map from string to struct',
				'  x int'
			].join('\n')
		);
		expect(toPrompt(parseType('array<int>'))).toBe('array of int');
	});

	it('includes only matching fields and says what is left out', () => {
		expect(toPrompt(type, { include: ['student.*', 'items[].sku'] })).toBe(
			[
				'student struct',
				'  name string',
				'  tags array of string',
				'  home struct',
				'    city string',
				'    zip string',
				'items array of struct',
				'  sku string',
				'  ... 1 more field',
				'... 2 more fields'
			].join('\n')
		);
		expect(toPrompt(type, { include: ['student.home.c*'] })).toBe(
			[
				'student struct',
				'  home struct',
				'    city string',
				'    ... 1 more field',
				'  ... 2 more fields',
				'... 3 more fields'
			].join('\n')
		);
		expect(() => toPrompt(type, { include: ['nope'] })).toThrow('nope');
	});

	it('limits the number of fields, keeping outer ones first', () => {
		expect(toPrompt(type, { maxFields: 5 })).toBe(
			[
				'id bigint -- primary key',
				'student struct',
				'  name string',
				'  ... 2 more fields',
				'items array of struct (2 fields not shown)',
				'm map from string to struct (1 field not shown)'
			].join('\n')
		);
	});

	it('shows every field exactly once without limits', () => {
		const lines = toPrompt(type).split('\n');
		const fields = flatten(type, { includeParents: true }).filter(({ path }) =>
			/\w$/.test(path)
		);
		expect(lines).toHaveLength(fields.length);
	});
});

describe('data, found in review', () => {
	const infer = (samples: Array<unknown>, dialect: Dialect = 'hive') => {
		const { type, warnings } = inferType(samples, { dialect });
		return [formatType(type, { dialect }), warnings.length];
	};

	it('reads objects such as dates the way JSON.stringify writes them', () => {
		expect(infer([{ at: new Date(0), n: 1 }])).toEqual(['struct<at:string,n:bigint>', 0]);
		expect(infer([{ at: new Date(NaN) }, { at: new Date(0) }])).toEqual(['struct<at:string>', 0]);
	});

	it('writes empty objects as a type that Trino can read', () => {
		expect(infer([{ a: {} }], 'trino')).toEqual(['row(a json)', 1]);
	});

	it('does not put integers into a bigint that are too large for it', () => {
		const max = BigInt(2) ** BigInt(63) - BigInt(1);
		expect(infer([max])).toEqual(['bigint', 0]);
		expect(infer([max + BigInt(1)])[0]).toBe('decimal(38,0)');
		expect(infer([-max - BigInt(2)])[0]).toBe('decimal(38,0)');
	});

	it('chooses mock text by the name of the field, not of its parents', () => {
		const type = parseType('struct<email_settings:struct<theme:string>,emails:array<string>>');
		const [row] = mock(type, { rows: 1, nullRate: 0, arrayLength: [1, 1] }) as Array<{
			email_settings: { theme: string };
			emails: Array<string>;
		}>;
		expect(row.email_settings.theme).not.toContain('@');
		expect(row.emails[0]).toContain('@');
	});
});
