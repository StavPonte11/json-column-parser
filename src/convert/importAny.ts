import { parseType } from '../core/parseType';
import { Dialect } from '../core/types';
import { fromAvro } from './fromAvro';
import { fromJsonSchema } from './fromJsonSchema';
import { IMPORT_DIALECT, ImportResult } from './importType';

export const DIALECT_NAMES: ReadonlyArray<Dialect> = [
	'hive',
	'spark',
	'trino',
	'bigquery',
	'duckdb',
	'clickhouse'
];

export type InputFormat = Dialect | 'avro' | 'json-schema';

export const isDialect = (name: string): name is Dialect =>
	(DIALECT_NAMES as ReadonlyArray<string>).includes(name);

/** Read a type string, or an Avro or JSON Schema document. */
export const importAny = (
	text: string,
	format: InputFormat
): ImportResult & { dialect: Dialect } => {
	if (isDialect(format)) {
		return {
			type: parseType(text, { dialect: format }),
			warnings: [],
			dialect: format
		};
	}
	const options = { dialect: IMPORT_DIALECT } as const;
	const schema = JSON.parse(text);
	const result =
		format === 'avro'
			? fromAvro(schema, options)
			: fromJsonSchema(schema, options);
	return { ...result, dialect: IMPORT_DIALECT };
};
