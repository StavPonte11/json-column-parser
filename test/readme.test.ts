import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dialect, formatType, safeParseType } from '../src/index';
import { DIALECT_NAMES } from '../src/convert/importAny';

const readme = readFileSync(join(__dirname, '../README.md'), 'utf8');

/** The cells of the rows whose first cell matches. */
const rows = (first: RegExp): Array<Array<string>> =>
	readme
		.split('\n')
		.filter(line => line.startsWith('|'))
		.map(line => line.split('|').slice(1, -1).map(cell => cell.trim()))
		.filter(([cell]) => first.test(cell));

describe('README', () => {
	it('has a valid example for every dialect', () => {
		const examples = rows(/^`[a-z]+`( \(default\))?$/).filter(
			([name]) => name !== '`dialect`'
		);
		expect(examples.map(([name]) => name.split('`')[1])).toEqual(DIALECT_NAMES);
		for (const [name, , example] of examples) {
			const dialect = name.split('`')[1] as Dialect;
			const text = example.slice(1, -1);
			const result = safeParseType(text, { dialect });
			expect([dialect, result.ok]).toEqual([dialect, true]);
			if (result.ok) {
				expect(formatType(result.type, { dialect }).toLowerCase()).toBe(text.toLowerCase());
			}
		}
	});

	it.each<[string, Record<Dialect, string>]>([
		['Maps', { hive: 'map<int,int>', spark: 'map<int,int>', trino: 'map(integer, integer)', bigquery: 'MAP<INT64, INT64>', duckdb: 'MAP(INTEGER, INTEGER)', clickhouse: 'Map(Int32, Int32)' }],
		['Unions', { hive: 'uniontype<int,string>', spark: 'uniontype<int,string>', trino: 'union(integer, varchar)', bigquery: 'UNION<INT64, STRING>', duckdb: 'UNION(a INTEGER, b VARCHAR)', clickhouse: 'Variant(Int32, String)' }],
		['Fields without names', { hive: 'struct<int>', spark: 'struct<int>', trino: 'row(integer)', bigquery: 'STRUCT<INT64>', duckdb: 'STRUCT(INTEGER)', clickhouse: 'Tuple(Int32)' }],
		['Required fields', { hive: 'struct<a:int not null>', spark: 'struct<a:int not null>', trino: 'row(a integer not null)', bigquery: 'STRUCT<a INT64 NOT NULL>', duckdb: 'STRUCT(a INTEGER NOT NULL)', clickhouse: 'Tuple(a Int32)' }],
		['Field comments', { hive: 'struct<a:int comment \'x\'>', spark: 'struct<a:int comment \'x\'>', trino: 'row(a integer comment \'x\')', bigquery: 'STRUCT<a INT64 COMMENT \'x\'>', duckdb: 'STRUCT(a INTEGER COMMENT \'x\')', clickhouse: 'Tuple(a Int32 COMMENT \'x\')' }]
	])('is right about which dialects have %s', (feature, samples) => {
		const [[, ...cells]] = rows(new RegExp(`^${feature}$`));
		const supported = DIALECT_NAMES.map(dialect => {
			const result = safeParseType(samples[dialect], { dialect });
			// The parser accepts more than an engine does, so the feature also has
			// to be written. Unknown names are read as types with parameters.
			return (
				result.ok &&
				result.type.kind !== 'primitive' &&
				formatType(result.type, { dialect }).toLowerCase() ===
					samples[dialect].toLowerCase()
			);
		});
		expect(cells.map(cell => cell.startsWith('Yes'))).toEqual(supported);
	});

	it('links to sections that exist', () => {
		const anchors = [...readme.matchAll(/^#+ (.+)$/gm)].map(([, title]) =>
			title.toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-')
		);
		for (const [, anchor] of readme.matchAll(/\]\(#([^)]+)\)/g)) {
			expect(anchors).toContain(anchor);
		}
	});
});
