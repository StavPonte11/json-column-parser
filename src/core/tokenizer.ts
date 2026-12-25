export type Token = {
	kind: 'word' | 'quotedName' | 'string' | 'symbol' | 'unterminated' | 'end';
	/** Source text, with quotes and escapes resolved for names and strings. */
	text: string;
	start: number;
	end: number;
};

export type TokenizerOptions = {
	/** Double quotes surround names, as in standard SQL, instead of strings. */
	doubleQuotedNames: boolean;
	/** `[` and `]` are symbols instead of parts of a word. */
	brackets: boolean;
};

const STRING = '\'(?:[^\'\\\\]|\\\\[^]|\'\')*\'';
const DOUBLE_QUOTED_STRING = '"(?:[^"\\\\]|\\\\[^]|"")*"';
const BACKTICK_NAME = '`(?:[^`]|``)*`';
const DOUBLE_QUOTED_NAME = '"(?:[^"]|"")*"';

// Every character matches exactly one alternative, so no input is skipped.
const buildRegex = ({ doubleQuotedNames, brackets }: TokenizerOptions) => {
	const names = doubleQuotedNames
		? `${BACKTICK_NAME}|${DOUBLE_QUOTED_NAME}`
		: BACKTICK_NAME;
	const strings = doubleQuotedNames
		? STRING
		: `${STRING}|${DOUBLE_QUOTED_STRING}`;
	const symbols = `<>(),:${brackets ? '\\[\\]' : ''}`;

	return new RegExp(
		`\\s+|(${names})|(${strings})|([${symbols}])|([^\\s${symbols}\`'"]+)|([\`'"])`,
		'g'
	);
};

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

export const tokenize = (
	input: string,
	options: TokenizerOptions
): Array<Token> => {
	const tokens: Array<Token> = [];

	for (const match of input.matchAll(buildRegex(options))) {
		const [raw, quotedName, string, symbol, word, quote] = match;
		const start = match.index as number;
		const add = (kind: Token['kind'], text: string) =>
			tokens.push({ kind, text, start, end: start + raw.length });

		if (quotedName !== undefined) {
			const quoteMark = quotedName[0];
			add(
				'quotedName',
				quotedName.slice(1, -1).split(quoteMark.repeat(2)).join(quoteMark)
			);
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
