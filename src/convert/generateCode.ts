import { toCommonType } from './commonType';
import { CommonName } from './typeNames';
import { Dialect, Field, PrimitiveType, TypeNode } from '../core/types';

export type CodeOptions = {
	/** Name of the generated type. Defaults to `Schema`. */
	name?: string;
	/** Dialect of the type. Defaults to `hive`. */
	dialect?: Dialect;
	/**
	 * How 64-bit and larger integers are represented. Defaults to `string`,
	 * because a `number` can't hold all of them exactly.
	 */
	bigint?: 'string' | 'number' | 'bigint';
	/** How decimals are represented. Defaults to `string`, for the same reason. */
	decimal?: 'string' | 'number';
	/**
	 * Allow null wherever the database does. Defaults to `true`. With `false`,
	 * nothing is nullable.
	 */
	nullable?: boolean;
};

export type Property = { name: string; code: string; comment?: string };

/** Writes the parts of a type in one target language. */
export type Emitter = {
	primitive: (
		name: CommonName | undefined,
		type: PrimitiveType,
		options: CodeOptions
	) => string;
	array: (element: string, length?: number) => string;
	record: (value: string) => string;
	object: (properties: Array<Property>, indent: string) => string;
	tuple: (items: Array<string>) => string;
	union: (members: Array<string>) => string;
	nullable: (code: string) => string;
};

export const generateCode = (
	root: TypeNode,
	options: CodeOptions,
	emitter: Emitter
): string => {
	const { dialect = 'hive', nullable = true } = options;

	const visit = (type: TypeNode, level: number): string => {
		switch (type.kind) {
		case 'primitive':
			return emitter.primitive(
				toCommonType(type, dialect)?.name,
				type,
				options
			);
		case 'array':
			return emitter.array(visitNullable(type.element, level), type.length);
		case 'map':
			// JSON keys are always strings, whatever the key type is.
			return emitter.record(visitNullable(type.value, level));
		case 'union':
			return emitter.union(
				type.members.map((member: Field) => visit(member.type, level))
			);
		case 'struct':
			return visitFields(type.fields, level);
		}
	};

	const visitNullable = (type: TypeNode, level: number, required = false) => {
		const isNullable =
			dialect === 'clickhouse' ? type.nullable === true : !required;
		const code = visit(type, level);
		return nullable && isNullable ? emitter.nullable(code) : code;
	};

	const visitFields = (fields: Array<Field>, level: number): string => {
		const codes = fields.map((field: Field) =>
			visitNullable(field.type, level + 1, field.nullable === false)
		);
		if (fields.some(({ name }) => name === undefined)) {
			return emitter.tuple(codes);
		}

		const names = new Set<string>();
		const properties = fields.map(({ name = '', comment }, index: number) => {
			if (names.has(name)) {
				throw new Error(`Duplicate field name "${name}" is not supported`);
			}
			names.add(name);
			return { name, code: codes[index], comment };
		});
		return emitter.object(properties, '  '.repeat(level));
	};

	return visit(root, 0);
};

// Names that JavaScript or TypeScript doesn't allow for a constant or a type.
const RESERVED_NAMES = new Set(
	(
		'any arguments as await bigint boolean break case catch class const continue ' +
		'debugger default delete do else enum eval export extends false finally for ' +
		'function if implements import in instanceof interface let never new null ' +
		'number object package private protected public return static string super ' +
		'switch symbol this throw true try type typeof undefined unknown var void ' +
		'while with yield z'
	).split(' ')
);

export const checkTypeName = (name: string): string => {
	if (!/^[A-Za-z_$][\w$]*$/.test(name) || RESERVED_NAMES.has(name)) {
		throw new Error(`"${name}" is not a valid type name`);
	}
	return name;
};

/** Write a string literal with single quotes. */
export const quoteString = (value: string): string =>
	`'${JSON.stringify(value).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, '\\\'')}'`;

export const quoteProperty = (name: string): string =>
	/^[A-Za-z_$][\w$]*$/.test(name) ? name : quoteString(name);

/** Get the values of an enum, without quotes and numbers. */
export const enumValues = (
	{ params }: PrimitiveType,
	dialect: Dialect = 'hive'
): Array<string> => {
	// In standard SQL, only a doubled quote is an escape.
	const escapes = dialect === 'clickhouse' ? /''|\\([^])/g : /''/g;
	return params.map((param: string | number) =>
		String(param)
			.replace(/ = -?\d+$/, '')
			.replace(/^'([^]*)'$/, '$1')
			.replace(escapes, (_match: string, escaped?: string | number) =>
				typeof escaped === 'string' ? escaped : '\''
			)
	);
};

export const LARGE_INTEGERS: ReadonlyArray<CommonName | undefined> = [
	'int64',
	'int128',
	'int256',
	'uint64',
	'uint128',
	'uint256'
];
