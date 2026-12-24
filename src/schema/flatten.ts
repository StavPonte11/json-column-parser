import { formatType } from '../core/formatType';
import { Dialect, Field, TypeNode } from '../core/types';
import { fieldPath, memberPath } from './path';

export type FlattenOptions = {
	/** Dialect of the `type` strings. Defaults to `hive`. */
	dialect?: Dialect;
	/** Also list structs, arrays, maps and unions, before their contents. */
	includeParents?: boolean;
};

export type FlatField = {
	/** For example `[].student.name`. Empty for the type itself. */
	path: string;
	type: string;
	node: TypeNode;
	comment?: string;
	/** `false` when declared `NOT NULL`, otherwise absent. */
	nullable?: boolean;
};

type Child = { path: string; type: TypeNode; field?: Field };

export const childrenOf = (type: TypeNode, path: string): Array<Child> => {
	switch (type.kind) {
	case 'primitive':
		return [];
	case 'array':
		return [{ path: `${path}[]`, type: type.element }];
	case 'map':
		return [
			{ path: `${path}{key}`, type: type.key },
			{ path: `${path}{value}`, type: type.value }
		];
	case 'struct':
		return type.fields.map((field: Field, index: number) => ({
			path: fieldPath(path, field, index),
			type: field.type,
			field
		}));
	case 'union':
		return type.members.map((member: Field, index: number) => ({
			path: memberPath(path, member, index),
			type: member.type,
			field: member
		}));
	}
};

/** List the nested fields of a type, in order, each with its path. */
export const flatten = (
	type: TypeNode,
	{ dialect = 'hive', includeParents = false }: FlattenOptions = {}
): Array<FlatField> => {
	const result: Array<FlatField> = [];

	const visit = ({ path, type: node, field }: Child): void => {
		const children = childrenOf(node, path);
		if (includeParents || !children.length) {
			result.push({
				path,
				type: formatType(node, { dialect }),
				node,
				...(field?.comment === undefined ? {} : { comment: field.comment }),
				...(field?.nullable === undefined ? {} : { nullable: field.nullable })
			});
		}
		children.forEach(visit);
	};

	visit({ path: '', type });
	return result;
};
