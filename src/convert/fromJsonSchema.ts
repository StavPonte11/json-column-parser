import { Field, TypeNode } from '../core/types';
import { childPath, fieldPath, memberPath, withPath } from '../schema/path';
import {
	createGuard,
	enumType,
	finishImport,
	ImportOptions,
	ImportResult,
	isObject,
	primitive
} from './importType';
import { JsonSchema } from './toJsonSchema';

type Imported = { type: TypeNode; nullable: boolean };

const INTEGER_RANGES: Array<[string, number, number]> = [
	['tinyint', -128, 127],
	['smallint', -32768, 32767],
	['integer', -2147483648, 2147483647]
];

const STRING_FORMATS: Record<string, string> = {
	date: 'date',
	'date-time': 'timestamp with time zone',
	uuid: 'uuid'
};

const UNSUPPORTED = ['allOf', 'not', 'if', 'patternProperties', 'prefixItems'];

class JsonSchemaImporter {
	readonly warnings: Array<string> = [];
	private readonly activeRefs = new Set<string>();
	private readonly guard = createGuard();

	constructor(private readonly root: unknown) {}

	read(schema: unknown, path: string): Imported {
		return this.guard(() => this.readSchema(schema, path));
	}

	private readSchema(schema: unknown, path: string): Imported {
		if (schema === true) {
			return { type: primitive('json'), nullable: true };
		}
		if (!isObject(schema)) {
			throw new Error(withPath(path, 'Expected a JSON Schema object'));
		}
		if (typeof schema.$ref === 'string') {
			return this.readRef(schema.$ref, path);
		}
		const unsupported = UNSUPPORTED.find((keyword: string) => keyword in schema);
		if (unsupported) {
			return this.anyJson(path, `${unsupported} is not supported`);
		}
		if (Array.isArray(schema.enum) || 'const' in schema) {
			return this.readEnum(
				Array.isArray(schema.enum) ? schema.enum : [schema.const],
				path
			);
		}
		const alternatives = schema.anyOf ?? schema.oneOf;
		if (Array.isArray(alternatives)) {
			return this.readAlternatives(alternatives, path);
		}
		if (Array.isArray(schema.type)) {
			return this.readAlternatives(
				schema.type.map((type: unknown) => ({ ...schema, type })),
				path
			);
		}
		return {
			type: this.readType(schema, path),
			nullable: schema.type === undefined || schema.type === 'null'
		};
	}

	private readRef(ref: string, path: string): Imported {
		if (this.activeRefs.has(ref)) {
			throw new Error(withPath(path, `${ref} refers to itself`));
		}
		let target: unknown = /^#(\/|$)/.test(ref) ? this.root : undefined;
		for (const part of ref.split('/').slice(1)) {
			const key = decodeURIComponent(part)
				.replace(/~1/g, '/')
				.replace(/~0/g, '~');
			target =
				isObject(target) && Object.prototype.hasOwnProperty.call(target, key)
					? target[key]
					: undefined;
		}
		if (target === undefined) {
			throw new Error(withPath(path, `Cannot find ${ref} in this schema`));
		}
		this.activeRefs.add(ref);
		const result = this.read(target, path);
		this.activeRefs.delete(ref);
		return result;
	}

	private readEnum(values: Array<unknown>, path: string): Imported {
		const nullable = values.includes(null);
		const strings = values.filter((value: unknown) => value !== null);
		if (!strings.length || strings.some(value => typeof value !== 'string')) {
			return this.anyJson(path, 'an enum of other values than strings');
		}
		return { type: enumType(strings as Array<string>), nullable };
	}

	private readAlternatives(schemas: Array<unknown>, path: string): Imported {
		const isNull = (schema: unknown) =>
			isObject(schema) && schema.type === 'null';
		const others = schemas.filter((schema: unknown) => !isNull(schema));
		const nullable = others.length < schemas.length;

		if (others.length === 1) {
			const result = this.read(others[0], path);
			return { type: result.type, nullable: nullable || result.nullable };
		}
		if (!others.length) {
			return this.anyJson(path, 'only null is allowed');
		}
		const members = others.map((schema: unknown, index: number) =>
			this.read(schema, memberPath(path, {}, index))
		);
		return {
			type: { kind: 'union', members: members.map(({ type }) => ({ type })) },
			nullable: nullable || members.some(member => member.nullable)
		};
	}

	private readType(schema: JsonSchema, path: string): TypeNode {
		switch (schema.type) {
		case 'boolean':
			return primitive('boolean');
		case 'integer':
			return this.readInteger(schema);
		case 'number':
			return primitive(schema.format === 'float' ? 'float' : 'double');
		case 'string':
			return this.readString(schema);
		case 'array':
			// Before draft 2020-12, a list of items described a tuple.
			return schema.items === undefined || Array.isArray(schema.items)
				? this.anyJson(
					path,
					schema.items ? 'a tuple is not supported' : 'an array without items'
				).type
				: {
					kind: 'array',
					element: this.read(schema.items, childPath(path, 'element')).type
				};
		case 'object':
			return this.readObject(schema, path);
		case undefined:
			if (isObject(schema.properties)) {
				return this.readObject(schema, path);
			}
			return Object.keys(schema).some(key => !/^(\$|title|desc)/.test(key))
				? this.anyJson(path, 'a schema without a type').type
				: primitive('json');
		default:
			return this.anyJson(path, `type ${JSON.stringify(schema.type)}`).type;
		}
	}

	private readInteger({ format, minimum, maximum }: JsonSchema): TypeNode {
		if (format === 'int32') {
			return primitive('integer');
		}
		const range = INTEGER_RANGES.find(
			([, min, max]) =>
				typeof minimum === 'number' &&
				typeof maximum === 'number' &&
				minimum >= min &&
				maximum <= max
		);
		return primitive(range ? range[0] : 'bigint');
	}

	private readString(schema: JsonSchema): TypeNode {
		const { format, maxLength, contentEncoding } = schema;
		if (contentEncoding === 'base64') {
			return primitive('blob');
		}
		if (
			typeof format === 'string' &&
			Object.prototype.hasOwnProperty.call(STRING_FORMATS, format)
		) {
			return primitive(STRING_FORMATS[format]);
		}
		return typeof maxLength === 'number' && maxLength > 0
			? primitive('varchar', maxLength)
			: primitive('varchar');
	}

	private readObject(schema: JsonSchema, path: string): TypeNode {
		const { properties, required, additionalProperties } = schema;
		if (!isObject(properties)) {
			return isObject(additionalProperties)
				? {
					kind: 'map',
					key: primitive('varchar'),
					value: this.read(additionalProperties, childPath(path, 'value')).type
				}
				: this.anyJson(path, 'an object without properties').type;
		}
		if (isObject(additionalProperties)) {
			this.warnings.push(withPath(path, 'additionalProperties are lost'));
		}

		const allowed = Object.entries(properties).filter(
			([, property]) => property !== false
		);
		return {
			kind: 'struct',
			fields: allowed.map(([name, property], index) => {
				const { type, nullable } = this.read(
					property,
					fieldPath(path, { name }, index)
				);
				const field: Field = { name, type };
				if (isObject(property) && typeof property.description === 'string') {
					field.comment = property.description;
				}
				if (!nullable && Array.isArray(required) && required.includes(name)) {
					field.nullable = false;
				}
				return field;
			})
		};
	}

	private anyJson(path: string, reason: string): Imported {
		this.warnings.push(withPath(path, `${reason}, so any JSON is allowed`));
		return { type: primitive('json'), nullable: true };
	}
}

/**
 * Read a JSON Schema. Only references inside the same schema are followed.
 * @throws Error when the schema is invalid or recursive
 */
export const fromJsonSchema = (
	schema: JsonSchema,
	options: ImportOptions = {}
): ImportResult => {
	const importer = new JsonSchemaImporter(schema);
	const { type } = importer.read(schema, '');
	return finishImport(type, importer.warnings, options);
};
