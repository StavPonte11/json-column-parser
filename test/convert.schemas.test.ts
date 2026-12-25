import Ajv from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import * as avsc from 'avsc';
import {
	Dialect,
	formatType,
	fromAvro,
	fromJsonSchema,
	parseType,
	toAvro,
	toJsonSchema
} from '../src/index';

const SPARK =
	'struct<id:bigint not null,n:int,s:string comment \'the \\\'name\\\'\',ok:boolean,f:float,d:double,day:date,at:timestamp,raw:binary,tags:array<string>,m:map<string,struct<x:int>>>';
const spark = { dialect: 'spark' } as const;
const importAs = (
	importer: typeof fromAvro | typeof fromJsonSchema,
	schema: unknown,
	dialect: Dialect = 'spark'
) => {
	const { type, warnings } = importer(schema as never, { dialect });
	return [formatType(type, { dialect }), ...warnings];
};

describe('JSON Schema', () => {
	const ajv = addFormats(new Ajv());

	it('exports a schema that real validators accept', () => {
		const { schema, warnings } = toJsonSchema(parseType(SPARK, spark), spark);
		const validate = ajv.compile(schema);
		const valid = {
			id: 1,
			n: null,
			s: 'x',
			at: '2024-01-01T00:00:00Z',
			tags: ['a', null],
			m: { k: { x: 1 } }
		};
		expect(warnings).toEqual([]);
		expect(schema).toMatchObject({
			$schema: 'https://json-schema.org/draft/2020-12/schema',
			type: 'object',
			required: ['id'],
			properties: { s: { type: ['string', 'null'], description: 'the \'name\'' } }
		});
		expect(validate(valid)).toBe(true);
		for (const wrong of [
			{ id: null },
			{ id: undefined },
			{ n: 2147483648 },
			{ tags: [1] },
			{ m: { k: { x: 'a' } } },
			{ day: 'today' }
		]) {
			expect(validate(JSON.parse(JSON.stringify({ ...valid, ...wrong })))).toBe(false);
		}
	});

	it('gives back the same type after an import', () => {
		const { schema } = toJsonSchema(parseType(SPARK, spark), spark);
		expect(importAs(fromJsonSchema, schema)).toEqual([SPARK]);
	});

	it.each([
		['decimal(10,2)', { type: 'number' }, 'exact precision'],
		['timestamp_ntz', { type: 'string' }, 'plain string'],
		['varchar(5)', { type: 'string', maxLength: 5 }, undefined],
		['foo', {}, 'foo']
	])('exports %s', (input, expected, warning) => {
		const { schema, warnings } = toJsonSchema(parseType(input, spark), spark);
		expect(schema).toEqual({
			$schema: 'https://json-schema.org/draft/2020-12/schema',
			...expected
		});
		expect(warnings.join()).toContain(warning ?? '');
		expect(warnings).toHaveLength(warning ? 1 : 0);
	});

	it('exports enums, unions, tuples and fixed-size arrays', () => {
		const check = (input: string, dialect: Dialect, good: unknown, bad: unknown) => {
			const { schema } = toJsonSchema(parseType(input, { dialect }), { dialect });
			const validate = new Ajv({ strictTypes: false }).compile(schema);
			expect([validate(good), validate(bad)]).toEqual([true, false]);
		};
		check('Tuple(a Nullable(Enum8(\'x\' = 1)))', 'clickhouse', { a: null }, { a: 'y' });
		check('uniontype<int,string>', 'hive', 'a', true);
		check('row(boolean, varchar)', 'trino', [true, 'a'], ['a', true]);
		check('INTEGER[2]', 'duckdb', [1, 2], [1]);
	});

	it('imports references, nullable shapes and integer ranges', () => {
		expect(
			importAs(fromJsonSchema, {
				$defs: { p: { type: 'object', properties: { x: { type: 'number' } } } },
				type: 'object',
				required: ['a', 'b'],
				properties: {
					a: { $ref: '#/$defs/p' },
					b: { anyOf: [{ type: 'string' }, { type: 'null' }] },
					c: { type: 'integer', minimum: 0, maximum: 100 },
					d: { type: 'integer' },
					e: { type: ['null', 'boolean'] },
					f: { type: 'object', additionalProperties: { type: 'integer' } }
				}
			})
		).toEqual([
			'struct<a:struct<x:double> not null,b:string,c:tinyint,d:bigint,e:boolean,f:map<string,bigint>>'
		]);
	});

	it('reports what it cannot import', () => {
		const importField = (schema: unknown, dialect?: Dialect) =>
			importAs(
				fromJsonSchema,
				{ type: 'object', properties: { a: schema } },
				dialect
			);
		expect(importField({ enum: ['x', 'y'] })).toEqual([
			'struct<a:string>',
			'a: enum becomes a string'
		]);
		expect(importField({ type: ['string', 'integer'] }, 'duckdb')[0]).toBe(
			'STRUCT(a UNION(member1 VARCHAR, member2 BIGINT))'
		);
		for (const schema of [
			{ allOf: [{ type: 'string' }] },
			{ not: {} },
			{ type: 'object' },
			{ type: 'array' },
			{ enum: [1, 'x'] },
			{ type: 'object', properties: {}, additionalProperties: { type: 'string' } }
		]) {
			expect(importField(schema, 'duckdb').slice(1).join()).toMatch(/^a: /);
		}
		expect(importField({}, 'duckdb')).toEqual(['STRUCT(a JSON)']);
	});

	it('rejects recursive, missing and invalid schemas', () => {
		const recursive = {
			$defs: { n: { type: 'array', items: { $ref: '#/$defs/n' } } },
			$ref: '#/$defs/n'
		};
		expect(() => importAs(fromJsonSchema, recursive)).toThrow('refers to itself');
		expect(() => importAs(fromJsonSchema, { $ref: '#/$defs/x' })).toThrow('#/$defs/x');
		expect(() => importAs(fromJsonSchema, { $ref: 'http://x' })).toThrow('http://x');
		for (const invalid of [null, 'x', 5, []]) {
			expect(() => importAs(fromJsonSchema, invalid)).toThrow('Expected a JSON Schema');
		}
	});
});

describe('Avro', () => {
	it('exports a schema that a real Avro library can use', () => {
		const { schema, warnings } = toAvro(parseType(SPARK, spark), {
			...spark,
			name: 'Order',
			namespace: 'com.shop'
		});
		expect(warnings).toEqual([]);
		expect(schema).toMatchObject({
			type: 'record',
			name: 'Order',
			namespace: 'com.shop',
			fields: expect.arrayContaining([
				{ name: 'id', type: 'long' },
				{ name: 'n', type: ['null', 'int'], default: null },
				{
					name: 'at',
					type: ['null', { type: 'long', logicalType: 'timestamp-micros' }],
					default: null
				}
			])
		});
		const type = avsc.Type.forSchema(schema as avsc.Schema, { wrapUnions: false });
		const value = { id: 1, n: null, s: 'x', ok: true, f: 0.5, d: 1.5, day: 1, at: 5, raw: Buffer.from('a'), tags: ['a', null], m: { k: { x: 1 } } };
		expect(JSON.stringify(type.fromBuffer(type.toBuffer(value)))).toBe(JSON.stringify(value));
	});

	it('gives back the same type after an import', () => {
		const input = SPARK.replace('raw:binary', 'raw:binary,p:decimal(10,2),l:timestamp_ntz');
		const { schema } = toAvro(parseType(input, spark), spark);
		expect(importAs(fromAvro, schema)).toEqual([input]);
		expect(importAs(fromAvro, JSON.parse(JSON.stringify(schema)))).toEqual([input]);
	});

	it('gives every record a unique valid name and reports changed field names', () => {
		const { schema, warnings } = toAvro(
			parseType('struct<`a b`:struct<x:int>,a_b:struct<x:int>,`1`:int>')
		);
		expect(() => avsc.Type.forSchema(schema as avsc.Schema)).not.toThrow();
		expect(warnings).toEqual([
			'`a b`: renamed to a_b_2, because Avro allows only letters, digits and _',
			'1: renamed to _1, because Avro allows only letters, digits and _'
		]);
	});

	it('exports enums, unions and maps without string keys', () => {
		const convert = (input: string, dialect: Dialect) => {
			const result = toAvro(parseType(input, { dialect }), { dialect });
			avsc.Type.forSchema(result.schema as avsc.Schema);
			return result;
		};
		expect(convert('Enum8(\'a\' = 1)', 'clickhouse').schema).toMatchObject({
			type: 'enum',
			symbols: ['a']
		});
		expect(convert('Enum8(\'a b\' = 1)', 'clickhouse')).toEqual({
			schema: 'string',
			warnings: ['enum becomes a string, because Avro allows only letters, digits and _']
		});
		expect(convert('struct<u:uniontype<int,string>>', 'hive').schema).toMatchObject({
			fields: [{ type: ['null', 'int', 'string'] }]
		});
		const map = convert('map<int,string>', 'hive');
		expect(map.schema).toMatchObject({ type: 'array', items: { type: 'record' } });
		expect(map.warnings).toHaveLength(1);
		expect(() => convert('uniontype<int,int>', 'hive')).toThrow('int');
	});

	it('imports named types, logical types and unions', () => {
		expect(
			importAs(fromAvro, {
				type: 'record',
				name: 'R',
				namespace: 'n',
				fields: [
					{ name: 'a', type: { type: 'record', name: 'P', fields: [{ name: 'x', type: 'int' }] } },
					{ name: 'b', type: ['null', 'P'] },
					{ name: 'c', type: { type: 'array', items: 'n.P' } },
					{ name: 'd', type: { type: 'fixed', name: 'F', size: 8, logicalType: 'decimal', precision: 9, scale: 1 } },
					{ name: 'e', type: [{ type: 'string' }, 'null'], doc: 'x' },
					{ name: 'f', type: { type: 'long', logicalType: 'timestamp-millis' } }
				]
			})
		).toEqual([
			'struct<a:struct<x:int not null> not null,b:struct<x:int not null>,c:array<struct<x:int not null>> not null,d:decimal(9,1) not null,e:string comment \'x\',f:timestamp not null>'
		]);
	});

	it('reports what is lost, and rejects invalid or recursive schemas', () => {
		expect(importAs(fromAvro, { type: 'enum', name: 'E', symbols: ['A'] })).toEqual([
			'string',
			'enum becomes a string'
		]);
		expect(() => importAs(fromAvro, ['int', 'string'])).toThrow('no union type');
		expect(importAs(fromAvro, ['int', 'string'], 'clickhouse')[0]).toBe(
			'Variant(Int32, String)'
		);
		const recursive = {
			type: 'record',
			name: 'Node',
			fields: [{ name: 'next', type: ['null', 'Node'] }]
		};
		expect(() => importAs(fromAvro, recursive)).toThrow('refers to itself');
		for (const invalid of ['nope', null, 5, { type: 'record', name: 'x' }, { type: 'array' }, [], ['null']]) {
			expect(() => importAs(fromAvro, invalid)).toThrow();
		}
	});
});

describe('schemas that expand to a huge type', () => {
	const levels = Array.from({ length: 40 }, (_, i) => i);

	it('are rejected quickly', () => {
		const $defs = Object.fromEntries(
			levels.map(i => {
				const next = i === 39 ? { type: 'string' } : { $ref: `#/$defs/d${i + 1}` };
				return [`d${i}`, { type: 'object', properties: { a: next, b: next } }];
			})
		);
		expect(() => fromJsonSchema({ $defs, $ref: '#/$defs/d0' })).toThrow('too large');

		const avro = levels.reduce<object | string>(
			(inner, i) => ({
				type: 'record',
				name: `R${i}`,
				fields: [
					{ name: 'a', type: inner },
					{ name: 'b', type: i ? `R${i - 1}` : 'string' }
				]
			}),
			'string'
		);
		expect(() => fromAvro(avro as never)).toThrow('too large');
	});
});

describe('schemas, found in review', () => {
	it('puts the Avro namespace on named types, also inside an array', () => {
		const { schema } = toAvro(parseType('array<struct<a:int,b:struct<c:int>>>'), {
			namespace: 'com.x'
		});
		expect(schema).not.toHaveProperty('namespace');
		const text = JSON.stringify(schema);
		expect(text).toContain('"name":"Schema_item","namespace":"com.x"');
		// Records inside another record inherit it.
		expect(text.match(/namespace/g)).toHaveLength(1);
	});

	const read = (schema: object) => {
		const { type, warnings } = fromJsonSchema(schema as never);
		return [formatType(type), warnings.length];
	};

	it.each<[string, object, string, number]>([
		['tuples from older drafts', { type: 'object', properties: { p: { type: 'array', items: [{ type: 'string' }] } } }, 'struct<p:string>', 2],
		['objects without a type', { properties: { p: { type: 'string' } } }, 'struct<p:string>', 0],
		['properties that are never allowed', { type: 'object', properties: { p: false, q: { type: 'string' } } }, 'struct<q:string>', 0]
	])('reads %s', (_name, schema, text, warnings) => {
		expect(read(schema)).toEqual([text, warnings]);
	});

	it('explains that named anchors are not supported', () => {
		expect(() => read({ properties: { p: { $ref: '#addr' } } })).toThrow('Cannot find #addr');
	});

	it('refuses types that are too deep to be parsed again', () => {
		let avro: unknown = 'int';
		let json: object = { type: 'string' };
		for (let depth = 0; depth < 5000; depth++) {
			avro = { type: 'array', items: avro };
			json = { type: 'array', items: json };
		}
		expect(() => fromAvro(avro as never)).toThrow('256 nested');
		expect(() => fromJsonSchema(json as never)).toThrow('256 nested');
	});

	it('handles very wide structs quickly', () => {
		const names = Array.from({ length: 60000 }, (_, i) => `field_${i}:int`);
		const type = parseType(`struct<${names.join(',')}>`);
		const start = Date.now();
		toJsonSchema(type);
		expect(Date.now() - start).toBeLessThan(1500);
	});
});
