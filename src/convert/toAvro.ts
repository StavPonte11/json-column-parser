import { Dialect, Field, PrimitiveType, TypeNode } from '../core/types';
import { childPath, fieldPath, memberPath, withPath } from '../schema/path';
import { toCommonType } from './commonType';
import { enumValues } from './generateCode';
import { SchemaExport } from './toJsonSchema';

export type AvroSchema =
	| string
	| Array<AvroSchema>
	| { type: AvroSchema; [attribute: string]: unknown };

export type AvroOptions = {
	/** Dialect of the type. Defaults to `hive`. */
	dialect?: Dialect;
	/** Name of the outer record. Defaults to `Schema`. */
	name?: string;
	namespace?: string;
};

const VALID_NAME = /^[A-Za-z_]\w*$/;
const NAME_RULE = 'because Avro allows only letters, digits and _';

const toValidName = (name: string): string =>
	name.replace(/\W/g, '_').replace(/^(?=\d|$)/, '_');

const makeUnique = (name: string, taken: Set<string>): string => {
	let unique = name;
	for (let suffix = 2; taken.has(unique); suffix++) {
		unique = `${name}_${suffix}`;
	}
	taken.add(unique);
	return unique;
};

class AvroWriter {
	readonly warnings: Array<string> = [];
	private readonly typeNames = new Set<string>();

	private isInsideRecord = false;

	constructor(
		private readonly dialect: Dialect,
		private readonly namespace: string | undefined
	) {}

	write(type: TypeNode, path: string, name: string): AvroSchema {
		switch (type.kind) {
		case 'primitive':
			return this.writePrimitive(type, path, name);
		case 'array':
			if (type.length !== undefined) {
				this.warn(path, `the fixed length ${type.length} is lost`);
			}
			return {
				type: 'array',
				items: this.writeNullable(
					type.element,
					childPath(path, 'element'),
					`${name}_item`
				)
			};
		case 'map':
			return this.writeMap(type.key, type.value, path, name);
		case 'struct':
			return this.writeRecord(type.fields, path, name);
		case 'union':
			return this.writeUnion(type.members, path, name);
		}
	}

	private writeNullable(
		type: TypeNode,
		path: string,
		name: string,
		required = false
	): AvroSchema {
		const schema = this.write(type, path, name);
		const nullable =
			this.dialect === 'clickhouse' ? type.nullable : !required;
		// Avro unions can't contain unions, so null joins the existing one.
		return nullable
			? ['null', ...(Array.isArray(schema) ? schema : [schema])]
			: schema;
	}

	private writeMap(
		key: TypeNode,
		value: TypeNode,
		path: string,
		name: string
	): AvroSchema {
		const common = key.kind === 'primitive' && toCommonType(key, this.dialect);
		if (common && ['string', 'varchar', 'char'].includes(common.name)) {
			return {
				type: 'map',
				values: this.writeNullable(
					value,
					childPath(path, 'value'),
					`${name}_value`
				)
			};
		}
		this.warn(
			path,
			'Avro map keys must be strings, so the map becomes an array of records'
		);
		return {
			type: 'array',
			items: this.writeRecord(
				[
					{ name: 'key', type: key, nullable: false },
					{ name: 'value', type: value }
				],
				path,
				`${name}_entry`
			)
		};
	}

	private writeRecord(
		fields: Array<Field>,
		path: string,
		name: string
	): AvroSchema {
		const recordName = makeUnique(name, this.typeNames);
		// Valid names are reserved first, so that they are never the ones to change.
		const taken = new Set(
			fields.map(field => field.name ?? '').filter(n => VALID_NAME.test(n))
		);
		const seen = new Set<string>();
		const namespace = this.namespaceAttribute();
		const wasInsideRecord = this.isInsideRecord;
		this.isInsideRecord = true;

		const schema = {
			type: 'record',
			name: recordName,
			...namespace,
			fields: fields.map((field: Field, index: number) => {
				const original = field.name ?? `field${index + 1}`;
				const currentPath = fieldPath(path, field, index);
				const keep = VALID_NAME.test(original) && !seen.has(original);
				const fieldName =
					keep && field.name !== undefined
						? original
						: makeUnique(toValidName(original), taken);
				seen.add(original);
				if (fieldName !== field.name) {
					this.warn(currentPath, `renamed to ${fieldName}, ${NAME_RULE}`);
				}

				const type = this.writeNullable(
					field.type,
					currentPath,
					`${name}_${fieldName}`,
					field.nullable === false
				);
				return {
					name: fieldName,
					type,
					...(field.comment === undefined ? {} : { doc: field.comment }),
					...(Array.isArray(type) && type[0] === 'null'
						? { default: null }
						: {})
				};
			})
		};
		this.isInsideRecord = wasInsideRecord;
		return schema;
	}

	/** Named types inside a record inherit its namespace. */
	private namespaceAttribute(): { namespace?: string } {
		return this.namespace && !this.isInsideRecord
			? { namespace: this.namespace }
			: {};
	}

	private writeUnion(
		members: Array<Field>,
		path: string,
		name: string
	): AvroSchema {
		const schemas = members.flatMap((member: Field, index: number) =>
			this.write(
				member.type,
				memberPath(path, member, index),
				`${name}_member${index + 1}`
			)
		);
		const seen = new Set<unknown>();
		for (const schema of schemas) {
			const type =
				typeof schema === 'object' && !Array.isArray(schema)
					? schema.type
					: schema;
			if (seen.has(type) && type !== 'record' && type !== 'enum') {
				throw new Error(
					withPath(path, `an Avro union can't have two members of type ${type}`)
				);
			}
			seen.add(type);
		}
		return schemas;
	}

	private writePrimitive(
		type: PrimitiveType,
		path: string,
		name: string
	): AvroSchema {
		const common = toCommonType(type, this.dialect);
		const [first, second = 0] = common?.params ?? [];
		const decimal = (precision: number, scale: number): AvroSchema => ({
			type: 'bytes',
			logicalType: 'decimal',
			precision,
			scale
		});

		switch (common?.name) {
		case undefined:
			this.warn(path, `${type.name} is unknown, so it becomes a string`);
			return 'string';
		case 'int8':
		case 'int16':
		case 'int32':
		case 'uint8':
		case 'uint16':
			return 'int';
		case 'int64':
		case 'uint32':
			return 'long';
		case 'uint64':
			return decimal(20, 0);
		case 'int128':
		case 'uint128':
			return decimal(39, 0);
		case 'int256':
		case 'uint256':
			return decimal(78, 0);
		case 'float32':
			return 'float';
		case 'float64':
			return 'double';
		case 'decimal':
			return decimal(Number(first), Number(second));
		case 'boolean':
			return 'boolean';
		case 'binary':
			return 'bytes';
		case 'date':
			return { type: 'int', logicalType: 'date' };
		case 'uuid':
			return { type: 'string', logicalType: 'uuid' };
		case 'time':
		case 'timestamp':
		case 'timestamptz':
			return this.writeTime(common.name, common.precision ?? 6, path);
		case 'enum': {
			const symbols = enumValues(type, this.dialect);
			if (!symbols.length || !symbols.every(value => VALID_NAME.test(value))) {
				this.warn(path, `enum becomes a string, ${NAME_RULE}`);
				return 'string';
			}
			return {
				type: 'enum',
				name: makeUnique(name, this.typeNames),
				...this.namespaceAttribute(),
				symbols
			};
		}
		case 'varchar':
		case 'char':
			this.warn(path, `the length ${first} is lost`);
			return 'string';
		case 'json':
			this.warn(path, 'json becomes a string');
			return 'string';
		case 'string':
			return 'string';
		}
	}

	private writeTime(
		name: 'time' | 'timestamp' | 'timestamptz',
		precision: number,
		path: string
	): AvroSchema {
		if (precision > 6) {
			this.warn(
				path,
				`precision is reduced from ${precision} to 6 fractional digits`
			);
		}
		const prefix = {
			time: 'time',
			timestamp: 'local-timestamp',
			timestamptz: 'timestamp'
		}[name];
		return { type: 'long', logicalType: `${prefix}-micros` };
	}

	private warn(path: string, message: string): void {
		this.warnings.push(withPath(path, message));
	}
}

/**
 * Write an Avro schema. Fields are nullable unless they are NOT NULL.
 * @throws Error when a union has two members with the same Avro type
 */
export const toAvro = (
	type: TypeNode,
	{ dialect = 'hive', name = 'Schema', namespace }: AvroOptions = {}
): SchemaExport<AvroSchema> => {
	if (!VALID_NAME.test(name)) {
		throw new Error(`"${name}" is not a valid Avro name`);
	}
	const writer = new AvroWriter(dialect, namespace);
	const schema = writer.write(type, '', name);
	return { schema, warnings: writer.warnings };
};
