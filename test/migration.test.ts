import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parser as v2 } from 'json-column-parser-v2';
import { parser, TypeParseError } from '../src/index';

const guide = readFileSync(join(__dirname, '../MIGRATION.md'), 'utf8');

/** The table of changed output: a type, its result in 2.x and in 3.0. */
const rows = [...guide.matchAll(/^\| `(.+?)` \| `(.+?)` \| (?:`(.+?)`|Error) \|$/gm)].map(
	([, type, before, after]) => ({ type, before, after })
);

describe('migration guide', () => {
	it('has a table that these tests can read', () => {
		expect(rows).toHaveLength(15);
	});

	it.each(rows)('is right about $type', ({ type, before, after }) => {
		expect(JSON.stringify(v2.parseColumnType(type))).toBe(before);
		if (after === undefined) {
			expect(() => parser.parseColumnType(type)).toThrow();
		} else {
			expect(JSON.stringify(parser.parseColumnType(type))).toBe(after);
		}
	});
});

describe('types that worked in 2.x', () => {
	it.each([
		'string',
		'decimal(10,2)',
		'struct<c:varchar(20)>',
		'struct<a:array<int>,b:int>',
		'array<array<int>>',
		'array(varchar)',
		'array(row(sub1:array(varchar),sub2:varchar,name:varchar))',
		'array<struct<student:struct<name:string,id:string,subjects:array<struct<sub_name:string,sub_id:bigint>>>,supply:struct<amount:bigint,product:struct<product_id:string,template:struct<code:string,currency:string>>,color:string>>>'
	])('give the same result: %s', type => {
		expect(parser.parseColumnType(type)).toEqual(v2.parseColumnType(type));
	});

	it('give the same result for many random types', () => {
		let seed = 7;
		const random = (max: number) => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed % max;
		};
		const create = (depth: number, trino: boolean): string => {
			const [open, close] = trino ? '()' : '<>';
			const kind = depth ? random(4) : 3;
			if (kind === 0) {
				return `array${open}${create(depth - 1, trino)}${close}`;
			}
			if (kind < 3) {
				const fields = Array.from(
					{ length: 1 + random(4) },
					(_, index) => `f${index}_x:${create(depth - 1, trino)}`
				);
				return `${trino ? 'row' : 'struct'}${open}${fields.join(',')}${close}`;
			}
			return ['int', 'varchar', 'bigint', 'double'][random(4)];
		};
		for (let round = 0; round < 3000; round++) {
			const type = create(4, round % 2 === 0);
			expect([type, parser.parseColumnType(type)]).toEqual([type, v2.parseColumnType(type)]);
		}
	});
});

describe('parseColumns', () => {
	it('keeps the shape of the result', () => {
		const columns = [
			{ name: 'a', type: 'array<int>', description: 'about a' },
			{ name: 'b', type: 'int', description: undefined }
		];
		expect(parser.parseColumns(columns)).toEqual(v2.parseColumns(columns));
	});

	it('reports a bad column and still parses the others', () => {
		expect(
			parser.parseColumns([
				{ name: 'bad', type: 'struct<a:int' },
				{ name: 'twice', type: 'struct<a:int,a:int>' },
				{ name: 'good', type: 'int' }
			])
		).toEqual([
			{
				colName: 'bad',
				colType: 'struct<a:int',
				colDescription: '',
				colError: 'Expected ">" but found end of input at position 12'
			},
			{
				colName: 'twice',
				colType: 'struct<a:int,a:int>',
				colDescription: '',
				colError: 'Duplicate field name "a" cannot be kept in JSON'
			},
			{ colName: 'good', colType: 'int', colDescription: '' }
		]);
	});

	it('does not hide mistakes in the options', () => {
		expect(() =>
			parser.parseColumns([{ name: 'a', type: 'int' }], { dialect: 'x' as never })
		).toThrow('Unknown dialect');
	});
});

describe('parseColumnType', () => {
	it('accepts a dialect', () => {
		expect(
			parser.parseColumnType('STRUCT<id INT64>', { dialect: 'bigquery' })
		).toEqual({ id: 'int64' });
	});

	it('says where a type is malformed', () => {
		expect(() => parser.parseColumnType('struct<a:int>>')).toThrow(TypeParseError);
	});

	it('reads fields without mistaking a colon for something else', () => {
		expect(parser.parseColumnType('row(a:varchar, "b c":integer, d double)')).toEqual({
			a: 'varchar',
			'b c': 'integer',
			d: 'double'
		});
	});
});
