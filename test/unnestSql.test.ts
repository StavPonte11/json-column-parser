import { DuckDBInstance } from '@duckdb/node-api';
import { Dialect, parseType, unnestSql } from '../src/index';

const TYPE =
	'array<struct<student:struct<name:string,`home city`:string>,grades:array<struct<course:string,points:array<int>>>,meta:map<string,struct<x:int>>>>';

const generate = (
	path: string | Array<string>,
	dialect: Dialect,
	input = TYPE,
	inputDialect: Dialect = 'hive'
) =>
	unnestSql(parseType(input, { dialect: inputDialect }), path, {
		dialect,
		table: 'school.classes',
		column: 'data'
	});

describe('unnestSql', () => {
	it.each<[Dialect, string]>([
		[
			'hive',
			`SELECT
  e2.item.course AS course
FROM school.classes AS t
LATERAL VIEW explode(t.data) e1 AS item
LATERAL VIEW explode(e1.item.grades) e2 AS item`
		],
		[
			'spark',
			`SELECT
  e2.item.course AS course
FROM school.classes AS t
LATERAL VIEW explode(t.data) e1 AS item
LATERAL VIEW explode(e1.item.grades) e2 AS item`
		],
		[
			'trino',
			`SELECT
  e2.course AS course
FROM school.classes AS t
CROSS JOIN UNNEST(t.data) AS e1 (student, grades, meta)
CROSS JOIN UNNEST(e1.grades) AS e2 (course, points)`
		],
		[
			'bigquery',
			`SELECT
  e2.course AS course
FROM school.classes AS t
CROSS JOIN UNNEST(t.data) AS e1
CROSS JOIN UNNEST(e1.grades) AS e2`
		],
		[
			'duckdb',
			`SELECT
  (e2.item).course AS course
FROM school.classes AS t
CROSS JOIN UNNEST(t.data) AS e1 (item)
CROSS JOIN UNNEST((e1.item).grades) AS e2 (item)`
		],
		[
			'clickhouse',
			`SELECT
  tupleElement(e2, 'course') AS course
FROM school.classes AS t
ARRAY JOIN t.data AS e1
ARRAY JOIN tupleElement(e1, 'grades') AS e2`
		]
	])('writes %s SQL for two levels of arrays', (dialect, expected) => {
		expect(generate('[].grades[].course', dialect)).toBe(expected);
	});

	it('shares arrays between fields and gives columns unique names', () => {
		const sql = unnestSql(
			parseType('array<struct<a:struct<name:string>,b:struct<name:string>>>'),
			['[].a.name', '[].b.name'],
			{ dialect: 'spark', table: 't', column: 'c' }
		);
		expect(sql.match(/explode/g)).toHaveLength(1);
		expect(sql).toContain('e1.item.a.name AS name,\n  e1.item.b.name AS name_2');
	});

	it('refuses arrays side by side, because every pair would become a row', () => {
		expect(() =>
			generate(['[].grades[].course', '[].meta{key}'], 'trino')
		).toThrow('separate queries');
	});

	it('refuses paths and names it cannot use', () => {
		expect(() => generate('[].nope', 'hive')).toThrow('[].nope');
		expect(() => generate([], 'hive')).toThrow('at least one path');
		expect(() => generate('[].meta{key}', 'bigquery')).toThrow('map');
		expect(() => generate('|#1', 'hive', 'uniontype<int>')).toThrow('union');
		for (const table of ['', 'a..b']) {
			expect(() =>
				unnestSql(parseType('int'), '', { dialect: 'hive', table, column: 'c' })
			).toThrow('table');
		}
	});

	it('quotes every name, so names cannot change the query', () => {
		const sql = unnestSql(
			parseType('struct<`x"; drop table y; --`:int>'),
			'`x"; drop table y; --`',
			{ dialect: 'duckdb', table: ['my db', 'a.b'], column: 'order' }
		);
		expect(sql).toBe(`SELECT
  (t."order")."x""; drop table y; --" AS "x""; drop table y; --"
FROM "my db"."a.b" AS t`);
	});
});

describe('unnestSql on a real DuckDB', () => {
	const DUCK =
		'STRUCT(student STRUCT("name" VARCHAR, "home city" VARCHAR), grades STRUCT(course VARCHAR, points INTEGER[])[], meta MAP(VARCHAR, STRUCT(x INTEGER)))[]';
	const run = async (path: string | Array<string>, keepEmpty = false) => {
		const connection = await (await DuckDBInstance.create()).connect();
		await connection.run('CREATE SCHEMA school');
		await connection.run(`CREATE TABLE school.classes AS SELECT CAST(v AS ${DUCK}) AS data FROM (VALUES
			([{'student': {'name': 'Dana', 'home city': 'Haifa'},
				'grades': [{'course': 'math', 'points': [1, 2]}, {'course': 'art', 'points': []}],
				'meta': MAP {'k': {'x': 7}}}]),
			([])) AS rows(v)`);
		const sql = unnestSql(parseType(DUCK, { dialect: 'duckdb' }), path, {
			dialect: 'duckdb',
			table: 'school.classes',
			column: 'data',
			keepEmpty
		});
		const reader = await connection.runAndReadAll(sql);
		// SQL doesn't guarantee an order without ORDER BY.
		return reader.getRowsJson().sort();
	};

	it('returns the values at a path', async () => {
		expect(await run('[].student.`home city`')).toEqual([['Haifa']]);
		expect(await run('[].grades[].course')).toEqual([['art'], ['math']]);
		expect(await run(['[].student.name', '[].grades[].points[]'])).toEqual([
			['Dana', 1],
			['Dana', 2]
		]);
		expect(await run(['[].meta{key}', '[].meta{value}.x'])).toEqual([['k', 7]]);
	});

	it('can keep rows with empty arrays', async () => {
		const rows = await run('[].grades[].points[]', true);
		expect(rows).toHaveLength(4);
		expect(rows.filter(([value]) => value === null)).toHaveLength(2);
	});
});

it('writes queries for very wide rows quickly', () => {
	const fields = Array.from({ length: 60000 }, (_, i) => `field_${i} integer`);
	const type = parseType(`array(row(${fields.join(',')}))`, { dialect: 'trino' });
	const start = Date.now();
	unnestSql(type, '[].field_5', { dialect: 'trino', table: 't', column: 'c' });
	expect(Date.now() - start).toBeLessThan(1500);
});
