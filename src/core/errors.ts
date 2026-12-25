/** Thrown when a type string is malformed. */
export class TypeParseError extends SyntaxError {
	/** Zero-based index in the input where parsing failed. */
	readonly position: number;
	readonly expected: string;
	readonly found: string;

	constructor(expected: string, found: string, position: number) {
		super(`Expected ${expected} but found ${found} at position ${position}`);
		this.name = 'TypeParseError';
		this.position = position;
		this.expected = expected;
		this.found = found;
	}
}
