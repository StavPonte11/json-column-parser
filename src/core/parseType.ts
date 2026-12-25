import {
	DialectConfig,
	getDialect,
	Keyword,
	MULTI_WORD_TYPES
} from './dialects';
import { TypeParseError } from './errors';
import { Token, tokenize } from './tokenizer';
import { Field, ParseOptions, ParseResult, TypeNode } from './types';

// Protects against stack overflows on hostile input.
const MAX_DEPTH = 256;

/** Recursive descent parser: one method for each part of the grammar. */
class Parser {
	private index = 0;
	private depth = 0;
	/** Height of the tallest type parsed so far inside the current type. */
	private innerHeight = 0;
	private readonly tokens: Array<Token>;

	constructor(
		private readonly input: string,
		private readonly dialect: DialectConfig
	) {
		this.tokens = tokenize(input, dialect);
	}

	parse(): TypeNode {
		const type = this.parseTypeNode();
		if (this.current.kind !== 'end') {
			this.fail('end of input');
		}
		return type;
	}

	private get current(): Token {
		return this.tokens[this.index];
	}

	private parseTypeNode(): TypeNode {
		if (this.current.kind !== 'word') {
			this.fail('a type');
		}
		const siblingHeight = this.innerHeight;
		this.innerHeight = 0;

		const keyword = this.dialect.keywords.get(this.current.text.toLowerCase());
		let type = keyword ? this.parseNested(keyword) : this.parsePrimitive();
		let height = keyword ? this.innerHeight + 1 : 0;

		while (this.dialect.arraySuffix && this.isSymbol('[')) {
			height++;
			this.checkDepth(this.depth + height);
			type = this.parseArraySuffix(type);
		}

		this.innerHeight = Math.max(siblingHeight, height);
		return type;
	}

	private parseNested(keyword: Keyword): TypeNode {
		const { open, close } = this.dialect;
		this.depth++;
		this.checkDepth(this.depth);
		this.index++;
		this.expectSymbol(open);
		const type = this.parseNestedContent(keyword);
		this.expectSymbol(close);
		this.depth--;

		return type;
	}

	private parseNestedContent(keyword: Keyword): TypeNode {
		switch (keyword) {
		case 'array':
			return { kind: 'array', element: this.parseTypeNode() };
		case 'map': {
			const key = this.parseTypeNode();
			this.expectSymbol(',');
			return { kind: 'map', key, value: this.parseTypeNode() };
		}
		case 'struct':
			return { kind: 'struct', fields: this.parseFields() };
		case 'nested': {
			const fields = this.parseFields();
			this.innerHeight++; // One keyword creates two levels.
			return { kind: 'array', element: { kind: 'struct', fields } };
		}
		case 'union':
			return {
				kind: 'union',
				members: this.parseList(() =>
					this.dialect.namedUnionMembers
						? this.parseField()
						: { type: this.parseTypeNode() }
				)
			};
		case 'nullable':
			return { ...this.parseTypeNode(), nullable: true };
		case 'lowCardinality':
			return { ...this.parseTypeNode(), lowCardinality: true };
		}
	}

	private parseArraySuffix(element: TypeNode): TypeNode {
		this.index++;
		if (this.isSymbol(']')) {
			this.index++;
			return { kind: 'array', element };
		}
		const { kind, text } = this.current;
		const length = Number(text);
		if (kind !== 'word' || !/^\d+$/.test(text) || !Number.isSafeInteger(length)) {
			this.fail('an array length or "]"');
		}
		this.index++;
		this.expectSymbol(']');
		return { kind: 'array', element, length };
	}

	private parsePrimitive(): TypeNode {
		const first = this.current.text.toLowerCase();
		const words = this.matchMultiWordType() ?? [first];
		this.index += words.length;

		let name = words.join(' ');
		let params: Array<string | number> = [];
		if (this.isSymbol('(')) {
			this.index++;
			params = this.parseList(() => this.parseParam());
			this.expectSymbol(')');
			if (name === 'timestamp' || name === 'time') {
				name += this.parseTimeZone(name);
			}
		} else if (
			(name === 'timestamp' || name === 'time') &&
			this.isPhrase(['without', 'time', 'zone'])
		) {
			this.index += 3;
		}

		return { kind: 'primitive', name, params };
	}

	/** Parse what follows the precision, as in `timestamp(3) with time zone`. */
	private parseTimeZone(name: string): string {
		if (this.isPhrase(['without', 'time', 'zone'])) {
			this.index += 3;
			return '';
		}
		const suffix = MULTI_WORD_TYPES.filter(
			(words: ReadonlyArray<string>) => words[0] === name
		)
			.map((words: ReadonlyArray<string>) => words.slice(1))
			.find((words: Array<string>) => this.isPhrase(words));
		this.index += suffix?.length ?? 0;
		return suffix ? ` ${suffix.join(' ')}` : '';
	}

	private parseParam(): string | number {
		const { kind, text, start, end } = this.current;
		if (kind !== 'word' && kind !== 'string') {
			this.fail('a type parameter');
		}
		this.index++;
		if (kind === 'string') {
			return this.input.slice(start, end) + this.parseEnumValue();
		}
		// Larger integers would lose digits as numbers, so they stay strings.
		return /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text))
			? Number(text)
			: text;
	}

	/** Parse the number in ClickHouse `Enum8('a' = 1)`, if there is one. */
	private parseEnumValue(): string {
		const { kind, text } = this.current;
		if (kind !== 'word' || text[0] !== '=') {
			return '';
		}
		this.index++;
		let value = text.slice(1);
		if (!value && this.current.kind === 'word') {
			value = this.current.text;
			this.index++;
		}
		if (!/^-?\d+$/.test(value)) {
			this.fail('an enum value');
		}
		return ` = ${value}`;
	}

	private parseFields(): Array<Field> {
		const { close, fieldSeparator } = this.dialect;
		return fieldSeparator !== 'space' && this.isSymbol(close)
			? []
			: this.parseList(() => this.parseField());
	}

	private parseField(): Field {
		const field: Field = this.isUnnamedField()
			? { type: this.parseTypeNode() }
			: { name: this.parseFieldName(), type: this.parseTypeNode() };

		if (this.isWord('not')) {
			this.index++;
			if (!this.isWord('null')) {
				this.fail('NULL');
			}
			this.index++;
			field.nullable = false;
		}
		if (this.dialect.comments && this.isWord('comment')) {
			this.index++;
			if (this.current.kind !== 'string') {
				this.fail('a quoted comment');
			}
			field.comment = this.current.text;
			this.index++;
		}
		return field;
	}

	/** Decide between `name type` and `type` without parsing ahead. */
	private isUnnamedField(): boolean {
		if (!this.dialect.unnamedFields || this.current.kind !== 'word') {
			return false;
		}
		const next = this.index + (this.matchMultiWordType()?.length ?? 1);
		const { kind, text } = this.tokens[next];
		if (kind === 'symbol' && text === ':' && this.dialect.acceptsColon) {
			return false;
		}
		const nextOffset = next - this.index;
		return (
			(kind !== 'word' && kind !== 'quotedName') ||
			(this.isWord('not', nextOffset) && this.isWord('null', nextOffset + 1))
		);
	}

	private parseFieldName(): string {
		const { fieldSeparator, acceptsColon } = this.dialect;
		const first = this.current;
		let end = this.index + 1;

		if (first.kind !== 'word' && first.kind !== 'quotedName') {
			this.fail('a field name');
		}
		if (first.kind === 'word' && fieldSeparator !== 'space') {
			// Metastores store names unquoted, so all words before a colon are the name.
			while (this.tokens[end].kind === 'word') {
				end++;
			}
			const beforeColon =
				this.tokens[end].kind === 'symbol' && this.tokens[end].text === ':';
			if (!beforeColon && fieldSeparator === 'optionalColon') {
				end = this.index + 1;
			}
		}
		this.index = end;

		if (acceptsColon && this.isSymbol(':')) {
			this.index++;
		} else if (fieldSeparator === 'colon') {
			this.fail('":"');
		}
		return first.kind === 'quotedName'
			? first.text
			: this.input.slice(first.start, this.tokens[end - 1].end);
	}

	private parseList<T>(parseItem: () => T): Array<T> {
		const items = [parseItem()];
		while (this.isSymbol(',')) {
			this.index++;
			items.push(parseItem());
		}
		return items;
	}

	private matchMultiWordType(): ReadonlyArray<string> | undefined {
		return MULTI_WORD_TYPES.find((words: ReadonlyArray<string>) =>
			this.isPhrase(words)
		);
	}

	private isPhrase(words: ReadonlyArray<string>): boolean {
		return words.every((word: string, offset: number) =>
			this.isWord(word, offset)
		);
	}

	private isSymbol(symbol: string): boolean {
		return this.current.kind === 'symbol' && this.current.text === symbol;
	}

	private isWord(word: string, offset = 0): boolean {
		const token = this.tokens[this.index + offset];
		return token?.kind === 'word' && token.text.toLowerCase() === word;
	}

	private expectSymbol(symbol: string): void {
		if (!this.isSymbol(symbol)) {
			this.fail(`"${symbol}"`);
		}
		this.index++;
	}

	private checkDepth(depth: number): void {
		if (depth > MAX_DEPTH) {
			this.fail(`at most ${MAX_DEPTH} nested types`);
		}
	}

	private fail(expected: string): never {
		const { kind, start, end } = this.current;
		const source = JSON.stringify(this.input.slice(start, end));
		const found =
			kind === 'end'
				? 'end of input'
				: kind === 'unterminated'
					? `an unclosed ${source}`
					: source;
		throw new TypeParseError(expected, found, start);
	}
}

/**
 * Parse a type string into a tree.
 * @throws TypeParseError when the input is malformed
 */
export const parseType = (
	input: string,
	options: ParseOptions = {}
): TypeNode => {
	const dialect = getDialect(options.dialect ?? 'hive');
	if (typeof input !== 'string') {
		throw new TypeParseError('a type string', String(typeof input), 0);
	}
	return new Parser(input, dialect).parse();
};

/** Like `parseType`, but returns malformed input as an error instead of throwing. */
export const safeParseType = (
	input: string,
	options: ParseOptions = {}
): ParseResult => {
	try {
		return { ok: true, type: parseType(input, options) };
	} catch (error) {
		if (error instanceof TypeParseError) {
			return { ok: false, error };
		}
		throw error;
	}
};
