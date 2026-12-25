import * as entry from '../src/index';

/**
 * These tests record what version 2.0.0 returns.
 * They protect existing users: a 2.x release must not change any of them.
 */
const { parseColumns, parseColumnType, handleComplicatedColumnType } =
	entry.parser;

describe('2.0.0 behaviour: correct output', () => {
	it.each([
		['string', 'string'],
		['decimal(10,2)', 'decimal(10,2)'],
		['', ''],
		['struct<>', 'struct<>'],
		['struct<name:string>', { name: 'string' }],
		['struct<c:varchar(20)>', { c: 'varchar(20)' }],
		['struct<a:array<int>,b:int>', { a: ['int'], b: 'int' }],
		['array<array<int>>', [['int']]],
		['array(varchar)', ['varchar']],
		['struct<a:int', 'struct<a:int']
	])('%s', (input, expected) => {
		expect(parseColumnType(input)).toEqual(expected);
	});
});

describe('2.0.0 behaviour: known wrong in 2.x, do not fix here', () => {
	it.each([
		['array<map<string,int>>', ['map<string', 'int>']],
		['struct<a: string, b: int>', { a: ' string', ' b': ' int' }],
		['struct<id:string,id:int>', { id: 'int' }],
		['map<string,int>', 'map<string,int>'],
		['struct<price:decimal(10,2)>', 'struct<price:decimal(10,2)>'],
		['STRUCT<a:INT>', 'STRUCT<a:INT>'],
		['row(name varchar, age integer)', 'row(name varchar, age integer)'],
		['struct<a:int>>', 'struct<a:int>>']
	])('%s', (input, expected) => {
		expect(parseColumnType(input)).toEqual(expected);
	});

	it('moves integer-like field names first', () => {
		expect(JSON.stringify(parseColumnType('struct<z:int,1:int>'))).toBe(
			'{"1":"int","z":"int"}'
		);
	});

	it('reports extra closing brackets with a misleading message', () => {
		expect(() => handleComplicatedColumnType('struct<a:int>>')).toThrow(
			'Number of opening delimiters is greater than closing'
		);
	});
});

describe('2.0.0 behaviour: public API', () => {
	it('keeps the original exports', () => {
		expect(entry).toMatchObject({
			parser: {
				parseColumns: expect.any(Function),
				parseColumnType: expect.any(Function),
				handleComplicatedColumnType: expect.any(Function)
			},
			types: expect.any(Object),
			SupportedDataSources: { Hive: 'hive', Presto: 'presto', Default: 'hive' }
		});
	});

	it('keeps the parseColumns output shape', () => {
		expect(
			parseColumns([
				{ name: 'a', type: 'array<int>', description: 'about a' },
				{ name: 'b', type: 'int', description: undefined }
			])
		).toEqual([
			{ colName: 'a', colType: ['int'], colDescription: 'about a' },
			{ colName: 'b', colType: 'int', colDescription: '' }
		]);
	});
});
