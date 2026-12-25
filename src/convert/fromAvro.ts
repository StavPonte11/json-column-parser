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
import { AvroSchema } from './toAvro';

type Imported = { type: TypeNode; nullable: boolean };

const PRIMITIVES = new Map([
	['boolean', 'boolean'],
	['int', 'integer'],
	['long', 'bigint'],
	['float', 'float'],
	['double', 'double'],
	['bytes', 'blob'],
	['string', 'varchar']
]);

const LOGICAL_TYPES = new Map([
	['date', 'date'],
	['uuid', 'uuid'],
	['time-millis', 'time'],
	['time-micros', 'time'],
	['timestamp-millis', 'timestamp with time zone'],
	['timestamp-micros', 'timestamp with time zone'],
	['timestamp-nanos', 'timestamp with time zone'],
	['local-timestamp-millis', 'timestamp_ms'],
	['local-timestamp-micros', 'timestamp'],
	['local-timestamp-nanos', 'timestamp_ns']
]);

class AvroImporter {
	readonly warnings: Array<string> = [];
	/** Named types by full name. Undefined while a type is still being read. */
	private readonly named = new Map<string, TypeNode | undefined>();

	private readonly guard = createGuard();

	read(schema: unknown, path: string, namespace: string): Imported {
		return this.guard(() => this.readSchema(schema, path, namespace));
	}

	private readSchema(
		schema: unknown,
		path: string,
		namespace: string
	): Imported {
		if (Array.isArray(schema)) {
			return this.readUnion(schema, path, namespace);
		}
		if (typeof schema === 'string') {
			return {
				type: this.readName(schema, path, namespace),
				nullable: schema === 'null'
			};
		}
		if (!isObject(schema)) {
			throw new Error(withPath(path, 'Expected an Avro schema'));
		}
		if (typeof schema.type !== 'string') {
			return this.read(schema.type, path, namespace);
		}
		return { type: this.readObject(schema, path, namespace), nullable: false };
	}

	private readName(name: string, path: string, namespace: string): TypeNode {
		const primitiveName = PRIMITIVES.get(name);
		if (primitiveName) {
			return primitive(primitiveName);
		}
		const fullName = [`${namespace}.${name}`, name].find((candidate: string) =>
			this.named.has(candidate)
		);
		if (fullName === undefined) {
			throw new Error(withPath(path, `Unknown Avro type "${name}"`));
		}
		const type = this.named.get(fullName);
		if (!type) {
			throw new Error(withPath(path, `Avro type "${name}" refers to itself`));
		}
		return type;
	}

	private readUnion(
		schemas: Array<unknown>,
		path: string,
		namespace: string
	): Imported {
		const others = schemas.filter(
			schema =>
				schema !== 'null' && !(isObject(schema) && schema.type === 'null')
		);
		const nullable = others.length < schemas.length;
		if (!others.length) {
			throw new Error(withPath(path, 'Expected a type other than null'));
		}
		if (others.length === 1) {
			return { type: this.read(others[0], path, namespace).type, nullable };
		}
		return {
			type: {
				kind: 'union',
				members: others.map((schema: unknown, index: number) => ({
					type: this.read(schema, memberPath(path, {}, index), namespace).type
				}))
			},
			nullable
		};
	}

	private readObject(
		schema: Record<string, unknown>,
		path: string,
		namespace: string
	): TypeNode {
		const { type, logicalType } = schema;
		switch (type) {
		case 'array':
			return {
				kind: 'array',
				element: this.read(schema.items, childPath(path, 'element'), namespace)
					.type
			};
		case 'map':
			return {
				kind: 'map',
				key: primitive('varchar'),
				value: this.read(schema.values, childPath(path, 'value'), namespace)
					.type
			};
		case 'record':
		case 'error':
		case 'enum':
		case 'fixed':
			return this.readNamed(schema, path, namespace);
		default:
			return (
				this.readLogical(schema, String(logicalType)) ??
				this.readName(String(type), path, namespace)
			);
		}
	}

	private readNamed(
		schema: Record<string, unknown>,
		path: string,
		outerNamespace: string
	): TypeNode {
		if (typeof schema.name !== 'string') {
			throw new Error(withPath(path, `An Avro ${schema.type} needs a name`));
		}
		const parts = schema.name.split('.');
		const shortName = parts.pop() as string;
		const namespace = parts.length
			? parts.join('.')
			: typeof schema.namespace === 'string'
				? schema.namespace
				: outerNamespace;
		const fullName = namespace ? `${namespace}.${shortName}` : shortName;

		this.named.set(fullName, undefined);
		const type = this.readNamedContent(schema, path, namespace);
		this.named.set(fullName, type);
		return type;
	}

	private readNamedContent(
		schema: Record<string, unknown>,
		path: string,
		namespace: string
	): TypeNode {
		const { type, fields, symbols, size, logicalType } = schema;
		if (type === 'fixed') {
			const logical = this.readLogical(schema, String(logicalType));
			if (!logical) {
				this.warnings.push(withPath(path, `the fixed size ${size} is lost`));
			}
			return logical ?? primitive('blob');
		}
		if (type === 'enum') {
			if (!Array.isArray(symbols)) {
				throw new Error(withPath(path, 'An Avro enum needs symbols'));
			}
			return enumType(symbols.map(String));
		}
		if (!Array.isArray(fields)) {
			throw new Error(withPath(path, 'An Avro record needs fields'));
		}
		return {
			kind: 'struct',
			fields: fields.map((field: unknown, index: number) => {
				if (!isObject(field) || typeof field.name !== 'string') {
					throw new Error(withPath(path, 'An Avro field needs a name'));
				}
				const { name, doc } = field;
				const imported = this.read(
					field.type,
					fieldPath(path, { name }, index),
					namespace
				);
				const result: Field = { name, type: imported.type };
				if (typeof doc === 'string') {
					result.comment = doc;
				}
				if (!imported.nullable) {
					result.nullable = false;
				}
				return result;
			})
		};
	}

	private readLogical(
		{ precision, scale }: Record<string, unknown>,
		logicalType: string
	): TypeNode | undefined {
		if (logicalType === 'decimal' && typeof precision === 'number') {
			return primitive(
				'decimal',
				precision,
				typeof scale === 'number' ? scale : 0
			);
		}
		const name = LOGICAL_TYPES.get(logicalType);
		return name ? primitive(name) : undefined;
	}
}

/**
 * Read an Avro schema, given as parsed JSON.
 * @throws Error when the schema is invalid or recursive
 */
export const fromAvro = (
	schema: AvroSchema,
	options: ImportOptions = {}
): ImportResult => {
	const importer = new AvroImporter();
	const { type } = importer.read(schema, '', '');
	return finishImport(type, importer.warnings, options);
};
