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

const writeObject = (properties: Array<Property>, indent: string): string => {
	const lines = properties.flatMap(({ name, code, comment }) => [
		...(comment === undefined
			? []
			: [`/** ${comment.replace(/\*\//g, '*\\/').replace(/\s+/g, ' ')} */`]),
		`${quoteProperty(name)}: ${code};`
	]);
	return lines.length
		? `{\n${lines.map((line: string) => `${indent}  ${line}\n`).join('')}${indent}}`
		: 'Record<string, never>';
};

const EMITTER: Emitter = {
	primitive: (name, type, { dialect, bigint = 'string', decimal = 'string' }) => {
		if (LARGE_INTEGERS.includes(name)) {
			return bigint;
		}
		switch (name) {
		case undefined:
		case 'json':
			return 'unknown';
		case 'decimal':
			return decimal;
		case 'enum':
			return enumValues(type, dialect).map(quoteString).join(' | ') || 'string';
		case 'boolean':
			return 'boolean';
		case 'string':
		case 'varchar':
		case 'char':
		case 'date':
		case 'time':
		case 'timestamp':
		case 'timestamptz':
		case 'binary':
		case 'uuid':
			return 'string';
		default:
			return 'number';
		}
	},
	array: element => `Array<${element}>`,
	record: value => `Record<string, ${value}>`,
	object: writeObject,
	tuple: items => `[${items.join(', ')}]`,
	union: members => [...new Set(members)].join(' | '),
	nullable: code => `${code} | null`
};

/**
 * Write a TypeScript type for values of a column in JSON form. Dates and times
 * are strings, and types that aren't known are `unknown`.
 * @throws Error when a struct has duplicate field names
 */
export const toTypeScript = (
	type: TypeNode,
	options: CodeOptions = {}
): string => {
	const name = checkTypeName(options.name ?? 'Schema');
	const code = generateCode(type, options, EMITTER);
	return type.kind === 'struct' && code.startsWith('{')
		? `export interface ${name} ${code}\n`
		: `export type ${name} = ${code};\n`;
};
