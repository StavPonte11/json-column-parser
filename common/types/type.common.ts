export type ParsedColumn = {
	colName: string,
	colType: JSONType,
	colDescription: string,
	/** Why the type couldn't be parsed. Then `colType` is the original text. */
	colError?: string
};

export type JSONType = string | number | boolean | JSONObject | JSONArray;

export type JSONObject = {
	[x: string]: JSONType
};

export type JSONArray = Array<JSONType>;

export type RawColumn = {
	name: string,
	type: string,
	description?: string
};
