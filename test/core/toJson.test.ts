import { parser, parseType, toJson } from '../../src/index';
import { hiveColumnsToTest } from '../testSubjects';

const convert = (input: string) => toJson(parseType(input));

describe('toJson', () => {
	const { invalid1, invalid2, invalid3, ...valid } = hiveColumnsToTest;

	it.each(Object.entries(valid))(
		'matches the 2.0.0 output for %s',
		(_name, input) => {
			expect(convert(input)).toEqual(parser.parseColumnType(input));
		}
	);

	it.each([invalid1, invalid2, invalid3])('rejects %s', input => {
		expect(() => parseType(input)).toThrow(SyntaxError);
	});

	it.each([
		['int', 'int'],
		['struct<>', {}],
		['STRUCT<a: INT>', { a: 'int' }],
		['struct<price:decimal(10,2)>', { price: 'decimal(10,2)' }],
		['array<map<string,int>>', [{ $map: { key: 'string', value: 'int' } }]],
		['uniontype<int,array<string>>', { $union: ['int', ['string']] }]
	])('converts %s', (input, expected) => {
		expect(convert(input)).toEqual(expected);
	});

	it('keeps the names of DuckDB union members', () => {
		const type = parseType('UNION(n INTEGER, s VARCHAR)', { dialect: 'duckdb' });
		expect(toJson(type)).toEqual({ $union: { n: 'integer', s: 'varchar' } });
	});

	it('throws instead of dropping a duplicate field', () => {
		expect(() => convert('struct<a:struct<id:string,id:int>>')).toThrow(
			'Duplicate field name "id"'
		);
	});

	it('throws when a field has no name', () => {
		expect(() =>
			toJson({
				kind: 'struct',
				fields: [{ type: { kind: 'primitive', name: 'int', params: [] } }]
			})
		).toThrow('without a name');
	});

	it('treats __proto__ and constructor as ordinary names', () => {
		expect(
			JSON.stringify(convert('struct<__proto__:int,constructor:string>'))
		).toBe('{"__proto__":"int","constructor":"string"}');
	});
});

it('writes the precision where the dialects write it', () => {
	const type = parseType('array(timestamp(3) with time zone)', { dialect: 'trino' });
	expect(toJson(type)).toEqual(['timestamp(3) with time zone']);
});
