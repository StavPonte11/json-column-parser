import { convertTree } from '../src/convert/convertType';
import { importAny, InputFormat } from '../src/convert/importAny';
import { toAvro } from '../src/convert/toAvro';
import { toJsonSchema } from '../src/convert/toJsonSchema';
import { toTypeScript } from '../src/convert/toTypeScript';
import { toZod } from '../src/convert/toZod';
import { formatType } from '../src/core/formatType';
import { Target } from './state';

export type Loaded = ReturnType<typeof importAny>;
export type Converted = { text: string; warnings: Array<string> };

/** Write a type in any of the output formats. */
export const convertTo = (
	{ type, dialect, warnings }: Loaded,
	to: Target
): Converted => {
	const options = { dialect };
	const json = (result: {
		schema: unknown;
		warnings: Array<string>;
	}): Converted => ({
		text: JSON.stringify(result.schema, null, 2),
		warnings: [...warnings, ...result.warnings]
	});
	switch (to) {
	case 'typescript':
		return { text: toTypeScript(type, options), warnings };
	case 'zod':
		return { text: toZod(type, options), warnings };
	case 'avro':
		return json(toAvro(type, options));
	case 'json-schema':
		return json(toJsonSchema(type, options));
	default: {
		const converted =
			to === dialect
				? { type, warnings: [] }
				: convertTree(type, dialect, to);
		return {
			text: formatType(converted.type, { dialect: to, pretty: true }),
			warnings: [...warnings, ...converted.warnings]
		};
	}
	}
};

const tryLoad = (text: string, format: InputFormat): Loaded | undefined => {
	try {
		return importAny(text, format);
	} catch {
		return undefined;
	}
};

/**
 * Whether the text is a nested type in this format. Single names don't count,
 * because every dialect accepts names it doesn't know, such as `row(integer)`.
 */
const isNested = (text: string, format: InputFormat): boolean => {
	const kind = tryLoad(text, format)?.type.kind;
	return kind !== undefined && kind !== 'primitive';
};

/** Rewrite the text for another format, unless that format can read it. */
export const switchFormat = (
	text: string,
	from: InputFormat,
	to: InputFormat
): Converted => {
	const loaded = tryLoad(text, from);
	if (from === to || !loaded || isNested(text, to)) {
		return { text, warnings: [] };
	}
	try {
		return convertTo(loaded, to);
	} catch {
		// For example, a union in a dialect without unions
		return { text, warnings: [] };
	}
};

const DETECTABLE: ReadonlyArray<InputFormat> = [
	'hive',
	'trino',
	'duckdb',
	'clickhouse',
	'bigquery',
	'spark',
	'avro',
	'json-schema'
];

/** Find another format that can read the text. */
export const detectFormat = (
	text: string,
	current: InputFormat
): InputFormat | undefined => {
	const matches = DETECTABLE.filter(
		(format: InputFormat) => format !== current && isNested(text, format)
	);
	// Hive also accepts a space between a name and its type, as BigQuery does.
	return matches.includes('bigquery') && !text.includes(':')
		? 'bigquery'
		: matches[0];
};
