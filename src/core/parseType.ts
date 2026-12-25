import { DialectConfig, getDialect } from './dialects';
import { TypeParseError } from './errors';
import { Token, tokenize } from './tokenizer';
import { Field, ParseOptions, ParseResult, TypeNode } from './types';

// Protects against stack overflows on hostile input.
const MAX_DEPTH = 256;

/** Recursive descent parser: one method for each part of the grammar. */
class Parser {
	private index = 0;
	private depth = 0;
	private readonly tokens: Array<Token>;

	constructor(
		private readonly input: string,
		private readonly dialect: DialectConfig
	) {
		this.tokens = tokenize(input);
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
		const keyword = this.dialect.keywords.get(this.current.text.toLowerCase());
		if (!keyword) {
			return this.parsePrimitive();
		}
		if (this.depth === MAX_DEPTH) {
			this.fail(`at most ${MAX_DEPTH} nested types`);
		}

		this.depth++;
		this.index++;
		this.expectSymbol('<');
		const type = this.parseNested(keyword);
		this.expectSymbol('>');
		this.depth--;

		return type;
	}

	private parseNested(kind: 'array' | 'map' | 'struct' | 'union'): TypeNode {
		switch (kind) {
		case 'array':
			return { kind, element: this.parseTypeNode() };
		case 'map': {
			const key = this.parseTypeNode();
			this.expectSymbol(',');
			return { kind, key, value: this.parseTypeNode() };
		}
		case 'struct':
			return {
				kind,
				fields: this.isSymbol('>') ? [] : this.parseList(() => this.parseField())
			};
		case 'union':
			return { kind, members: this.parseList(() => this.parseTypeNode()) };
		}
	}

	private parsePrimitive(): TypeNode {
		const words =
			this.dialect.multiWordTypes.find((candidate: ReadonlyArray<string>) =>
				candidate.every((word: string, offset: number) =>
					this.isWord(word, offset)
				)
			) ?? [this.current.text.toLowerCase()];
		this.index += words.length;

		let params: Array<string | number> = [];
		if (this.isSymbol('(')) {
			this.index++;
			params = this.parseList(() => this.parseParam());
			this.expectSymbol(')');
		}

		return { kind: 'primitive', name: words.join(' '), params };
	}

	private parseParam(): string | number {
		const { kind, text } = this.current;
		if (kind !== 'word') {
			this.fail('a type parameter');
		}
		this.index++;
		// Larger integers would lose digits as numbers, so they stay strings.
		return /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text))
			? Number(text)
			: text;
	}

	private parseField(): Field {
		const name = this.parseFieldName();
		if (this.isSymbol(':')) {
			this.index++;
		} else if (!this.dialect.optionalColon) {
			this.fail('":"');
		}

		const field: Field = { name, type: this.parseTypeNode() };
		if (this.isWord('not')) {
			this.index++;
			if (!this.isWord('null')) {
				this.fail('NULL');
			}
			this.index++;
			field.nullable = false;
		}
		if (this.isWord('comment')) {
			this.index++;
			if (this.current.kind !== 'string') {
				this.fail('a quoted comment');
			}
			field.comment = this.current.text;
			this.index++;
		}
		return field;
	}

	private parseFieldName(): string {
		const first = this.current;
		if (first.kind === 'quotedName') {
			this.index++;
			return first.text;
		}
		if (first.kind !== 'word') {
			this.fail('a field name');
		}

		// Metastores store names unquoted, so everything up to the colon is the name.
		let end = this.index + 1;
		while (this.tokens[end].kind === 'word') {
			end++;
		}
		const beforeColon =
			this.tokens[end].kind === 'symbol' && this.tokens[end].text === ':';
		if (!beforeColon && this.dialect.optionalColon) {
			end = this.index + 1;
		}
		this.index = end;
		return this.input.slice(first.start, this.tokens[end - 1].end);
	}

	private parseList<T>(parseItem: () => T): Array<T> {
		const items = [parseItem()];
		while (this.isSymbol(',')) {
			this.index++;
			items.push(parseItem());
		}
		return items;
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
