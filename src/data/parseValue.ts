import { toCommonType } from '../convert/commonType';
import { CodeOptions, LARGE_INTEGERS } from '../convert/generateCode';
import { parseType } from '../core/parseType';
import { Field, PrimitiveType, TypeNode } from '../core/types';

export type ParseValueOptions = Pick<
	CodeOptions,
	'dialect' | 'bigint' | 'decimal'
> & {
	/**
	 * Which engine printed the text. `trino` also covers Presto and Athena:
	 * `{name=Dana, scores={math=1}}`. Spark leaves out field names:
	 * `{Dana, {math -> 1}}`. Defaults to `trino`.
	 */
	format?: 'trino' | 'spark';
};

export type ParsedValue = {
	/** The most likely reading of the text. */
	value: unknown;
	/**
	 * Whether the text can also be read in another way. For example, `[a, b]`
	 * can be two strings, or one string that contains a comma.
	 */
	ambiguous: boolean;
};

const SEPARATOR = ', ';
// Bounds the search on hostile input. Normal values need a few steps per item.
const MAX_STEPS = 500000;

class SearchLimitError extends Error {}

/** One item of a list, such as an array element or `name=value`. */
type ItemReader = {
	read: (text: string) => Iterable<unknown>;
	/** The text can contain a separator, so it may end at a later one. */
	canContainSeparator: boolean;
};

/**
 * Reads values by trying the possible readings, the most likely one first.
 * Each method yields every value that its text can stand for.
 */
class ValueReader {
	private steps = 0;
	private readonly textTypes = new Map<TypeNode, boolean>();

	constructor(private readonly options: ParseValueOptions) {}

	*read(type: TypeNode, text: string): Iterable<unknown> {
		if (++this.steps > MAX_STEPS) {
			throw new SearchLimitError();
		}
		if (text === 'null' || text === 'NULL') {
			yield null;
		}
		switch (type.kind) {
		case 'primitive':
			yield* this.readPrimitive(type, text);
			return;
		case 'array':
			if (text.startsWith('[') && text.endsWith(']') && text.length > 1) {
				yield* this.readArray(type.element, text.slice(1, -1));
			}
			return;
		case 'map':
		case 'struct':
			if (text.startsWith('{') && text.endsWith('}') && text.length > 1) {
				yield* type.kind === 'map'
					? this.readMap(type.key, type.value, text.slice(1, -1))
					: this.readStruct(type.fields, text.slice(1, -1));
			}
			return;
		case 'union':
			throw new Error('Values of a union type are not supported');
		}
	}

	private *readPrimitive(type: PrimitiveType, text: string): Iterable<unknown> {
		const { dialect = 'hive', bigint = 'string', decimal = 'string' } =
			this.options;
		const name = toCommonType(type, dialect)?.name;

		if (this.isText(type)) {
			yield text;
		} else if (name === 'boolean') {
			if (text === 'true' || text === 'false') {
				yield text === 'true';
			}
		} else if (name === 'float32' || name === 'float64') {
			if (/^(-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?|-?Infinity|NaN)$/.test(text)) {
				yield Number(text);
			}
		} else if (name === 'decimal') {
			if (/^-?\d+(\.\d+)?$/.test(text)) {
				yield decimal === 'number' ? Number(text) : text;
			}
		} else if (name?.includes('int')) {
			if (/^-?\d+$/.test(text)) {
				yield !LARGE_INTEGERS.includes(name) || bigint === 'number'
					? Number(text)
					: bigint === 'bigint'
						? BigInt(text)
						: text;
			}
		} else if (name === 'date') {
			if (/^[+-]?\d{4,}-\d\d-\d\d( BC)?$/.test(text)) {
				yield text;
			}
		} else if (name === 'timestamp' || name === 'timestamptz') {
			if (/^[+-]?\d{4,}-\d\d-\d\d[ T]\d\d:\d\d/.test(text)) {
				yield text;
			}
		} else if (text !== '' && text !== 'null' && text !== 'NULL') {
			yield text; // Times, UUIDs and bytes
		}
	}

	private *readArray(element: TypeNode, content: string): Iterable<unknown> {
		if (content === '') {
			yield [];
		}
		if (content !== '' || this.isText(element)) {
			const item = {
				read: (text: string) => this.read(element, text),
				canContainSeparator: this.containsText(element)
			};
			yield* this.readItems(content, () => item);
		}
	}

	private *readMap(
		key: TypeNode,
		value: TypeNode,
		content: string
	): Iterable<unknown> {
		if (content === '') {
			yield {};
			return;
		}
		const item = {
			read: (text: string) => this.readEntry(key, value, text),
			canContainSeparator: this.containsText(key) || this.containsText(value)
		};
		for (const entries of this.readItems(content, () => item)) {
			yield Object.fromEntries(entries as Array<[string, unknown]>);
		}
	}

	private *readEntry(
		key: TypeNode,
		value: TypeNode,
		text: string
	): Iterable<unknown> {
		const arrow = this.options.format === 'spark' ? ' -> ' : '=';
		let end = text.indexOf(arrow);
		while (end !== -1) {
			for (const parsedKey of this.read(key, text.slice(0, end))) {
				// Map keys are never null.
				if (parsedKey !== null) {
					for (const parsed of this.read(value, text.slice(end + arrow.length))) {
						yield [String(parsedKey), parsed];
					}
				}
			}
			end = text.indexOf(arrow, end + 1);
		}
	}

	private *readStruct(
		fields: Array<Field>,
		content: string
	): Iterable<unknown> {
		if (!fields.length) {
			if (content === '') {
				yield {};
			}
			return;
		}
		const items = fields.map(({ name, type }: Field) => {
			const prefix =
				name === undefined || this.options.format === 'spark' ? '' : `${name}=`;
			return {
				read: (text: string): Iterable<unknown> =>
					text.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase()
						? this.read(type, text.slice(prefix.length))
						: [],
				canContainSeparator: this.containsText(type)
			};
		});
		const names = fields.map(({ name }) => name);
		const isTuple = names.includes(undefined);

		for (const values of this.readItems(
			content,
			(index: number) => items[index],
			items.length
		)) {
			yield isTuple
				? values
				: Object.fromEntries(names.map((name, index) => [name, values[index]]));
		}
	}

	/**
	 * Split text at separators so that every part can be read. This is a loop
	 * with its own stack, because lists can be too long for recursion.
	 */
	private *readItems(
		content: string,
		readerAt: (index: number) => ItemReader,
		count?: number
	): Iterable<Array<unknown>> {
		type Choice = { value: unknown; next: number };
		const values: Array<unknown> = [];
		const stack = [this.readItem(content, 0, readerAt(0))];

		while (stack.length) {
			const { done, value: choice } = stack[stack.length - 1].next() as
				IteratorResult<Choice, undefined>;
			if (done || !choice) {
				stack.pop();
				values.pop();
				continue;
			}
			values[stack.length - 1] = choice.value;
			const isLast = choice.next > content.length;
			if (isLast && (count === undefined || stack.length === count)) {
				yield values.slice(0, stack.length);
			} else if (!isLast && (count === undefined || stack.length < count)) {
				stack.push(
					this.readItem(content, choice.next, readerAt(stack.length))
				);
			}
		}
	}

	/** Yield the readings of one item, and where the next item starts. */
	private *readItem(
		content: string,
		start: number,
		{ read, canContainSeparator }: ItemReader
	): Generator<{ value: unknown; next: number }, undefined> {
		let depth = 0;
		let position = start;
		for (;;) {
			if (++this.steps > MAX_STEPS) {
				throw new SearchLimitError();
			}
			const separator = content.indexOf(SEPARATOR, position);
			const end = separator === -1 ? content.length : separator;
			if (!canContainSeparator) {
				// Without text inside, brackets show where the item ends.
				depth += bracketDepth(content, position, end);
			}
			if (canContainSeparator || depth === 0) {
				for (const value of read(content.slice(start, end))) {
					yield { value, next: end + SEPARATOR.length };
				}
				if (!canContainSeparator) {
					return undefined;
				}
			}
			if (separator === -1) {
				return undefined;
			}
			position = separator + SEPARATOR.length;
		}
	}

	private isText(type: TypeNode): boolean {
		if (type.kind !== 'primitive') {
			return false;
		}
		const name = toCommonType(type, this.options.dialect ?? 'hive')?.name;
		return (
			name === undefined ||
			['string', 'varchar', 'char', 'json', 'enum'].includes(name)
		);
	}

	private containsText(type: TypeNode): boolean {
		let result = this.textTypes.get(type);
		if (result === undefined) {
			switch (type.kind) {
			case 'primitive':
				result = this.isText(type);
				break;
			case 'array':
				result = this.containsText(type.element);
				break;
			case 'map':
				result = this.containsText(type.key) || this.containsText(type.value);
				break;
			case 'struct':
				result = type.fields.some(field => this.containsText(field.type));
				break;
			case 'union':
				result = true;
			}
			this.textTypes.set(type, result);
		}
		return result;
	}
}

const bracketDepth = (text: string, start: number, end: number): number => {
	let depth = 0;
	for (let index = start; index < end; index++) {
		const char = text[index];
		if (char === '{' || char === '[') {
			depth++;
		} else if (char === '}' || char === ']') {
			depth--;
		}
	}
	return depth;
};

const checkType = (type: TypeNode): void => {
	switch (type.kind) {
	case 'primitive':
		return;
	case 'array':
		return checkType(type.element);
	case 'map':
		checkType(type.key);
		return checkType(type.value);
	case 'union':
		throw new Error('Values of a union type are not supported');
	case 'struct': {
		const names = new Set<string>();
		for (const { name, type: fieldType } of type.fields) {
			if (name !== undefined && names.has(name)) {
				throw new Error(`Duplicate field name "${name}" is not supported`);
			}
			if (name !== undefined) {
				names.add(name);
			}
			checkType(fieldType);
		}
	}
	}
};

/**
 * Read a nested value that an engine printed as text, such as
 * `{name=Dana, tags=[a, b]}`. Engines don't quote strings in this format, so
 * check `ambiguous`, or select the value as JSON in the query if you can.
 * @param type A type tree, or a type string in the given dialect
 * @throws Error when the text doesn't fit the type
 */
export const parseValue = (
	text: string,
	type: TypeNode | string,
	options: ParseValueOptions = {}
): ParsedValue => {
	const { dialect } = options;
	const node = typeof type === 'string' ? parseType(type, { dialect }) : type;
	checkType(node);

	let found: { value: unknown } | undefined;
	try {
		for (const value of new ValueReader(options).read(node, text)) {
			if (found) {
				return { value: found.value, ambiguous: true };
			}
			found = { value };
		}
	} catch (error) {
		if (!(error instanceof SearchLimitError)) {
			throw error;
		}
		if (!found) {
			throw new Error('The text has too many possible readings');
		}
		// Other readings weren't ruled out.
		return { value: found.value, ambiguous: true };
	}
	if (!found) {
		throw new Error('The text does not match the type');
	}
	return { value: found.value, ambiguous: false };
};
