import { formatType } from '../core/formatType';
import { parseType } from '../core/parseType';
import { Dialect, Field, PrimitiveType, TypeNode } from '../core/types';
import {
	CommonName,
	DEFAULT_DECIMAL,
	TIMESTAMP_PRECISION,
	TYPE_NAMES
} from './typeNames';

export type ConvertOptions = {
	from: Dialect;
	to: Dialect;
	/** Put each struct field on its own line. */
	pretty?: boolean;
};

export type ConvertResult = {
	text: string;
	type: TypeNode;
	/** What the target dialect can't express, one sentence for each case. */
	warnings: Array<string>;
};

type CommonType = {
	name: CommonName;
	params: Array<string | number>;
	/** Digits after the decimal point of a second, for timestamps. */
	precision?: number;
};

const UNSIGNED_FALLBACK = {
	uint8: 'int16',
	uint16: 'int32',
	uint32: 'int64'
} as const;

const WIDER_INTEGER = {
	int8: 'int16',
	int16: 'int32',
	int32: 'int64'
} as const;

class Converter {
	readonly warnings: Array<string> = [];

	constructor(
		private readonly from: Dialect,
		private readonly to: Dialect
	) {}

	convert(type: TypeNode, path = '', nullable = true): TypeNode {
		switch (type.kind) {
		case 'primitive': {
			const converted = this.convertPrimitive(type, path);
			return this.to === 'clickhouse' && nullable
				? { ...converted, nullable: true }
				: converted;
		}
		case 'array':
			return this.convertArray(type.element, type.length, path);
		case 'map':
			return this.convertMap(type.key, type.value, path);
		case 'struct':
			return !type.fields.length && !['hive', 'spark'].includes(this.to)
				? this.convertEmptyStruct(path, nullable)
				: {
					kind: 'struct',
					fields: this.convertFields(type.fields, path, 'field')
				};
		case 'union':
			return this.convertUnion(type.members, path);
		}
	}

	private convertEmptyStruct(path: string, nullable: boolean): TypeNode {
		this.warn(path, `${this.to} has no empty structs, so any JSON is allowed`);
		return {
			...this.primitive(this.nameOf('json') as string),
			...(this.to === 'clickhouse' && nullable ? { nullable: true } : {})
		};
	}

	private convertArray(
		element: TypeNode,
		length: number | undefined,
		path: string
	): TypeNode {
		if (length !== undefined) {
			this.warn(path, `the fixed length ${length} is lost`);
		}
		const converted = this.convert(element, `${path}[]`);
		if (this.to === 'bigquery' && converted.kind === 'array') {
			this.warn(
				`${path}[]`,
				'arrays of arrays are not allowed, so the inner array is wrapped in a struct'
			);
			return {
				kind: 'array',
				element: { kind: 'struct', fields: [{ name: 'item', type: converted }] }
			};
		}
		return { kind: 'array', element: converted };
	}

	private convertMap(key: TypeNode, value: TypeNode, path: string): TypeNode {
		const newKey = this.convert(key, `${path}{key}`, false);
		const newValue = this.convert(value, `${path}{value}`);
		if (this.to !== 'bigquery') {
			return { kind: 'map', key: newKey, value: newValue };
		}
		this.warn(path, 'map becomes an array of key and value structs');
		return {
			kind: 'array',
			element: {
				kind: 'struct',
				fields: [
					{ name: 'key', type: newKey },
					{ name: 'value', type: newValue }
				]
			}
		};
	}

	private convertUnion(members: Array<Field>, path: string): TypeNode {
		if (!['hive', 'duckdb', 'clickhouse'].includes(this.to)) {
			throw new Error(at(path, `${this.to} has no union type`));
		}
		if (this.to === 'duckdb') {
			return {
				kind: 'union',
				members: this.convertFields(members, path, 'member')
			};
		}
		if (members.some(({ name }) => name !== undefined)) {
			this.warn(path, 'the names of union members are lost');
		}
		return {
			kind: 'union',
			members: members.map((member: Field, index: number) => ({
				// ClickHouse variants are nullable as a whole, never by member.
				type: this.convert(member.type, `${path}|${index + 1}`, false)
			}))
		};
	}

	private convertFields(
		fields: Array<Field>,
		path: string,
		prefix: string
	): Array<Field> {
		const keepsUnnamed = ['trino', 'bigquery', 'clickhouse'].includes(this.to);
		const taken = new Set(fields.map(({ name }) => name));

		return fields.map((field: Field, index: number) => {
			let { name } = field;
			const label = name ?? `${prefix}${index + 1}`;
			const fieldPath = path ? `${path}.${label}` : label;
			if (name === undefined && !keepsUnnamed) {
				name = label;
				while (taken.has(name)) {
					name += '_';
				}
				taken.add(name);
				this.warn(fieldPath, 'unnamed, so it was given this name');
			}

			// ClickHouse marks the nullable fields instead of the required ones.
			const required =
				field.nullable === false ||
				(this.from === 'clickhouse' && !field.type.nullable);
			const converted: Field = {
				...(name === undefined ? {} : { name }),
				type: this.convert(field.type, fieldPath, !required)
			};
			if (required && ['spark', 'bigquery'].includes(this.to)) {
				converted.nullable = false;
			} else if (
				required &&
				this.to !== 'clickhouse' &&
				// ClickHouse arrays, maps and tuples can't be nullable anyway.
				(field.nullable === false || field.type.kind === 'primitive')
			) {
				this.warn(fieldPath, 'NOT NULL is lost');
			}
			if (field.comment !== undefined) {
				if (['hive', 'spark'].includes(this.to)) {
					converted.comment = field.comment;
				} else {
					this.warn(fieldPath, 'the comment is lost');
				}
			}
			return converted;
		});
	}

	private convertPrimitive(type: PrimitiveType, path: string): PrimitiveType {
		const common = this.read(type, path);
		if (!common) {
			this.warn(
				path,
				`${type.name} has no known equivalent in ${this.to}, so it was kept`
			);
			return { kind: 'primitive', name: type.name, params: type.params };
		}
		return this.write(common, path);
	}

	/** Translate a name of the source dialect to a common type. */
	private read(
		{ name, params }: PrimitiveType,
		path: string
	): CommonType | undefined {
		const common = TYPE_NAMES[this.from].get(name);
		const [first] = params;

		switch (common) {
		case undefined:
			return undefined;
		case 'decimal':
			return { name: common, params: this.readDecimal(name, params) };
		case 'varchar':
			return typeof first === 'number'
				? { name: common, params: [first] }
				: { name: 'string', params: [] };
		case 'time':
		case 'timestamp':
		case 'timestamptz': {
			if (this.from === 'clickhouse' && params.length > (name === 'datetime64' ? 1 : 0)) {
				this.warn(path, `the time zone ${params[params.length - 1]} is lost`);
			}
			const suffix = { timestamp_s: 0, timestamp_ms: 3, timestamp_ns: 9 }[name];
			const precision =
				typeof first === 'number'
					? first
					: suffix ?? TIMESTAMP_PRECISION[this.from][0];
			return { name: common, params: [], precision };
		}
		default:
			return { name: common, params };
		}
	}

	private readDecimal(
		name: string,
		params: Array<string | number>
	): Array<string | number> {
		const maxPrecision = {
			decimal32: 9,
			decimal64: 18,
			decimal128: 38,
			decimal256: 76
		}[name];
		if (maxPrecision) {
			return [maxPrecision, params[0] ?? 0];
		}
		if (params.length) {
			return [params[0], params[1] ?? 0];
		}
		return name === 'bignumeric' || name === 'bigdecimal'
			? [76, 38]
			: DEFAULT_DECIMAL[this.from];
	}

	/** Find the closest type of the target dialect. */
	private write(common: CommonType, path: string): PrimitiveType {
		const { name, params, precision } = common;
		const lossy = (
			fallback: CommonName,
			reason: string,
			fallbackParams: Array<string | number> = []
		) => {
			this.warn(path, reason);
			return this.write(
				{ name: fallback, params: fallbackParams, precision },
				path
			);
		};

		if (name === 'decimal') {
			return this.writeDecimal(params, path);
		}

		// Enum values are written differently in each dialect.
		const target = name === 'enum' ? undefined : this.nameOf(name);
		if (!target) {
			switch (name) {
			case 'int8':
			case 'int16':
			case 'int32':
				return this.write({ name: WIDER_INTEGER[name], params: [] }, path);
			case 'uint8':
			case 'uint16':
			case 'uint32':
				return lossy(
					UNSIGNED_FALLBACK[name],
					`${name} becomes a signed type, so negative values are allowed`
				);
			case 'uint64':
				return lossy('decimal', 'uint64 becomes a decimal', [20, 0]);
			case 'int128':
			case 'uint128':
			case 'int256':
			case 'uint256':
				return lossy(
					'decimal',
					`${name} becomes a decimal, which may be too small for the largest values`,
					[38, 0]
				);
			case 'float32':
				return this.write({ name: 'float64', params: [] }, path);
			case 'string':
				return this.primitive(this.nameOf('varchar') as string);
			case 'varchar':
				return lossy('string', `the maximum length ${params[0]} is lost`);
			case 'char':
				return typeof params[0] === 'number' && this.nameOf('varchar')
					? this.write({ name: 'varchar', params }, path)
					: lossy('string', 'the fixed length is lost');
			case 'timestamp':
				return lossy(
					'timestamptz',
					'a timestamp without a time zone becomes a point in time'
				);
			case 'binary':
				return this.write({ name: 'string', params: [] }, path);
			default:
				return lossy('string', `${name} becomes a string`);
			}
		}

		if (precision !== undefined) {
			return this.writeTime(target, precision, path);
		}
		if (name === 'char' && this.to === 'clickhouse') {
			return lossy('string', 'the fixed length is lost');
		}
		return this.primitive(target, params);
	}

	private writeTime(
		target: string,
		precision: number,
		path: string
	): PrimitiveType {
		const max = TIMESTAMP_PRECISION[this.to][1];
		if (precision > max) {
			this.warn(
				path,
				`precision is reduced from ${precision} to ${max} fractional digits`
			);
		}
		return this.primitive(
			target,
			['trino', 'clickhouse'].includes(this.to) ? [Math.min(precision, max)] : []
		);
	}

	private writeDecimal(
		params: Array<string | number>,
		path: string
	): PrimitiveType {
		let [precision, scale] = params.map(Number);
		const max = ['bigquery', 'clickhouse'].includes(this.to) ? 76 : 38;
		if (precision > max) {
			this.warn(
				path,
				`decimal(${precision},${scale}) is reduced to at most ${max} digits`
			);
			// Give up decimal places first: rounding is better than overflowing.
			scale = Math.max(0, scale - (precision - max));
			precision = max;
		}
		const isBig =
			this.to === 'bigquery' && (scale > 9 || precision - scale > 29);
		return this.primitive(
			isBig ? 'bignumeric' : (this.nameOf('decimal') as string),
			[precision, scale]
		);
	}

	private nameOf(common: CommonName): string | undefined {
		for (const [name, value] of TYPE_NAMES[this.to]) {
			if (value === common) {
				return name;
			}
		}
		return undefined;
	}

	private primitive(
		name: string,
		params: Array<string | number> = []
	): PrimitiveType {
		return { kind: 'primitive', name, params };
	}

	private warn(path: string, message: string): void {
		this.warnings.push(at(path, message));
	}
}

const at = (path: string, message: string): string =>
	path ? `${path}: ${message}` : message;

/**
 * Translate a type string from one SQL dialect to another.
 * @throws TypeParseError when the input is malformed
 * @throws Error when the target has no way to express a union
 */
export const convertType = (
	input: string,
	{ from, to, pretty }: ConvertOptions
): ConvertResult => {
	const source = parseType(input, { dialect: from });
	const converter = new Converter(from, to);
	const type = from === to ? source : converter.convert(source);

	return {
		text: formatType(type, { dialect: to, pretty }),
		type,
		warnings: converter.warnings
	};
};
