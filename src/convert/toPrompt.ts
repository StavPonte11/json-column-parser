import { formatType, quoteName } from '../core/formatType';
import { Dialect, Field, TypeNode } from '../core/types';
import { childPath, fieldPath, memberPath } from '../schema/path';

export type PromptOptions = {
	/** Dialect of the type names. Defaults to `hive`. */
	dialect?: Dialect;
	/**
	 * Paths of the fields to show, as in `flatten`. `*` matches any characters.
	 * Everything inside a matching field is shown too.
	 */
	include?: Array<string>;
	/** Show at most this many fields, outer ones first. */
	maxFields?: number;
};

type Item = {
	path: string;
	label: string;
	children: Array<Item>;
};

const toPattern = (glob: string): RegExp =>
	new RegExp(
		`^${glob
			.split('*')
			.map((part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
			.join('.*')}$`
	);

const describeCount = (count: number, more = ''): string =>
	`${count} ${more}field${count === 1 ? '' : 's'}`;

/**
 * Write a type as a short outline for a language model. Fields that are left
 * out because of the options are always counted in the text.
 * @throws Error when an `include` path matches nothing
 */
export const toPrompt = (
	root: TypeNode,
	{ dialect = 'hive', include, maxFields = Infinity }: PromptOptions = {}
): string => {
	/** Describe a type in words, and collect the fields inside it. */
	const describe = (
		type: TypeNode,
		path: string
	): { text: string; children: Array<Item> } => {
		switch (type.kind) {
		case 'primitive':
			return { text: formatType(type, { dialect }), children: [] };
		case 'array': {
			const element = describe(type.element, childPath(path, 'element'));
			return { ...element, text: `array of ${element.text}` };
		}
		case 'map': {
			const key = describe(type.key, childPath(path, 'key'));
			const value = describe(type.value, childPath(path, 'value'));
			return {
				text: `map from ${key.text} to ${value.text}`,
				children: [...key.children, ...value.children]
			};
		}
		case 'struct':
			return {
				text: 'struct',
				children: type.fields.map((field: Field, index: number) =>
					toItem(field, fieldPath(path, field, index), index)
				)
			};
		case 'union':
			return {
				text: 'one of',
				children: type.members.map((member: Field, index: number) =>
					toItem(member, memberPath(path, member, index), index)
				)
			};
		}
	};

	const toItem = (field: Field, path: string, index: number): Item => {
		const { text, children } = describe(field.type, path);
		const name =
			field.name === undefined ? `#${index + 1}` : quoteName(field.name, '`');
		const comment = field.comment?.replace(/\s+/g, ' ').trim();
		return {
			path,
			label:
				`${name} ${text}` +
				(field.nullable === false ? ' not null' : '') +
				(comment ? ` -- ${comment}` : ''),
			children
		};
	};

	const { text, children } = describe(root, '');
	const shown = selectItems(children, include, maxFields);

	const writeItems = (items: Array<Item>, indent: string): Array<string> => {
		const visible = items.filter((item: Item) => shown.has(item));
		const hidden = items.length - visible.length;
		return [
			...visible.flatMap((item: Item) => {
				const nested = item.children.some((child: Item) => shown.has(child));
				const missing = nested ? 0 : item.children.length;
				const note = missing ? ` (${describeCount(missing)} not shown)` : '';
				return [
					indent + item.label + note,
					...(nested ? writeItems(item.children, `${indent}  `) : [])
				];
			}),
			...(hidden ? [`${indent}... ${describeCount(hidden, 'more ')}`] : [])
		];
	};

	const lines = writeItems(children, '');
	return (text === 'struct' && lines.length ? lines : [text, ...lines]).join(
		'\n'
	);
};

const selectItems = (
	roots: Array<Item>,
	include: Array<string> | undefined,
	maxFields: number
): Set<Item> => {
	const allowed = new Set<Item>();

	if (include) {
		const patterns = include.map((glob: string) => ({
			glob,
			regex: toPattern(glob),
			used: false
		}));
		const visit = (item: Item, parentMatches: boolean): boolean => {
			let matches = parentMatches;
			for (const pattern of patterns) {
				if (pattern.regex.test(item.path)) {
					pattern.used = true;
					matches = true;
				}
			}
			// Parents of a matching field are needed to understand where it is.
			const childMatches = item.children
				.map((child: Item) => visit(child, matches))
				.some(Boolean);
			if (matches || childMatches) {
				allowed.add(item);
			}
			return matches || childMatches;
		};
		roots.forEach((item: Item) => visit(item, false));

		const unused = patterns.find(({ used }) => !used);
		if (unused) {
			throw new Error(`No field matches "${unused.glob}"`);
		}
	}

	const shown = new Set<Item>();
	let level = roots;
	while (level.length && shown.size < maxFields) {
		for (const item of level) {
			if (shown.size < maxFields && (!include || allowed.has(item))) {
				shown.add(item);
			}
		}
		level = level
			.filter((item: Item) => shown.has(item))
			.flatMap(({ children }: Item) => children);
	}
	return shown;
};
