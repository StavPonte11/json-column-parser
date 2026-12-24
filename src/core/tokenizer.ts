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

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t' };

const unquoteString = (raw: string): string =>
	raw
		.slice(1, -1)
		.replace(/\\([^])|''|""/g, (match: string, escaped?: string) =>
			escaped === undefined
				? match[0] === raw[0]
					? raw[0]
					: match
				: ESCAPES[escaped] ?? escaped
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
