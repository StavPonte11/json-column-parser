/** A small seeded random number generator (mulberry32). */
export class Random {
	constructor(private state: number) {}

	/** A number from 0 up to, but not including, 1. */
	next(): number {
		this.state = (this.state + 0x6d2b79f5) | 0;
		let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}

	/** An integer from min to max, including both. */
	integer(min: number, max: number): number {
		return min + Math.floor(this.next() * (max - min + 1));
	}

	pick<T>(items: ReadonlyArray<T>): T {
		return items[this.integer(0, items.length - 1)];
	}

	digits(count: number): string {
		return Array.from({ length: count }, () => this.integer(0, 9)).join('');
	}
}
