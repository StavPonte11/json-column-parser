export type Token = {
	kind: 'word' | 'quotedName' | 'string' | 'symbol' | 'unterminated' | 'end';
	/** Source text, with quotes and escapes resolved for names and strings. */
	text: string;
	start: number;
	end: number;
};

// Every character matches exactly one alternative, so no input is skipped.
const TOKEN_REGEX =
	/\s+|(`(?:[^`]|``)*`)|('(?:[^'\\]|\\[^]|'')*'|"(?:[^"\\]|\\[^]|"")*")|([<>(),:])|([^\s<>(),:`'"]+)|([`'"])/g;

const ESCAPES: Record<string, string> = {
	0: '\0',
	b: '\b',
	n: '\n',
	r: '\r',
	t: '\t',
	Z: '\x1a'
};

// Follows Spark: \uXXXX, three octal digits, then single characters.
const ESCAPE_REGEX = /\\u([\da-fA-F]{4})|\\([0-3][0-7]{2})|\\([^])|''|""/g;

const unquoteString = (raw: string): string =>
	raw
		.slice(1, -1)
		.replace(
			ESCAPE_REGEX,
			(match: string, hex?: string, octal?: string, char?: string) => {
				if (hex) {
					return String.fromCharCode(parseInt(hex, 16));
				}
				if (octal) {
					return String.fromCharCode(parseInt(octal, 8));
				}
				if (char) {
					return ESCAPES[char] ?? char;
				}
				// A doubled quote is an escape only inside the same kind of quotes.
				return match[0] === raw[0] ? raw[0] : match;
			}
		);

export const tokenize = (input: string): Array<Token> => {
	const tokens: Array<Token> = [];

	for (const match of input.matchAll(TOKEN_REGEX)) {
		const [raw, quotedName, string, symbol, word, quote] = match;
		const start = match.index as number;
		const add = (kind: Token['kind'], text: string) =>
			tokens.push({ kind, text, start, end: start + raw.length });

		if (quotedName !== undefined) {
			add('quotedName', quotedName.slice(1, -1).replace(/``/g, '`'));
		} else if (string !== undefined) {
			add('string', unquoteString(string));
		} else if (symbol !== undefined) {
			add('symbol', symbol);
		} else if (word !== undefined) {
			add('word', word);
		} else if (quote !== undefined) {
			// Parsing always fails here, so rescanning the rest would be wasted work.
			add('unterminated', quote);
			break;
		}
	}

	tokens.push({
		kind: 'end',
		text: '',
		start: input.length,
		end: input.length
	});

	return tokens;
};
