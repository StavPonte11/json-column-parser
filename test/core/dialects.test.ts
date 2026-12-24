import { Dialect, formatType, parseType, safeParseType } from '../../src/index';
import { TypeNode } from '../../src/core/types';

const p = (name: string, ...params: Array<string | number>): TypeNode => ({
	kind: 'primitive',
	name,
	params
});

const positionOf = (input: string, dialect: Dialect) => {
	const result = safeParseType(input, { dialect });
	return result.ok ? result : result.error.position;
};

describe('Trino', () => {
	const parse = (input: string) => parseType(input, { dialect: 'trino' });

	it('parses named, unnamed and quoted row fields', () => {
		expect(
			parse('ROW(a bigint, varchar, "b ""c"" d" array(double), map map(varchar, integer))')
		).toEqual({
			kind: 'struct',
			fields: [
				{ name: 'a', type: p('bigint') },
				{ type: p('varchar') },
				{ name: 'b "c" d', type: { kind: 'array', element: p('double') } },
				{
					name: 'map',
					type: { kind: 'map', key: p('varchar'), value: p('integer') }
				}
			]
		});
	});

	it.each([
		['timestamp(3) with time zone', p('timestamp with time zone', 3)],
		['timestamp with time zone', p('timestamp with time zone')],
		['time(6) with time zone', p('time with time zone', 6)],
		['timestamp(3) without time zone', p('timestamp', 3)]
	])('parses %s, alone and as named and unnamed fields', (input, type) => {
		expect(parse(input)).toEqual(type);
		expect(parse(`row(x ${input}, ${input})`)).toEqual({
			kind: 'struct',
			fields: [{ name: 'x', type }, { type }]
		});
	});

	it('rejects Hive syntax and other mistakes', () => {
		expect(positionOf('array<int>', 'trino')).toBe(5);
		expect(positionOf('row()', 'trino')).toBe(4);
		expect(positionOf('row(row(int) x)', 'trino')).toBe(13);
	});
});

describe('BigQuery', () => {
	it('parses arrays and structs with and without field names', () => {
		expect(
			parseType('ARRAY<STRUCT<id INT64 NOT NULL, STRING(10), `x-y` NUMERIC(10, 2)>>', {
				dialect: 'bigquery'
			})
		).toEqual({
			kind: 'array',
			element: {
				kind: 'struct',
				fields: [
					{ name: 'id', type: p('int64'), nullable: false },
					{ type: p('string', 10) },
					{ name: 'x-y', type: p('numeric', 10, 2) }
				]
			}
		});
	});
});

describe('DuckDB', () => {
	const parse = (input: string) => parseType(input, { dialect: 'duckdb' });

	it('parses list suffixes, fixed-size arrays and unions', () => {
		expect(parse('STRUCT(a INTEGER[], b VARCHAR)[][3]')).toEqual({
			kind: 'array',
			length: 3,
			element: {
				kind: 'array',
				element: {
					kind: 'struct',
					fields: [
						{ name: 'a', type: { kind: 'array', element: p('integer') } },
						{ name: 'b', type: p('varchar') }
					]
				}
			}
		});
		expect(parse('UNION(num INTEGER, str VARCHAR)')).toEqual({
			kind: 'union',
			members: [
				{ name: 'num', type: p('integer') },
				{ name: 'str', type: p('varchar') }
			]
		});
	});

	it('keeps enum values quoted', () => {
		expect(parse('ENUM(\'a, b\', \'it\'\'s\')')).toEqual(
			p('enum', '\'a, b\'', '\'it\'\'s\'')
		);
	});

	it('reports bad suffixes and limits their number', () => {
		expect(positionOf('INTEGER[x]', 'duckdb')).toBe(8);
		expect(positionOf('INTEGER[', 'duckdb')).toBe(8);
		expect(positionOf('INTEGER' + '[]'.repeat(256), 'duckdb')).toMatchObject({
			ok: true
		});
		expect(positionOf('INTEGER' + '[]'.repeat(257), 'duckdb')).toBe(7 + 512);
		const mixed = (n: number) =>
			'STRUCT(a '.repeat(n) + 'INT' + '[]' + ')[]'.repeat(n);
		expect(positionOf(mixed(127), 'duckdb')).toMatchObject({ ok: true });
		expect(typeof positionOf(mixed(128), 'duckdb')).toBe('number');
	});
});

describe('ClickHouse', () => {
	const parse = (input: string) => parseType(input, { dialect: 'clickhouse' });

	it('parses tuples, maps, variants and wrappers', () => {
		expect(
			parse('Array(Tuple(id UInt64, `display name` LowCardinality(Nullable(String))))')
		).toEqual({
			kind: 'array',
			element: {
				kind: 'struct',
				fields: [
					{ name: 'id', type: p('uint64') },
					{
						name: 'display name',
						type: { ...p('string'), nullable: true, lowCardinality: true }
					}
				]
			}
		});
		expect(parse('Variant(UInt64, Array(String))')).toEqual({
			kind: 'union',
			members: [
				{ type: p('uint64') },
				{ type: { kind: 'array', element: p('string') } }
			]
		});
	});

	it('treats Nested as an array of tuples', () => {
		expect(parse('Nested(a UInt8)')).toEqual(parse('Array(Tuple(a UInt8))'));
	});

	it('parses enum values and time zones', () => {
		expect(parse('Enum8(\'a\' = 1, \'b\'=-2)')).toEqual(
			p('enum8', '\'a\' = 1', '\'b\' = -2')
		);
		expect(parse('DateTime64(3, \'UTC\')')).toEqual(
			p('datetime64', 3, '\'UTC\'')
		);
	});
});

describe('formatType', () => {
	it.each<[Dialect, string]>([
		['hive', 'struct<a:int comment \'it\\\'s\',`b c`:map<string,decimal(10,2)>,u:uniontype<int,string>>'],
		['spark', 'struct<a:int not null comment \'x\',b:array<string>>'],
		['trino', 'row(a bigint, varchar, "b c" array(timestamp(3) with time zone))'],
		['bigquery', 'STRUCT<id INT64 NOT NULL, ARRAY<STRING(10)>>'],
		['duckdb', 'STRUCT(a INTEGER[3][], u UNION(n INTEGER, s VARCHAR))[]'],
		['clickhouse', 'Tuple(a LowCardinality(Nullable(String)), m Map(String, DateTime64(3, \'UTC\')), v Variant(UInt8, IPv4))']
	])('gives back canonical %s input unchanged', (dialect, input) => {
		expect(formatType(parseType(input, { dialect }), { dialect })).toBe(input);
	});

	it('defaults to Hive and can pretty-print', () => {
		const type = parseType('struct<a:array<struct<b:int>>,c:string>');
		expect(formatType(type, { pretty: true })).toBe(
			[
				'struct<',
				'  a: array<struct<',
				'    b: int',
				'  >>,',
				'  c: string',
				'>'
			].join('\n')
		);
	});

	it.each<[Dialect, Dialect, string]>([
		['hive', 'trino', 'uniontype<int,string>'],
		['hive', 'bigquery', 'map<string,int>'],
		['trino', 'hive', 'row(varchar)'],
		['duckdb', 'trino', 'UNION(a INTEGER)']
	])('throws when %s input has no %s syntax: %s', (from, dialect, input) => {
		expect(() =>
			formatType(parseType(input, { dialect: from }), { dialect })
		).toThrow('convertType');
	});

	it('round-trips random types in every dialect', () => {
		let seed = 11;
		const random = (n: number) =>
			(seed = (seed * 48271) % 2147483647) % n;
		const pick = <T>(items: Array<T>) => items[random(items.length)];
		const names = ['a', 'B', 'order', 'x y', 'q"`\'', 'timestamp', 'double', 'שם', '1', '', 'interval', 'not', 'row'];
		const has: Record<Dialect, string> = {
			hive: 'map union comment',
			spark: 'map comment notnull',
			trino: 'map unnamed',
			bigquery: 'unnamed notnull',
			duckdb: 'map namedUnion length',
			clickhouse: 'map union unnamed nullable'
		};

		for (const dialect of Object.keys(has) as Array<Dialect>) {
			const can = (feature: string) => has[dialect].split(' ').includes(feature);
			const type = (depth: number): TypeNode => {
				const kind = depth ? random(5) : 4;
				if (kind === 0) {
					return can('length') && random(2)
						? { kind: 'array', element: type(depth - 1), length: 4 }
						: { kind: 'array', element: type(depth - 1) };
				}
				if (kind === 1 && can('map')) {
					return { kind: 'map', key: type(0), value: type(depth - 1) };
				}
				if (kind === 2 && can('union')) {
					return { kind: 'union', members: [{ type: type(depth - 1) }] };
				}
				if (kind === 2 && can('namedUnion')) {
					return {
						kind: 'union',
						members: [{ name: pick(names), type: type(depth - 1) }]
					};
				}
				if (kind === 3) {
					return {
						kind: 'struct',
						fields: Array.from({ length: 1 + random(3) }, () => ({
							...(can('unnamed') && random(3) === 0
								? {}
								: { name: pick(names) }),
							type: type(depth - 1),
							...(can('notnull') && random(3) === 0 ? { nullable: false } : {}),
							...(can('comment') && random(3) === 0
								? { comment: pick(['it\'s \\ "x"\n\t', '', '\\u0041']) }
								: {})
						}))
					};
				}
				const leaf = pick([
					p('int'),
					p('decimal', 10, 2),
					p('timestamp with time zone', 3),
					p('double precision')
				]);
				return can('nullable') && random(3) === 0
					? { ...leaf, nullable: true }
					: leaf;
			};

			for (let i = 0; i < 1500; i++) {
				const tree = type(4);
				for (const pretty of [false, true]) {
					const text = formatType(tree, { dialect, pretty });
					expect({ text, tree: parseType(text, { dialect }) }).toEqual({
						text,
						tree
					});
				}
			}
		}
	});
});
