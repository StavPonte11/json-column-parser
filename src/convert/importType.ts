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

// The parser has the same limit, so every imported type can be parsed again.
const MAX_DEPTH = 256;
// One type can take a few steps to read, such as a reference or a union with null.
const MAX_STEPS = MAX_DEPTH * 4;

const tooDeep = () =>
	new Error(`The schema is too deep: over ${MAX_DEPTH} nested types`);

/** Wraps a recursive function so that hostile schemas can't exhaust memory. */
export const createGuard = (): (<T>(action: () => T) => T) => {
	let count = 0;
	let depth = 0;
	return <T>(action: () => T): T => {
		if (++count > MAX_NODES) {
			throw new Error(`The schema is too large: over ${MAX_NODES} nested types`);
		}
		if (++depth > MAX_STEPS) {
			throw tooDeep();
		}
		const result = action();
		depth--;
		return result;
	};
};

const checkSize = (type: TypeNode): void => {
	const guard = createGuard();
	const visit = (node: TypeNode, depth: number): void =>
		guard(() => {
			const children = childrenOf(node, '');
			if (children.length && depth >= MAX_DEPTH) {
				throw tooDeep();
			}
			children.forEach(child => visit(child.type, depth + 1));
		});
	visit(type, 0);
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
