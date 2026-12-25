import { convertType, Dialect, parseType } from '../../src/index';

describe('convertType', () => {
	it.each<[Dialect, Dialect, string, string]>([
		['hive', 'trino', 'struct<a:string>', 'row(a varchar)'],
		['hive', 'hive', 'struct<a:string>', 'struct<a:string>'],
		['trino', 'hive', 'row(a varchar, b real, c varbinary, d varchar(5))', 'struct<a:string,b:float,c:binary,d:varchar(5)>'],
		['spark', 'hive', 'timestamp', 'timestamp with local time zone'],
		['spark', 'bigquery', 'struct<a:int not null,t:timestamp>', 'STRUCT<a INT64 NOT NULL, t TIMESTAMP>'],
		['bigquery', 'trino', 'DATETIME', 'timestamp(6)'],
		['bigquery', 'spark', 'NUMERIC', 'decimal(38,9)'],
		['hive', 'trino', 'decimal', 'decimal(10,0)'],
		['hive', 'bigquery', 'decimal(38,20)', 'BIGNUMERIC(38,20)'],
		['duckdb', 'clickhouse', 'STRUCT(a INT8, b VARCHAR[])', 'Tuple(a Nullable(Int64), b Array(Nullable(String)))'],
		['clickhouse', 'duckdb', 'Tuple(a Nullable(Int8), b Array(Nullable(String)))', 'STRUCT(a TINYINT, b VARCHAR[])'],
		['clickhouse', 'spark', 'Map(String, Int32)', 'map<string,int>'],
		['trino', 'clickhouse', 'map(varchar, bigint)', 'Map(String, Nullable(Int64))']
	])('%s to %s: %s', (from, to, input, text) => {
		expect(convertType(input, { from, to })).toMatchObject({
			text,
			warnings: []
		});
	});

	it.each<[Dialect, Dialect, string, string, string]>([
		['hive', 'bigquery', 'struct<m:map<string,int>>', 'STRUCT<m ARRAY<STRUCT<key STRING, value INT64>>>', 'm: map'],
		['hive', 'bigquery', 'array<array<int>>', 'ARRAY<STRUCT<item ARRAY<INT64>>>', '[]: arrays of arrays'],
		['trino', 'hive', 'row(varchar, bigint)', 'struct<field1:string,field2:bigint>', 'field1: unnamed'],
		['hive', 'trino', 'struct<`a.b`:int comment \'x\'>', 'row("a.b" integer)', '`a.b`: the comment'],
		['hive', 'trino', 'struct<a:int comment \'x\'>', 'row(a integer)', 'a: the comment'],
		['spark', 'trino', 'struct<a:int not null>', 'row(a integer)', 'a: NOT NULL'],
		['duckdb', 'spark', 'UINTEGER', 'bigint', 'uint32'],
		['duckdb', 'spark', 'HUGEINT', 'decimal(38,0)', 'int128'],
		['hive', 'clickhouse', 'varchar(5)', 'Nullable(String)', 'length'],
		['hive', 'spark', 'timestamp', 'timestamp_ntz', 'precision'],
		['trino', 'spark', 'timestamp(12)', 'timestamp_ntz', 'precision'],
		['trino', 'spark', 'hyperloglog', 'hyperloglog', 'hyperloglog'],
		['duckdb', 'trino', 'INTEGER[3]', 'array(integer)', 'fixed length'],
		['bigquery', 'spark', 'BIGNUMERIC(60,10)', 'decimal(38,0)', 'decimal(60,10) is reduced'],
		['bigquery', 'duckdb', 'NUMERIC(40,5)', 'DECIMAL(38,3)', 'decimal(40,5) is reduced']
	])('%s to %s: %s reports what is lost', (from, to, input, text, warning) => {
		const result = convertType(input, { from, to });
		expect(result.text).toBe(text);
		expect(result.warnings.join('\n')).toContain(warning);
	});

	it('refuses to convert a union to a dialect without one', () => {
		expect(() =>
			convertType('struct<a:uniontype<int,string>>', { from: 'hive', to: 'trino' })
		).toThrow('a: trino has no union type');
	});

	it('names union members when the target needs names', () => {
		expect(
			convertType('uniontype<int,string>', { from: 'hive', to: 'duckdb' }).text
		).toBe('UNION(member1 INTEGER, member2 VARCHAR)');
	});
});

describe('convertType, found in review', () => {
	it('treats ClickHouse fields that are not Nullable as required', () => {
		const input = 'Tuple(a Int32, b Nullable(Int32), c Array(Int32))';
		expect(convertType(input, { from: 'clickhouse', to: 'spark' })).toMatchObject({
			text: 'struct<a:int not null,b:int,c:array<int> not null>',
			warnings: []
		});
		expect(convertType(input, { from: 'clickhouse', to: 'trino' }).warnings).toEqual([
			'a: NOT NULL is lost'
		]);
	});

	it.each(['trino', 'bigquery', 'duckdb', 'clickhouse'] as const)(
		'writes an empty struct as JSON in %s, which has no empty structs',
		to => {
			const { text, warnings } = convertType('struct<a:struct<>>', { from: 'hive', to });
			expect(text.toLowerCase()).toContain('json');
			expect(parseType(text, { dialect: to }).kind).toBe('struct');
			expect(warnings).toHaveLength(1);
		}
	);
});
