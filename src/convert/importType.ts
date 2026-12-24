import { Dialect, PrimitiveType, TypeNode } from '../core/types';
import { childrenOf } from '../schema/flatten';
import { convertTree } from './convertType';

export type ImportOptions = {
	/** Dialect of the resulting type. Defaults to `hive`. */
	dialect?: Dialect;
};

export type ImportResult = {
	type: TypeNode;
	/** What the type can't express, one sentence for each case. */
	warnings: Array<string>;
};

// Importers build a DuckDB type first, because DuckDB has a type for every case.
export const IMPORT_DIALECT = 'duckdb' as const;

export const primitive = (
	name: string,
	...params: Array<string | number>
): PrimitiveType => ({ kind: 'primitive', name, params });

export const enumType = (values: Array<string>): PrimitiveType =>
	primitive(
		'enum',
		...values.map((value: string) => `'${value.replace(/'/g, '\'\'')}'`)
	);

// References can make a small schema expand exponentially.
const MAX_NODES = 100000;

/** Returns a function that throws when it has been called too many times. */
export const createNodeCounter = (): (() => void) => {
	let count = 0;
	return () => {
		if (++count > MAX_NODES) {
			throw new Error(`The schema is too large: over ${MAX_NODES} nested types`);
		}
	};
};

const checkSize = (type: TypeNode): void => {
	const count = createNodeCounter();
	const visit = (node: TypeNode): void => {
		count();
		childrenOf(node, '').forEach(child => visit(child.type));
	};
	visit(type);
};

export const finishImport = (
	type: TypeNode,
	warnings: Array<string>,
	{ dialect = 'hive' }: ImportOptions
): ImportResult => {
	checkSize(type);
	const converted = convertTree(type, IMPORT_DIALECT, dialect);
	return {
		type: converted.type,
		warnings: [...warnings, ...converted.warnings]
	};
};

export const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
