import { parseType, parseValue, ParseValueOptions } from '../src/index';

const read = (text: string, type: string, options?: ParseValueOptions) =>
	parseValue(text, type, options);

// The samples were printed by Trino and Spark for the same data.
const TYPE =
	'struct<name:string,tags:array<string>,m:map<string,int>,n:string,ok:boolean,d:decimal(5,2),e:struct<x:string>>';
const VALUE = {
	name: 'Dana',
	tags: ['a', 'b'],
	m: { 'k 1': 1, z: 2 },
	n: null,
	ok: true,
	d: '1.50',
	e: { x: '' }
};

describe('parseValue', () => {
	it('reads what Trino and Athena print', () => {
		expect(
			read('{name=Dana, tags=[a, b], m={z=2, k 1=1}, n=NULL, ok=true, d=1.50, e={x=}}', TYPE)
				.value
		).toEqual(VALUE);
	});

	it('reads what Spark prints', () => {
		expect(
			read('{Dana, [a, b], {k 1 -> 1, z -> 2}, null, true, 1.50, {}}', TYPE, {
				format: 'spark'
			}).value
		).toEqual(VALUE);
	});

	it('finds the right split in real Trino output with unquoted strings', () => {
		expect(
			read('{s=a, b=c}, l=[x, y, null, NULL, ,  s ]}', 'struct<s:string,l:array<string>>')
		).toEqual({
			// The original list was ['x, y', 'null', null, '', ' s ']. The text
			// can't show that, which is what the flag is for.
			value: { s: 'a, b=c}', l: ['x', 'y', null, null, '', ' s '] },
			ambiguous: true
		});
	});

	it('accepts a type tree in any dialect, and rows without names', () => {
		const type = parseType('row(integer, varchar)', { dialect: 'trino' });
		expect(parseValue('{1, x}', type, { dialect: 'trino' })).toEqual({
			value: [1, 'x'],
			ambiguous: false
		});
	});

	it.each<[string, string, unknown]>([
		['{a=1, b=x}', 'struct<a:int,b:string>', { a: 1, b: 'x' }],
		['{b=x, y=z}, c=1}', 'struct<b:string,c:int>', { b: 'x, y=z}', c: 1 }],
		['[1, 2, 3]', 'array<int>', [1, 2, 3]],
		['[]', 'array<int>', []],
		['{}', 'map<int,int>', {}],
		['[{a=1}, {a=null}]', 'array<struct<a:int>>', [{ a: 1 }, { a: null }]],
		['{A=1}', 'struct<a:int>', { a: 1 }],
		['9007199254740993', 'bigint', '9007199254740993'],
		['1.0E10', 'double', 1e10],
		['-Infinity', 'double', -Infinity],
		['plain, text', 'string', 'plain, text'],
		['{__proto__=1}', 'struct<__proto__:int>', JSON.parse('{"__proto__":1}')],
		['{t=2024-01-02 03:04:05.000, b=00 ff}', 'struct<t:timestamp,b:binary>', { t: '2024-01-02 03:04:05.000', b: '00 ff' }]
	])('reads %s with certainty', (text, type, value) => {
		expect(read(text, type)).toEqual({ value, ambiguous: false });
	});

	it.each<[string, string, unknown]>([
		['[a, b]', 'array<string>', ['a', 'b']],
		['[]', 'array<string>', []],
		['{a=null}', 'struct<a:string>', { a: null }],
		['{a=1, b=2, b=3}', 'struct<a:string,b:string>', { a: '1', b: '2, b=3' }],
		['{a=b=c}', 'map<string,string>', { a: 'b=c' }]
	])('reads %s, but says that it is ambiguous', (text, type, value) => {
		expect(read(text, type)).toEqual({ value, ambiguous: true });
	});

	it('supports other number representations', () => {
		expect(
			read('{a=5, b=1.5}', 'struct<a:bigint,b:decimal(3,1)>', {
				bigint: 'number',
				decimal: 'number'
			}).value
		).toEqual({ a: 5, b: 1.5 });
		expect(read('5', 'bigint', { bigint: 'bigint' }).value).toBe(BigInt(5));
	});

	it.each([
		['{a=x}', 'struct<a:int>'],
		['{a=1}', 'struct<b:int>'],
		['{a=1', 'struct<a:int>'],
		['[1, ]', 'array<int>'],
		['yes', 'boolean'],
		['{a=1, b=2}', 'struct<a:int>'],
		['', 'int'],
		['[1, 2]', 'map<int,int>']
	])('throws when %s does not fit %s', (text, type) => {
		expect(() => read(text, type)).toThrow('does not match');
	});

	it('refuses unions and duplicate names', () => {
		expect(() => read('1', 'uniontype<int>')).toThrow('union');
		expect(() => read('{a=1, a=2}', 'struct<a:int,a:int>')).toThrow('Duplicate');
	});

	it('stays fast on long and hostile input', () => {
		const start = Date.now();
		const numbers = Array.from({ length: 50000 }, (_, i) => i);
		expect(read(`[${numbers.join(', ')}]`, 'array<int>')).toEqual({
			value: numbers,
			ambiguous: false
		});
		const rows = numbers.slice(0, 5000).map(i => `{a=${i}, s=t${i}}`);
		expect(
			read(`[${rows.join(', ')}]`, 'array<struct<a:int,s:string>>').value
		).toHaveLength(5000);
		const hostile = `[${'{a=[x, '.repeat(200)}`;
		expect(() =>
			read(hostile, 'array<struct<a:array<struct<a:array<string>>>>>')
		).toThrow();
		expect(() =>
			read(`{${'k=v, '.repeat(3000)}`, 'map<string,map<string,string>>')
		).toThrow();
		expect(Date.now() - start).toBeLessThan(5000);
	});
});

describe('dates and times, found in review', () => {
	it.each([
		['2024-01-02', 'date'],
		['-0044-03-15', 'date'],
		['2024-01-02 03:04:05.678', 'timestamp'],
		['2024-01-02 03:04:05.678 UTC', 'timestamp with local time zone']
	])('reads %s as %s', (text, type) => {
		expect(parseValue(text, type)).toEqual({ value: text, ambiguous: false });
	});

	it.each([
		['hello', 'date'],
		['2024-01-02 03:04:05', 'date'],
		['5', 'timestamp']
	])('does not read %s as %s', (text, type) => {
		expect(() => parseValue(text, type)).toThrow('does not match');
	});

	it('uses dates to find where text ends', () => {
		expect(parseValue('{a, b, 2024-01-02}', parseType('row(varchar, date)', { dialect: 'trino' }), { dialect: 'trino' })).toEqual({
			value: ['a, b', '2024-01-02'],
			ambiguous: false
		});
	});
});
