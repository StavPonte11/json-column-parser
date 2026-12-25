import { convertTo, detectFormat, switchFormat } from '../site/formats';
import { EXAMPLE, TARGETS } from '../site/state';
import { DIALECT_NAMES, importAny, InputFormat } from '../src/convert/importAny';

const FORMATS: Array<InputFormat> = [...DIALECT_NAMES, 'avro', 'json-schema'];

describe('changing the input format in the playground', () => {
	it.each(FORMATS.flatMap(from => FORMATS.map(to => [from, to] as const)))(
		'keeps the example readable from %s to %s',
		(from, to) => {
			const start = switchFormat(EXAMPLE.type, 'hive', from).text;
			const { text } = switchFormat(start, from, to);
			const { type } = importAny(text, to);
			expect(type.kind).toBe('array');
			for (const target of TARGETS) {
				expect(convertTo(importAny(text, to), target).text).not.toBe('');
			}
		}
	);

	it('rewrites the text only if the new format cannot read it', () => {
		expect(switchFormat('struct<a:int>', 'hive', 'spark')).toEqual({
			text: 'struct<a:int>',
			warnings: []
		});
		expect(switchFormat('struct<a:int>', 'hive', 'bigquery').text).toBe(
			'STRUCT<\n  a INT64\n>'
		);
		// A type pasted before its format was chosen
		expect(switchFormat('row(a integer)', 'hive', 'trino').text).toBe('row(a integer)');
		expect(switchFormat('row(integer)', 'hive', 'trino').text).toBe('row(integer)');
	});

	it('reports what a rewrite loses', () => {
		expect(switchFormat('struct<m:map<string,int>>', 'hive', 'bigquery').warnings).toHaveLength(1);
	});

	it('leaves text alone that it cannot convert', () => {
		expect(switchFormat('struct<a', 'hive', 'trino').text).toBe('struct<a');
		expect(switchFormat('uniontype<int,string>', 'hive', 'trino').text).toBe('uniontype<int,string>');
	});

	it.each([
		['row(a integer)', 'hive', 'trino'],
		['STRUCT(a INTEGER, b VARCHAR[])', 'hive', 'duckdb'],
		['Tuple(a Int32)', 'hive', 'clickhouse'],
		['STRUCT<a ARRAY<INT64>>', 'trino', 'bigquery'],
		['struct<a:int>', 'bigquery', 'hive'],
		['{"type":"record","name":"R","fields":[{"name":"a","type":"int"}]}', 'hive', 'avro'],
		['{"type":"object","properties":{"a":{"type":"string"}}}', 'hive', 'json-schema'],
		['struct<a', 'hive', undefined],
		['not a type', 'hive', undefined]
	] as const)('recognizes %s, read as %s', (text, current, expected) => {
		expect(detectFormat(text, current)).toBe(expected);
	});
});
