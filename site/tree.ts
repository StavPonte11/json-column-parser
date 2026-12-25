import { formatType } from '../src/core/formatType';
import { Dialect, Field, TypeNode } from '../src/core/types';
import { childPath, fieldPath, memberPath } from '../src/schema/path';

export type TreeItem = {
	path: string;
	name: string;
	/** For example `list of struct`. */
	type: string;
	comment?: string;
	required: boolean;
	children: Array<TreeItem>;
};

type Described = Pick<TreeItem, 'type' | 'children'>;

/** Build the visible tree. Lists and maps don't get a level of their own. */
export const buildTree = (root: TypeNode, dialect: Dialect): TreeItem => {
	const describe = (type: TypeNode, path: string): Described => {
		switch (type.kind) {
		case 'primitive':
			return { type: formatType(type, { dialect }), children: [] };
		case 'array': {
			const element = describe(type.element, childPath(path, 'element'));
			return { type: `list of ${element.type}`, children: element.children };
		}
		case 'map': {
			const key = describe(type.key, childPath(path, 'key'));
			const value = describe(type.value, childPath(path, 'value'));
			return {
				type: `map of ${key.type} to ${value.type}`,
				children: [...key.children, ...value.children]
			};
		}
		case 'struct':
			return {
				type: 'struct',
				children: type.fields.map((field: Field, index: number) =>
					toItem(field, fieldPath(path, field, index), index)
				)
			};
		case 'union':
			return {
				type: 'one of',
				children: type.members.map((member: Field, index: number) =>
					toItem(member, memberPath(path, member, index), index)
				)
			};
		}
	};

	const toItem = (field: Field, path: string, index: number): TreeItem => ({
		path: path + valueSuffix(field.type),
		name: field.name ?? `#${index + 1}`,
		comment: field.comment,
		required: field.nullable === false,
		...describe(field.type, path)
	});

	return {
		path: valueSuffix(root),
		name: 'column',
		required: false,
		...describe(root, '')
	};
};

/** The path of the values inside a list, which is what people query. */
const valueSuffix = (type: TypeNode): string =>
	type.kind === 'array' ? `[]${valueSuffix(type.element)}` : '';

/** Keep items that match, everything inside them, and their parents. */
export const filterTree = (item: TreeItem, query: string): TreeItem | undefined => {
	const text = query.trim().toLowerCase();
	if (
		!text ||
		item.name.toLowerCase().includes(text) ||
		item.type.toLowerCase().includes(text) ||
		item.comment?.toLowerCase().includes(text)
	) {
		return item;
	}
	const children = item.children
		.map((child: TreeItem) => filterTree(child, text))
		.filter((child): child is TreeItem => child !== undefined);
	return children.length ? { ...item, children } : undefined;
};

export const countItems = (item: TreeItem): number =>
	item.children.reduce((sum, child) => sum + countItems(child), 1);
