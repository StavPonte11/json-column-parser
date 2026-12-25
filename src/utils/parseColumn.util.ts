import {
	JSONType,
	ParsedColumn,
	RawColumn
} from '../../common/types/type.common';
import { getDialect } from '../core/dialects';
import { parseType } from '../core/parseType';
import { toJson } from '../core/toJson';
import { Dialect } from '../core/types';

export type ParseColumnOptions = {
	/**
	 * Dialect of the types. By default, types such as `array(...)`, `map(...)`
	 * and `row(...)` are read as Trino, and all others as Hive.
	 */
	dialect?: Dialect;
};

const detectDialect = (type: string): Dialect =>
	/^\s*(array|map|row)\s*\(/i.test(type) ? 'trino' : 'hive';

/**
 * Parse the type of one column to plain JSON: structs become objects, and
 * arrays become one-element arrays.
 * @throws TypeParseError when the type is malformed
 * @throws Error when a struct has duplicate or missing field names
 */
export const parseColumnType = (
	type: string,
	{ dialect }: ParseColumnOptions = {}
): JSONType => toJson(parseType(type, { dialect: dialect ?? detectDialect(type) }));

/**
 * Parse the types of several columns. A column whose type can't be parsed
 * keeps its text and gets a `colError`.
 */
export const parseColumns = (
	columns: Array<RawColumn>,
	options: ParseColumnOptions = {}
): Array<ParsedColumn> => {
	if (options.dialect !== undefined) {
		getDialect(options.dialect); // Throws if there is no such dialect.
	}
	return columns.map(({ name, type, description }: RawColumn) => {
		const column = { colName: name, colDescription: description ?? '' };
		try {
			return { ...column, colType: parseColumnType(type, options) };
		} catch (error) {
			return { ...column, colType: type, colError: (error as Error).message };
		}
	});
};
