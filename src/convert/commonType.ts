import { Dialect, PrimitiveType } from '../core/types';
import {
	CommonName,
	DEFAULT_DECIMAL,
	TIMESTAMP_PRECISION,
	TYPE_NAMES
} from './typeNames';

/** A primitive type without dialect-specific names and defaults. */
export type CommonType = {
	name: CommonName;
	/** Precision and scale of a decimal, or the length of a string. */
	params: Array<string | number>;
	/** Digits after the decimal point of a second, for times. */
	precision?: number;
	timeZone?: string | number;
};

const DECIMAL_PRECISION: Record<string, number> = {
	decimal32: 9,
	decimal64: 18,
	decimal128: 38,
	decimal256: 76
};

const TIMESTAMP_SUFFIX_PRECISION: Record<string, number> = {
	timestamp_s: 0,
	timestamp_ms: 3,
	timestamp_ns: 9
};

const decimalParams = (
	{ name, params }: PrimitiveType,
	dialect: Dialect
): Array<string | number> => {
	if (name in DECIMAL_PRECISION) {
		return [DECIMAL_PRECISION[name], params[0] ?? 0];
	}
	if (params.length) {
		return [params[0], params[1] ?? 0];
	}
	return name === 'bignumeric' || name === 'bigdecimal'
		? [76, 38]
		: DEFAULT_DECIMAL[dialect];
};

/** Returns undefined for a type name that the dialect doesn't have. */
export const toCommonType = (
	type: PrimitiveType,
	dialect: Dialect
): CommonType | undefined => {
	const { name, params } = type;
	const common = TYPE_NAMES[dialect].get(name);
	const [first] = params;

	switch (common) {
	case undefined:
		return undefined;
	case 'decimal':
		return { name: common, params: decimalParams(type, dialect) };
	case 'varchar':
		return typeof first === 'number'
			? { name: common, params: [first] }
			: { name: 'string', params: [] };
	case 'time':
	case 'timestamp':
	case 'timestamptz':
		return {
			name: common,
			params: [],
			precision:
				typeof first === 'number'
					? first
					: TIMESTAMP_SUFFIX_PRECISION[name] ?? TIMESTAMP_PRECISION[dialect][0],
			timeZone: params.find((param: string | number) => typeof param === 'string')
		};
	default:
		return { name: common, params };
	}
};
