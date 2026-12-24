import { Field, TypeNode } from '../core/types';

/**
 * Path syntax:
 *   a.b      field b of struct a
 *   a[]      elements of array a
 *   a{key}   keys of map a, and a{value} for its values
 *   a|n      member n of union a
 *   #2       second field or member, when it has no name
 *   `a.b`    a name with special characters, with ` written as ``
 */
export type PathStep =
	| { kind: 'element' | 'key' | 'value' }
	| { kind: 'field' | 'member'; name?: string; index?: number };

const SIMPLE_NAME = /^[^\s.[\]{}|`#]+$/;

const labelOf = (
	{ name }: Pick<Field, 'name'>,
	index: number
): string =>
	name === undefined
		? `#${index + 1}`
		: SIMPLE_NAME.test(name)
			? name
			: `\`${name.replace(/`/g, '``')}\``;

export const childPath = (
	parent: string,
	kind: 'element' | 'key' | 'value'
): string => parent + (kind === 'element' ? '[]' : `{${kind}}`);

/** Start a message with the path it is about. */
export const withPath = (path: string, message: string): string =>
	path ? `${path}: ${message}` : message;

export const fieldPath = (
	parent: string,
	field: Pick<Field, 'name'>,
	index: number
): string => (parent ? `${parent}.` : '') + labelOf(field, index);

export const memberPath = (
	parent: string,
	member: Pick<Field, 'name'>,
	index: number
): string => `${parent}|${labelOf(member, index)}`;

const STEP_REGEX =
	/(\[\])|\{(key|value)\}|([.|]?)(?:#(\d+)|`((?:[^`]|``)*)`|([^\s.[\]{}|`#]+))/y;

export const parsePath = (path: string): Array<PathStep> => {
	const steps: Array<PathStep> = [];
	STEP_REGEX.lastIndex = 0;

	while (STEP_REGEX.lastIndex < path.length) {
		const start = STEP_REGEX.lastIndex;
		const match = STEP_REGEX.exec(path);
		const [, element, entry, separator, index, quoted, simple] = match ?? [];
		const validSeparator =
			element || entry || (start === 0 ? separator !== '.' : separator);

		if (!match || !validSeparator) {
			throw new Error(`Invalid path "${path}" at position ${start}`);
		}
		if (element) {
			steps.push({ kind: 'element' });
		} else if (entry) {
			steps.push({ kind: entry as 'key' | 'value' });
		} else {
			steps.push({
				kind: separator === '|' ? 'member' : 'field',
				...(index
					? { index: Number(index) - 1 }
					: { name: simple ?? quoted.replace(/``/g, '`') })
			});
		}
	}
	return steps;
};

const takeStep = (type: TypeNode, step: PathStep): TypeNode | undefined => {
	switch (step.kind) {
	case 'element':
		return type.kind === 'array' ? type.element : undefined;
	case 'key':
	case 'value':
		return type.kind === 'map' ? type[step.kind] : undefined;
	case 'field':
	case 'member': {
		const fields =
			step.kind === 'field'
				? type.kind === 'struct' && type.fields
				: type.kind === 'union' && type.members;
		if (!fields) {
			return undefined;
		}
		return step.index === undefined
			? fields.find(({ name }) => name === step.name)?.type
			: fields[step.index]?.type;
	}
	}
};

/**
 * Find a nested type by its path, as returned by `flatten`.
 * @returns undefined when the type has no such path
 * @throws Error when the path is malformed
 */
export const findType = (
	type: TypeNode,
	path: string
): TypeNode | undefined =>
	parsePath(path).reduce(
		(current: TypeNode | undefined, step: PathStep) =>
			current && takeStep(current, step),
		type
	);
