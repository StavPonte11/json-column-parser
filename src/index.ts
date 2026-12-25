import * as parser from './utils/parseColumn.util';
import { DataSources as SupportedDataSources } from '../common/enum.common';
import * as types from '../common/types/type.common';

export { parser, types, SupportedDataSources };

export type {
	JSONArray,
	JSONObject,
	JSONType,
	ParsedColumn,
	RawColumn
} from '../common/types/type.common';
export type { ParseColumnOptions } from './utils/parseColumn.util';
export { parseType, safeParseType } from './core/parseType';
export { formatType } from './core/formatType';
export { convertType } from './convert/convertType';
export { toTypeScript } from './convert/toTypeScript';
export { toZod } from './convert/toZod';
export { toJsonSchema } from './convert/toJsonSchema';
export { fromJsonSchema } from './convert/fromJsonSchema';
export { toAvro } from './convert/toAvro';
export { fromAvro } from './convert/fromAvro';
export { toPrompt } from './convert/toPrompt';
export { inferType } from './data/inferType';
export { mock } from './data/mock';
export { parseValue } from './data/parseValue';
export { unnestSql } from './query/unnestSql';
export { flatten } from './schema/flatten';
export { findType } from './schema/path';
export { diff } from './schema/diff';
export { toJson } from './core/toJson';
export { TypeParseError } from './core/errors';
export type {
	ArrayType,
	Dialect,
	Field,
	MapType,
	ParseOptions,
	ParseResult,
	PrimitiveType,
	StructType,
	TypeNode,
	UnionType
} from './core/types';
export type { FormatOptions } from './core/formatType';
export type { ConvertOptions, ConvertResult } from './convert/convertType';
export type { FlatField, FlattenOptions } from './schema/flatten';
export type { DiffOptions, SchemaChange } from './schema/diff';
export type { CodeOptions } from './convert/generateCode';
export type { ImportOptions, ImportResult } from './convert/importType';
export type { JsonSchema, SchemaExport } from './convert/toJsonSchema';
export type { AvroOptions, AvroSchema } from './convert/toAvro';
export type { PromptOptions } from './convert/toPrompt';
export type { MockContext, MockOptions } from './data/mock';
export type { UnnestOptions } from './query/unnestSql';
export type { ParsedValue, ParseValueOptions } from './data/parseValue';
