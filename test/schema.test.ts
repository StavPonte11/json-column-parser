import {
	diff,
	DiffOptions,
	findType,
	flatten,
	formatType,
	parseType
} from '../src/index';

const NESTED =
	'array<struct<student:struct<name:string,tags:array<string>>,`a.b`:map<string,struct<x:int>>,e:struct<>>>';

describe('flatten', () => {
	it('lists every leaf with its path', () => {
		expect(
			flatten(parseType(NESTED)).map(({ path, type }) => [path, type])
		).toEqual([
			['[].student.name', 'string'],
			['[].student.tags[]', 'string'],
			['[].`a.b`{key}', 'string'],
			['[].`a.b`{value}.x', 'int'],
			['[].e', 'struct<>']
		]);
	});

	it('can include parents, comments and nullability', () => {
		expect(
			flatten(
				parseType('struct<a:struct<b:decimal(10,2) comment \'x\'> not null>', {
					dialect: 'spark'
				}),
				{ includeParents: true }
			)
		).toMatchObject([
			{ path: '', type: 'struct<a:struct<b:decimal(10,2) comment \'x\'>>' },
			{ path: 'a', nullable: false },
			{ path: 'a.b', type: 'decimal(10,2)', comment: 'x' }
		]);
	});

	it('numbers fields without a name and names union members', () => {
		const paths = (input: string, dialect: 'trino' | 'duckdb' | 'hive') =>
			flatten(parseType(input, { dialect }), { dialect }).map(f => f.path);
		expect(paths('row(a bigint, varchar)', 'trino')).toEqual(['a', '#2']);
		expect(paths('UNION(n INTEGER, s VARCHAR)', 'duckdb')).toEqual(['|n', '|s']);
		expect(paths('struct<u:uniontype<int,array<int>>>', 'hive')).toEqual([
			'u|#1',
			'u|#2[]'
		]);
	});

	it('returns one entry with an empty path for a primitive', () => {
		expect(flatten(parseType('int'))).toMatchObject([{ path: '', type: 'int' }]);
	});
});

describe('findType', () => {
	const type = parseType(NESTED);

	it('finds every path that flatten returns', () => {
		for (const { path, node } of flatten(type, { includeParents: true })) {
			expect(findType(type, path)).toBe(node);
		}
		const odd = parseType(
			'struct<`x``y`:struct<`#1`:int>,`[]`:int,`a b`:int,``:int,שם-1:uniontype<int,array<string>>>'
		);
		for (const { path, node } of flatten(odd, { includeParents: true })) {
			expect(findType(odd, path)).toBe(node);
		}
	});

	it('returns undefined for a path that does not exist', () => {
		for (const path of ['student', '[].nope', '[][]', '[]{key}', '[].student.name.x', '[]|#1']) {
			expect(findType(type, path)).toBeUndefined();
		}
	});

	it('throws on a malformed path', () => {
		for (const path of ['[].', '[', '[].`a', 'a..b', '.a', '{nope}']) {
			expect(() => findType(type, path)).toThrow('Invalid path');
		}
	});
});

describe('diff', () => {
	const compare = (before: string, after: string, options?: DiffOptions) =>
		diff(
			parseType(before, options),
			parseType(after, options),
			options
		).map(({ path, change, from, to, breaking }) =>
			[breaking ? 'BREAKING' : 'ok', change, path, from, to].join(' ').trim()
		);

	it('finds nothing in equal types, ignoring aliases and comments', () => {
		expect(compare(NESTED, NESTED)).toEqual([]);
		expect(compare('struct<a:int>', 'STRUCT<a: INTEGER comment \'x\'>')).toEqual([]);
	});

	it('finds changes at any depth', () => {
		expect(
			compare(
				'array<struct<id:bigint,old:int,m:map<string,struct<x:int>>>>',
				'array<struct<id:string,m:map<string,struct<x:bigint,y:date>>>>'
			)
		).toEqual([
			'BREAKING type [].id bigint string',
			'BREAKING removed [].old int',
			'ok type [].m{value}.x int bigint',
			'ok added [].m{value}.y  date'
		]);
	});

	it('reports a changed container once', () => {
		expect(compare('struct<a:array<int>>', 'struct<a:map<int,int>>')).toEqual([
			'BREAKING type a array<int> map<int,int>'
		]);
	});

	it.each([
		['tinyint', 'int'],
		['int', 'bigint'],
		['int', 'double'],
		['int', 'decimal(10,0)'],
		['float', 'double'],
		['decimal(10,2)', 'decimal(12,3)'],
		['varchar(5)', 'varchar(10)'],
		['varchar(5)', 'string'],
		['char(5)', 'varchar(5)']
	])('treats %s to %s as safe', (before, after) => {
		expect(compare(before, after)).toEqual([`ok type  ${before} ${after}`]);
		expect(compare(after, before)).toEqual([
			`BREAKING type  ${after} ${before}`
		]);
	});

	it.each([
		['bigint', 'double'],
		['int', 'decimal(9,0)'],
		['int', 'decimal(10,2)'],
		['decimal(10,2)', 'decimal(11,4)'],
		['date', 'timestamp'],
		['int', 'string'],
		['foo(1)', 'foo(2)']
	])('treats %s to %s as breaking', (before, after) => {
		expect(compare(before, after)).toEqual([
			`BREAKING type  ${before} ${after}`
		]);
	});

	it('compares default parameters and aliases of each dialect', () => {
		expect(compare('decimal', 'decimal(10,0)')).toEqual([]);
		expect(compare('timestamp', 'timestamp_ltz', { dialect: 'spark' })).toEqual([]);
		expect(compare('TIMESTAMP', 'DATETIME', { dialect: 'duckdb' })).toEqual([]);
		expect(
			compare('timestamp(3)', 'timestamp(6)', { dialect: 'trino' })
		).toEqual(['ok type  timestamp(3) timestamp(6)']);
		expect(
			compare('timestamp(6)', 'timestamp', { dialect: 'trino' })
		).toEqual(['BREAKING type  timestamp(6) timestamp']);
		expect(
			compare('Decimal32(2)', 'Decimal64(2)', { dialect: 'clickhouse' })
		).toEqual(['ok type  Decimal32(2) Decimal64(2)']);
		expect(
			compare('NUMERIC', 'BIGNUMERIC', { dialect: 'bigquery' })
		).toEqual(['ok type  NUMERIC BIGNUMERIC']);
	});

	it('reports nullability and new required fields', () => {
		expect(
			compare(
				'struct<a int, b int not null>',
				'struct<a int not null, b int, c int not null>',
				{ dialect: 'spark' }
			)
		).toEqual([
			'BREAKING nullability a nullable not null',
			'ok nullability b not null nullable',
			'BREAKING added c  int'
		]);
		expect(
			compare('Array(Nullable(String))', 'Array(String)', {
				dialect: 'clickhouse'
			})
		).toEqual(['BREAKING nullability [] nullable not null']);
	});

	it('reports a new order once, and not for added or removed fields', () => {
		expect(compare('struct<a:int,b:int,c:int>', 'struct<c:int,a:int,b:int>')).toEqual(
			['ok order  a, b, c c, a, b']
		);
		expect(compare('struct<a:int,b:int>', 'struct<x:int,a:int,b:int>')).toEqual([
			'ok added x  int'
		]);
	});

	it('matches duplicate names in order, and unnamed fields by position', () => {
		expect(compare('struct<a:int,a:string>', 'struct<a:int,a:date>')).toEqual([
			'BREAKING type a string date'
		]);
		expect(
			compare('row(bigint, varchar)', 'row(bigint, date)', { dialect: 'trino' })
		).toEqual(['BREAKING type #2 varchar date']);
	});

	it('treats a fixed array length as part of the type', () => {
		expect(
			compare('INTEGER[3]', 'INTEGER[4]', { dialect: 'duckdb' })
		).toEqual(['BREAKING type  INTEGER[3] INTEGER[4]']);
	});

	it('lets the caller decide what is breaking', () => {
		const types = ['struct<a:int,b:int>', 'struct<b:int>'] as const;
		expect(
			compare(...types, {
				isBreaking: ({ change }) => (change === 'removed' ? false : undefined)
			})
		).toEqual(['ok removed a int']);
	});

	it('finds nothing after a format round trip', () => {
		const type = parseType(NESTED);
		expect(diff(type, parseType(formatType(type)))).toEqual([]);
	});
});
