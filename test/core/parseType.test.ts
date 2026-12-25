import { parseType, safeParseType } from '../../src/core/parseType';
import { TypeParseError } from '../../src/core/errors';
import { TypeNode } from '../../src/core/types';

const primitive = (
	name: string,
	...params: Array<string | number>
): TypeNode => ({ kind: 'primitive', name, params });
const int = primitive('int');
const string = primitive('string');

const errorOf = (input: unknown, dialect?: 'hive' | 'spark') => {
	const result = safeParseType(input as string, { dialect });
	if (result.ok) {
		throw new Error(`Expected a parse error, got ${JSON.stringify(result)}`);
	}
	return result.error;
};

describe('parseType: primitives', () => {
	it.each<[string, TypeNode]>([
		['int', int],
		['  INT  ', int],
		['decimal(10,2)', primitive('decimal', 10, 2)],
		['decimal( 10 , -2 )', primitive('decimal', 10, -2)],
		['custom(9007199254740993)', primitive('custom', '9007199254740993')],
		['varchar(max)', primitive('varchar', 'max')],
		['double precision', primitive('double precision')],
		[
			'timestamp  with local time zone',
			primitive('timestamp with local time zone')
		],
		['timestamp with time zone', primitive('timestamp with time zone')],
		['interval day to second', primitive('interval day to second')],
		['interval year', primitive('interval year')],
		['interval_day_time', primitive('interval_day_time')],
		['geometry_from_the_future', primitive('geometry_from_the_future')]
	])('%s', (input, expected) => {
		expect(parseType(input)).toEqual(expected);
	});
});

describe('parseType: nested types', () => {
	it('parses arrays, maps and unions, ignoring case and whitespace', () => {
		expect(parseType('ARRAY< Map<string,\n int> >')).toEqual({
			kind: 'array',
			element: { kind: 'map', key: string, value: int }
		});
		expect(parseType('uniontype<int,array<string>>')).toEqual({
			kind: 'union',
			members: [{ type: int }, { type: { kind: 'array', element: string } }]
		});
	});

	it('keeps field order, case, duplicates and integer-like names', () => {
		expect(parseType('struct<Zed: string, id:string, id:int,1:int>')).toEqual({
			kind: 'struct',
			fields: [
				{ name: 'Zed', type: string },
				{ name: 'id', type: string },
				{ name: 'id', type: int },
				{ name: '1', type: int }
			]
		});
	});

	it('parses an empty struct', () => {
		expect(parseType('struct<>')).toEqual({ kind: 'struct', fields: [] });
	});

	it.each([
		['map', 'struct<map:int>'],
		['struct', 'struct<struct:int>'],
		['comment', 'struct<comment:int>'],
		['not', 'struct<not:int>'],
		['first name', 'struct<first name:int>'],
		['1-a', 'struct<1-a:int>'],
		['$x.y@z', 'struct<$x.y@z:int>'],
		['שם', 'struct<שם:int>'],
		['a:b,`c>', 'struct<`a:b,``c>`:int>']
	])('accepts %s as a field name', (name, input) => {
		expect(parseType(input)).toEqual({
			kind: 'struct',
			fields: [{ name, type: int }]
		});
	});

	it('reads comments without letting them affect structure', () => {
		expect(
			parseType(
				'struct<a:int comment \'it\\\'s, <x>: ok\',b:string COMMENT "say ""hi""">'
			)
		).toEqual({
			kind: 'struct',
			fields: [
				{ name: 'a', type: int, comment: 'it\'s, <x>: ok' },
				{ name: 'b', type: string, comment: 'say "hi"' }
			]
		});
	});
});

describe('parseType: escapes in comments', () => {
	it.each([
		['\\u3042', '\u3042'],
		['\\101', 'A'],
		['a\\bc', 'a\bc'],
		['\\0', '\0'],
		['\\n\\t\\\\', '\n\t\\'],
		['\\q\\u12', 'qu12']
	])('%s', (escaped, comment) => {
		expect(parseType(`struct<a:int comment '${escaped}'>`)).toMatchObject({
			fields: [{ comment }]
		});
	});
});

describe('parseType: Spark', () => {
	it('allows a missing colon, NOT NULL and comments', () => {
		expect(
			parseType(
				'STRUCT<a INT NOT NULL COMMENT \'x\', b: STRING, `c d` ARRAY<INT>, e DECIMAL(10,2)>',
				{ dialect: 'spark' }
			)
		).toEqual({
			kind: 'struct',
			fields: [
				{ name: 'a', type: int, nullable: false, comment: 'x' },
				{ name: 'b', type: string },
				{ name: 'c d', type: { kind: 'array', element: int } },
				{ name: 'e', type: primitive('decimal', 10, 2) }
			]
		});
	});

	it('has no uniontype', () => {
		expect(errorOf('uniontype<int>', 'spark').position).toBe(9);
	});
});

describe('parseType: errors', () => {
	it.each([
		['struct<a:int>>', 13],
		['struct<a:int', 12],
		['struct<a int>', 12],
		['array<>', 6],
		['array', 5],
		['array<int,string>', 9],
		['map<string>', 10],
		['struct<a:int,>', 13],
		['struct<a:>', 9],
		['struct<:int>', 7],
		['decimal()', 8],
		['decimal(10', 10],
		['int string', 4],
		['struct<a:int comment>', 20],
		['struct<a:int comment \'x>', 21],
		['struct<`a:int>', 7],
		['', 0],
		['   ', 3]
	])('%s fails at position %i', (input, position) => {
		expect(errorOf(input).position).toBe(position);
	});

	it('describes what was expected and found', () => {
		const error = errorOf('struct<a:int>>');
		expect(error).toBeInstanceOf(TypeParseError);
		expect(error).toBeInstanceOf(SyntaxError);
		expect(error).toMatchObject({
			name: 'TypeParseError',
			position: 13,
			expected: 'end of input',
			found: '">"',
			message: 'Expected end of input but found ">" at position 13'
		});
		expect(() => parseType('struct<a:int>>')).toThrow(error.message);
	});

	it.each([[undefined], [null], [42], [{}]])(
		'returns an error for non-string input: %p',
		input => {
			expect(errorOf(input).expected).toBe('a type string');
		}
	);

	it('limits nesting depth instead of overflowing the stack', () => {
		const nested = (depth: number) =>
			'array<'.repeat(depth) + 'int' + '>'.repeat(depth);
		expect(safeParseType(nested(256)).ok).toBe(true);
		expect(errorOf(nested(257)).expected).toBe('at most 256 nested types');
		expect(errorOf('array<'.repeat(100000))).toBeInstanceOf(TypeParseError);
	});

	it('stays fast on input full of unclosed quotes', () => {
		const start = Date.now();
		expect(errorOf('struct<a:int comment ' + '\\\''.repeat(200000))).toBeInstanceOf(
			TypeParseError
		);
		expect(Date.now() - start).toBeLessThan(2000);
	});

	it('rejects unknown dialects as a caller mistake', () => {
		for (const dialect of ['oracle', 'constructor']) {
			expect(() =>
				safeParseType('int', { dialect: dialect as 'hive' })
			).toThrow(RangeError);
		}
	});
});
