import { Dialect, Field, PrimitiveType, TypeNode } from '../core/types';
import { childPath, fieldPath, memberPath, withPath } from '../schema/path';
import { toCommonType } from './commonType';
import { enumValues } from './generateCode';

export type JsonSchema = { [keyword: string]: unknown };

export type SchemaExport<T> = {
	schema: T;
	/** What the target format can't express, one sentence for each case. */
	warnings: Array<string>;
};

const integer = (minimum: number, maximum: number): JsonSchema => ({
	type: 'integer',
	minimum,
	maximum
});

const allowNull = (schema: JsonSchema): JsonSchema => {
	if (typeof schema.type === 'string') {
		return {
			...schema,
			type: [schema.type, 'null'],
			...(Array.isArray(schema.enum) ? { enum: [...schema.enum, null] } : {})
		};
	}
	return Array.isArray(schema.anyOf)
		? { anyOf: [...schema.anyOf, { type: 'null' }] }
		: schema;
};

/**
 * Write a JSON Schema (draft 2020-12) for values of a column in JSON form.
 * Fields are required only when they are NOT NULL.
 */
export const toJsonSchema = (
	root: TypeNode,
	{ dialect = 'hive' }: { dialect?: Dialect } = {}
): SchemaExport<JsonSchema> => {
	const warnings: Array<string> = [];

	const writePrimitive = (type: PrimitiveType, path: string): JsonSchema => {
		const common = toCommonType(type, dialect);
		const [length] = common?.params ?? [];
		const warn = (message: string) => warnings.push(withPath(path, message));

		switch (common?.name) {
		case undefined:
			warn(`${type.name} is unknown, so any value is allowed`);
			return {};
		case 'json':
			return {};
		case 'int8':
			return integer(-128, 127);
		case 'int16':
			return integer(-32768, 32767);
		case 'int32':
			return integer(-2147483648, 2147483647);
		case 'uint8':
			return integer(0, 255);
		case 'uint16':
			return integer(0, 65535);
		case 'uint32':
			return integer(0, 4294967295);
		case 'int64':
			return { type: 'integer', format: 'int64' };
		case 'uint64':
		case 'uint128':
		case 'uint256':
			return { type: 'integer', minimum: 0 };
		case 'int128':
		case 'int256':
			return { type: 'integer' };
		case 'decimal':
			warn('a decimal becomes a number without its exact precision');
			return { type: 'number' };
		case 'float32':
			return { type: 'number', format: 'float' };
		case 'float64':
			return { type: 'number', format: 'double' };
		case 'boolean':
			return { type: 'boolean' };
		case 'varchar':
		case 'char':
			return {
				type: 'string',
				...(typeof length === 'number' ? { maxLength: length } : {})
			};
		case 'date':
			return { type: 'string', format: 'date' };
		case 'timestamptz':
			return { type: 'string', format: 'date-time' };
		case 'uuid':
			return { type: 'string', format: 'uuid' };
		case 'binary':
			return { type: 'string', contentEncoding: 'base64' };
		case 'enum':
			return { type: 'string', enum: enumValues(type) };
		case 'time':
		case 'timestamp':
			// The standard formats require a time zone.
			warn(`${type.name} without a time zone becomes a plain string`);
			return { type: 'string' };
		case 'string':
			return { type: 'string' };
		}
	};

	const visitNullable = (
		type: TypeNode,
		path: string,
		required = false
	): JsonSchema => {
		const nullable = dialect === 'clickhouse' ? type.nullable : !required;
		const schema = visit(type, path);
		return nullable ? allowNull(schema) : schema;
	};

	const visitStruct = (fields: Array<Field>, path: string): JsonSchema => {
		const isRequired = ({ type, nullable }: Field) =>
			nullable === false ||
			(dialect === 'clickhouse' && type.nullable !== true);
		const schemas = fields.map((field: Field, index: number) => ({
			...visitNullable(
				field.type,
				fieldPath(path, field, index),
				field.nullable === false
			),
			...(field.comment === undefined ? {} : { description: field.comment })
		}));

		if (fields.some(({ name }) => name === undefined)) {
			return {
				type: 'array',
				prefixItems: schemas,
				minItems: schemas.length,
				maxItems: schemas.length
			};
		}
		const names = fields.map(({ name = '' }) => name);
		const duplicate = names.find(
			(name: string, index: number) => names.indexOf(name) !== index
		);
		if (duplicate !== undefined) {
			throw new Error(`Duplicate field name "${duplicate}" is not supported`);
		}
		const required = fields.filter(isRequired).map(({ name }) => name);
		return {
			type: 'object',
			// Unlike a plain assignment, this keeps a field named __proto__.
			properties: Object.fromEntries(
				names.map((name: string, index: number) => [name, schemas[index]])
			),
			...(required.length ? { required } : {})
		};
	};

	const visit = (type: TypeNode, path: string): JsonSchema => {
		switch (type.kind) {
		case 'primitive':
			return writePrimitive(type, path);
		case 'array':
			return {
				type: 'array',
				items: visitNullable(type.element, childPath(path, 'element')),
				...(type.length === undefined
					? {}
					: { minItems: type.length, maxItems: type.length })
			};
		case 'map':
			return {
				type: 'object',
				additionalProperties: visitNullable(
					type.value,
					childPath(path, 'value')
				)
			};
		case 'union':
			return {
				anyOf: type.members.map((member: Field, index: number) =>
					visit(member.type, memberPath(path, member, index))
				)
			};
		case 'struct':
			return visitStruct(type.fields, path);
		}
	};

	const schema = visit(root, '');
	return {
		schema: {
			$schema: 'https://json-schema.org/draft/2020-12/schema',
			...schema
		},
		warnings
	};
};
