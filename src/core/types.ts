import { TypeParseError } from './errors';

/** A data type, as a tree. It is plain data, so it can be serialized. */
export type TypeNode =
	| PrimitiveType
	| ArrayType
	| MapType
	| StructType
	| UnionType;

export type PrimitiveType = {
	kind: 'primitive';
	/** Lowercase name without parameters, such as `decimal`. */
	name: string;
	/** For example `[10, 2]` for `decimal(10,2)`. */
	params: Array<string | number>;
};

export type ArrayType = { kind: 'array'; element: TypeNode };

export type MapType = { kind: 'map'; key: TypeNode; value: TypeNode };

export type StructType = { kind: 'struct'; fields: Array<Field> };

export type UnionType = { kind: 'union'; members: Array<TypeNode> };

export type Field = {
	name?: string;
	type: TypeNode;
	comment?: string;
	/** `false` when declared `NOT NULL`, otherwise absent. */
	nullable?: boolean;
};

export type Dialect = 'hive' | 'spark';

export type ParseOptions = {
	/** Defaults to `hive`. */
	dialect?: Dialect;
};

export type ParseResult =
	| { ok: true; type: TypeNode }
	| { ok: false; error: TypeParseError };
