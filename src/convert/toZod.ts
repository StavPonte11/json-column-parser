import { TypeNode } from '../core/types';
import {
	checkTypeName,
	CodeOptions,
	Emitter,
	enumValues,
	generateCode,
	LARGE_INTEGERS,
	Property,
	quoteProperty,
	quoteString
} from './generateCode';

// In an object literal, a plain __proto__ key would set the prototype.
const writeKey = (name: string): string =>
	name === '__proto__' ? '[\'__proto__\']' : quoteProperty(name);

const EMITTER: Emitter = {
	primitive: (name, type, { dialect, bigint = 'string', decimal = 'string' }) => {
		if (LARGE_INTEGERS.includes(name)) {
			return {
				string: 'z.string().regex(/^-?\\d+$/)',
				number: 'z.int()',
				bigint: 'z.bigint()'
			}[bigint];
		}
		switch (name) {
		case undefined:
		case 'json':
			return 'z.unknown()';
		case 'decimal':
			return decimal === 'number'
				? 'z.number()'
				: 'z.string().regex(/^-?\\d+(\\.\\d+)?$/)';
		case 'enum': {
			const values = enumValues(type, dialect).map(quoteString);
			return values.length ? `z.enum([${values.join(', ')}])` : 'z.string()';
		}
		case 'int8':
			return 'z.int().min(-128).max(127)';
		case 'int16':
			return 'z.int().min(-32768).max(32767)';
		case 'int32':
			return 'z.int32()';
		case 'uint8':
			return 'z.int().min(0).max(255)';
		case 'uint16':
			return 'z.int().min(0).max(65535)';
		case 'uint32':
			return 'z.int().min(0).max(4294967295)';
		case 'float32':
		case 'float64':
			return 'z.number()';
		case 'boolean':
			return 'z.boolean()';
		case 'date':
			return 'z.iso.date()';
		case 'uuid':
			return 'z.guid()';
		default:
			return 'z.string()';
		}
	},
	array: (element, length) =>
		`z.array(${element})${length === undefined ? '' : `.length(${length})`}`,
	record: value => `z.record(z.string(), ${value})`,
	object: (properties: Array<Property>, indent: string) =>
		properties.length
			? `z.object({\n${properties
				.map(({ name, code }) => `${indent}  ${writeKey(name)}: ${code},\n`)
				.join('')}${indent}})`
			: 'z.object({})',
	tuple: items => `z.tuple([${items.join(', ')}])`,
	union: members => `z.union([${members.join(', ')}])`,
	nullable: code => `${code}.nullable()`
};

/**
 * Write a Zod 4 schema that checks values of a column in JSON form. String
 * lengths aren't checked, because databases count characters differently.
 * @throws Error when a struct has duplicate field names
 */
export const toZod = (type: TypeNode, options: CodeOptions = {}): string => {
	const name = checkTypeName(options.name ?? 'Schema');
	return `import { z } from 'zod';

export const ${name} = ${generateCode(type, options, EMITTER)};

export type ${name} = z.infer<typeof ${name}>;
`;
};
