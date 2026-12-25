import { DataSources } from './enum.common';
import { SupportedType } from './types/type.common';
export const OPEN_DELIMITERS_MAP = {
	'(': ')',
	'<': '>',
	'[': ']',
	'{': '}'
};
export const CLOSE_DELIMITERS_MAP = {
	')': '(',
	'>': '<',
	']': '[',
	'}': '{'
};

export const SUPPORTED_TYPES: SupportedType = {
	[DataSources.Hive]: ['array', 'struct'],
	// DataSources.Default is an alias of Hive, so it needs no entry of its own.
	[DataSources.Presto]: ['array', 'row']
};

export const LIST_LIKE_TYPES = ['array'] as const;
export const OBJECT_LIKE_TYPES = ['struct', 'row'] as const;
