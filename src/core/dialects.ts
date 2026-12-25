import { TokenizerOptions } from './tokenizer';
import { Dialect } from './types';

export type Keyword =
	| 'array'
	| 'map'
	| 'struct'
	| 'union'
	| 'nested'
	| 'nullable'
	| 'lowCardinality';

export type DialectConfig = TokenizerOptions & {
	/** Names that start a nested type or a wrapper, in lowercase. */
	keywords: ReadonlyMap<string, Keyword>;
	open: '<' | '(';
	close: '>' | ')';
	/** What separates a field name from its type. */
	fieldSeparator: 'colon' | 'optionalColon' | 'space';
	/** Also accept `name:type`, which people write to make old parsers work. */
	acceptsColon: boolean;
	unnamedFields: boolean;
	namedUnionMembers: boolean;
	/** Arrays are written as a suffix, as in `INTEGER[]`. */
	arraySuffix: boolean;
	comments: boolean;
	notNull: boolean;
	letterCase: 'lower' | 'upper' | 'clickhouse';
	quote: '`' | '"';
};

const keywords = (entries: Record<string, Keyword>) =>
	new Map<string, Keyword>(Object.entries(entries));

const HIVE: DialectConfig = {
	keywords: keywords({
		array: 'array',
		map: 'map',
		struct: 'struct',
		uniontype: 'union'
	}),
	open: '<',
	close: '>',
	fieldSeparator: 'colon',
	acceptsColon: true,
	unnamedFields: false,
	namedUnionMembers: false,
	arraySuffix: false,
	comments: true,
	notNull: false,
	letterCase: 'lower',
	quote: '`',
	doubleQuotedNames: false,
	brackets: false
};

const TRINO: DialectConfig = {
	...HIVE,
	keywords: keywords({ array: 'array', map: 'map', row: 'struct' }),
	open: '(',
	close: ')',
	fieldSeparator: 'space',
	unnamedFields: true,
	comments: false,
	quote: '"',
	doubleQuotedNames: true
};

const DIALECTS: Record<Dialect, DialectConfig> = {
	hive: HIVE,
	spark: {
		...HIVE,
		keywords: keywords({ array: 'array', map: 'map', struct: 'struct' }),
		fieldSeparator: 'optionalColon',
		notNull: true
	},
	trino: TRINO,
	bigquery: {
		...HIVE,
		keywords: keywords({ array: 'array', struct: 'struct' }),
		fieldSeparator: 'space',
		acceptsColon: false,
		unnamedFields: true,
		comments: false,
		notNull: true,
		letterCase: 'upper'
	},
	duckdb: {
		...TRINO,
		acceptsColon: false,
		keywords: keywords({ map: 'map', struct: 'struct', union: 'union' }),
		unnamedFields: false,
		namedUnionMembers: true,
		arraySuffix: true,
		letterCase: 'upper',
		brackets: true
	},
	clickhouse: {
		...TRINO,
		acceptsColon: false,
		keywords: keywords({
			array: 'array',
			map: 'map',
			tuple: 'struct',
			variant: 'union',
			nested: 'nested',
			nullable: 'nullable',
			lowcardinality: 'lowCardinality'
		}),
		letterCase: 'clickhouse',
		quote: '`'
	}
};

export const getDialect = (dialect: Dialect): DialectConfig => {
	if (!Object.prototype.hasOwnProperty.call(DIALECTS, dialect)) {
		throw new RangeError(
			`Unknown dialect "${dialect}". Use one of: ${Object.keys(DIALECTS).join(', ')}`
		);
	}
	return DIALECTS[dialect];
};

const INTERVAL_UNITS = ['year', 'month', 'day', 'hour', 'minute', 'second'];

/** Type names made of several words, longest first. */
export const MULTI_WORD_TYPES: ReadonlyArray<ReadonlyArray<string>> = [
	'timestamp with local time zone',
	'timestamp with time zone',
	'time with time zone',
	...INTERVAL_UNITS.flatMap((from: string) =>
		INTERVAL_UNITS.map((to: string) => `interval ${from} to ${to}`)
	),
	...INTERVAL_UNITS.map((unit: string) => `interval ${unit}`),
	'double precision'
].map((name: string) => name.split(' '));
