import { Dialect } from './types';

export type DialectConfig = {
	/** Keywords that start a nested type, in lowercase. */
	keywords: ReadonlyMap<string, 'array' | 'map' | 'struct' | 'union'>;
	/** Whether `name type` is allowed as well as `name: type`. */
	optionalColon: boolean;
	/** Type names made of several words, longest first. */
	multiWordTypes: ReadonlyArray<ReadonlyArray<string>>;
};

const INTERVAL_UNITS = ['year', 'month', 'day', 'hour', 'minute', 'second'];

const MULTI_WORD_TYPES = [
	'timestamp with local time zone',
	'timestamp with time zone',
	...INTERVAL_UNITS.flatMap((from: string) =>
		INTERVAL_UNITS.map((to: string) => `interval ${from} to ${to}`)
	),
	...INTERVAL_UNITS.map((unit: string) => `interval ${unit}`),
	'double precision'
].map((name: string) => name.split(' '));

const DIALECTS: Record<Dialect, DialectConfig> = {
	hive: {
		keywords: new Map([
			['array', 'array'],
			['map', 'map'],
			['struct', 'struct'],
			['uniontype', 'union']
		]),
		optionalColon: false,
		multiWordTypes: MULTI_WORD_TYPES
	},
	spark: {
		keywords: new Map([
			['array', 'array'],
			['map', 'map'],
			['struct', 'struct']
		]),
		optionalColon: true,
		multiWordTypes: MULTI_WORD_TYPES
	}
};

export const getDialect = (dialect: Dialect): DialectConfig => {
	if (!Object.prototype.hasOwnProperty.call(DIALECTS, dialect)) {
		throw new RangeError(
			`Unknown dialect "${dialect}". Use one of: ${Object.keys(DIALECTS).join(', ')}`
		);
	}
	return DIALECTS[dialect];
};
