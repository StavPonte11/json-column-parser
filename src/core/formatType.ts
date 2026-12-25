import { DialectConfig, getDialect, Keyword } from './dialects';
import { Dialect, Field, PrimitiveType, TypeNode } from './types';

export type FormatOptions = {
	/** Defaults to `hive`. */
	dialect?: Dialect;
	/** Put each struct field on its own line. */
	pretty?: boolean;
};

// Names that commonly need quotes. Quoting more than necessary is harmless.
const RESERVED = new Set(
	(
		'all and array as between by case cast comment create cross current_date ' +
		'date distinct double else end exists false for from full group having if in ' +
		'inner interval into is join left like limit map not null on or order outer ' +
		'range right row rows select set struct table then time timestamp to true ' +
		'union unique unnest user using values when where window with'
	).split(' ')
);

const CLICKHOUSE_NAMES = new Map(
	(
		'Array Map Tuple Variant Int8 Int16 Int32 Int64 Int128 Int256 UInt8 UInt16 ' +
		'UInt32 UInt64 UInt128 UInt256 Float32 Float64 BFloat16 Decimal Decimal32 ' +
		'Decimal64 Decimal128 Decimal256 String FixedString Bool Date Date32 Time ' +
		'Time64 DateTime DateTime64 UUID JSON Enum Enum8 Enum16 IPv4 IPv6 Dynamic ' +
		'Nothing Point Ring LineString MultiLineString Polygon MultiPolygon ' +
		'AggregateFunction SimpleAggregateFunction'
	)
		.split(' ')
		.map((name: string) => [name.toLowerCase(), name])
);

export const quoteName = (name: string, quote: '`' | '"'): string =>
	/^[A-Za-z_]\w*$/.test(name) && !RESERVED.has(name.toLowerCase())
		? name
		: quote + name.split(quote).join(quote + quote) + quote;

const quoteComment = (comment: string): string =>
	`'${comment
		.replace(/[\\']/g, '\\$&')
		.replace(/\n/g, '\\n')
		.replace(/\r/g, '\\r')
		.replace(/\t/g, '\\t')}'`;

class Formatter {
	constructor(
		private readonly dialectName: Dialect,
		private readonly dialect: DialectConfig,
		private readonly pretty: boolean
	) {}

	format(type: TypeNode, level = 0): string {
		let text = this.formatUnwrapped(type, level);
		if (type.nullable && this.dialect.keywords.has('nullable')) {
			text = `Nullable(${text})`;
		}
		if (type.lowCardinality && this.dialect.keywords.has('lowcardinality')) {
			text = `LowCardinality(${text})`;
		}
		return text;
	}

	private formatUnwrapped(type: TypeNode, level: number): string {
		const separator = this.dialect.fieldSeparator === 'space' ? ', ' : ',';

		switch (type.kind) {
		case 'primitive':
			return this.formatPrimitive(type);
		case 'array':
			return this.dialect.arraySuffix
				? `${this.format(type.element, level)}[${type.length ?? ''}]`
				: this.wrap('array', this.format(type.element, level));
		case 'map':
			return this.wrap(
				'map',
				[type.key, type.value]
					.map((child: TypeNode) => this.format(child, level))
					.join(separator)
			);
		case 'union':
			return this.wrap(
				'union',
				type.members
					.map((member: Field) =>
						this.dialect.namedUnionMembers
							? this.formatField(member, level)
							: this.format(member.type, level)
					)
					.join(separator)
			);
		case 'struct': {
			if (!this.pretty || !type.fields.length) {
				return this.wrap(
					'struct',
					type.fields
						.map((field: Field) => this.formatField(field, level))
						.join(separator)
				);
			}
			const indent = '  '.repeat(level);
			const fields = type.fields.map(
				(field: Field) => `${indent}  ${this.formatField(field, level + 1)}`
			);
			return this.wrap('struct', `\n${fields.join(',\n')}\n${indent}`);
		}
		}
	}

	private formatPrimitive({ name, params }: PrimitiveType): string {
		// The precision goes after the first word: timestamp(3) with time zone.
		const [first, ...rest] = this.applyCase(name).split(' ');
		return [
			params.length ? `${first}(${params.join(this.dialect.letterCase === 'clickhouse' ? ', ' : ',')})` : first,
			...rest
		].join(' ');
	}

	private formatField(field: Field, level: number): string {
		const { fieldSeparator, quote, notNull, comments } = this.dialect;
		const colon = this.pretty ? ': ' : ':';
		let text = this.format(field.type, level);

		if (field.name !== undefined) {
			text =
				quoteName(field.name, quote) +
				(fieldSeparator === 'space' ? ' ' : colon) +
				text;
		} else if (!this.dialect.unnamedFields) {
			this.unsupported('fields without a name');
		}
		if (notNull && field.nullable === false) {
			text += this.applyCase(' not null');
		}
		if (comments && field.comment !== undefined) {
			text += ` comment ${quoteComment(field.comment)}`;
		}
		return text;
	}

	private wrap(keyword: Keyword, content: string): string {
		for (const [name, value] of this.dialect.keywords) {
			if (value === keyword) {
				const { open, close } = this.dialect;
				return `${this.applyCase(name)}${open}${content}${close}`;
			}
		}
		return this.unsupported(`a ${keyword} type`);
	}

	private applyCase(name: string): string {
		switch (this.dialect.letterCase) {
		case 'lower':
			return name;
		case 'upper':
			return name.toUpperCase();
		case 'clickhouse':
			return CLICKHOUSE_NAMES.get(name) ?? name;
		}
	}

	private unsupported(feature: string): never {
		throw new Error(
			`Cannot write ${feature} in ${this.dialectName}. Use convertType to convert between dialects`
		);
	}
}

/**
 * Write a type tree as a type string. Type names are kept, so use
 * `convertType` to translate them to another dialect.
 *
 * Comments, NOT NULL and fixed array lengths are left out where the dialect
 * has no syntax for them.
 * @throws Error when the dialect has no syntax for part of the type
 */
export const formatType = (
	type: TypeNode,
	{ dialect = 'hive', pretty = false }: FormatOptions = {}
): string => new Formatter(dialect, getDialect(dialect), pretty).format(type);
