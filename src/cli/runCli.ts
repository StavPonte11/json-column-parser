import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { convertTree } from '../convert/convertType';
import {
	DIALECT_NAMES,
	importAny,
	InputFormat,
	isDialect
} from '../convert/importAny';
import { toAvro } from '../convert/toAvro';
import { toJsonSchema } from '../convert/toJsonSchema';
import { toTypeScript } from '../convert/toTypeScript';
import { toZod } from '../convert/toZod';
import { TypeParseError } from '../core/errors';
import { formatType } from '../core/formatType';
import { Dialect, TypeNode } from '../core/types';
import { diff, SchemaChange } from '../schema/diff';
import { flatten } from '../schema/flatten';

export type CliIo = {
	readStdin: () => string;
	out: (text: string) => void;
	err: (text: string) => void;
};

const DIALECTS = DIALECT_NAMES.join(', ');

const HELP = `Usage: json-column-parser <command> [type] [options]

Commands:
  parse [type]            Check a type and print it with one field per line
  flatten [type]          List every nested field with its path
  convert [type] --to X   Convert a type to another dialect, schema or language
  diff <before> <after>   Compare the types in two files

Without a type, or with -, the type is read from standard input.

Options:
  --from <format>  Format of the input: ${DIALECTS},
                   avro or json-schema. Default: hive
  --to <format>    A dialect, avro, json-schema, typescript or zod
  --file <path>    Read the type from a file
  --name <name>    Name of the type in generated schemas and code
  --json           Print JSON, for use in scripts
  -h, --help       Show this help

Exit codes: 0 success, 1 breaking changes found by diff, 2 error
`;

/** A mistake in the arguments, as opposed to one in the type. */
class UsageError extends Error {}

type Options = {
	from: InputFormat;
	to?: string;
	file?: string;
	name?: string;
	json: boolean;
};

const parseArguments = (args: Array<string>) => {
	try {
		return parseArgs({
			args,
			allowPositionals: true,
			options: {
				from: { type: 'string', default: 'hive' },
				to: { type: 'string' },
				file: { type: 'string' },
				name: { type: 'string' },
				json: { type: 'boolean', default: false },
				help: { type: 'boolean', short: 'h', default: false }
			}
		});
	} catch (error) {
		throw new UsageError((error as Error).message);
	}
};

const checkInputFormat = (name: string): InputFormat => {
	if (isDialect(name) || name === 'avro' || name === 'json-schema') {
		return name;
	}
	throw new UsageError(
		`Unknown format "${name}". Use ${DIALECTS}, avro or json-schema`
	);
};

const readFile = (path: string): string =>
	// Some editors put a byte order mark at the start of a file.
	readFileSync(path, 'utf8').replace(/^\uFEFF/, '');

const readInput = (
	args: Array<string>,
	{ file }: Options,
	io: CliIo
): string => {
	if (args.length > 1 || (args.length && file !== undefined)) {
		throw new UsageError(
			'Pass one type. Put it in quotes if it contains spaces'
		);
	}
	if (file !== undefined) {
		return readFile(file);
	}
	return args.length && args[0] !== '-' ? args[0] : io.readStdin();
};

const toLines = (rows: Array<Array<string>>): string => {
	const widths = rows[0].map((_cell: string, column: number) =>
		rows.reduce((width, row) => Math.max(width, row[column].length), 0)
	);
	return rows
		.map(
			(row: Array<string>) =>
				`${row
					.map((cell: string, column: number) => cell.padEnd(widths[column]))
					.join('  ')
					.trimEnd()}\n`
		)
		.join('');
};

const toJson = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const convert = (
	type: TypeNode,
	from: Dialect,
	to: string,
	name?: string
): { output: unknown; warnings: Array<string> } => {
	const options = { dialect: from, ...(name === undefined ? {} : { name }) };
	switch (to) {
	case 'typescript':
		return { output: toTypeScript(type, options).trimEnd(), warnings: [] };
	case 'zod':
		return { output: toZod(type, options).trimEnd(), warnings: [] };
	case 'avro': {
		const { schema, warnings } = toAvro(type, options);
		return { output: schema, warnings };
	}
	case 'json-schema': {
		const { schema, warnings } = toJsonSchema(type, options);
		return { output: schema, warnings };
	}
	}
	if (!isDialect(to)) {
		throw new UsageError(
			`Unknown format "${to}". Use ${DIALECTS}, avro, json-schema, typescript or zod`
		);
	}
	const converted =
		from === to ? { type, warnings: [] } : convertTree(type, from, to);
	return {
		output: formatType(converted.type, { dialect: to }),
		warnings: converted.warnings
	};
};

const describeChange = (change: SchemaChange): Array<string> => [
	change.breaking ? 'BREAKING' : 'ok',
	change.change,
	change.path || '(whole type)',
	[change.from, change.to].filter(Boolean).join(' -> ')
];

const runDiff = (files: Array<string>, options: Options, io: CliIo): number => {
	if (files.length !== 2 || files.every((file: string) => file === '-')) {
		throw new UsageError('Pass two files to compare. One of them can be -');
	}
	const [before, after] = files.map((file: string) =>
		importAny(file === '-' ? io.readStdin() : readFile(file), options.from)
	);
	const changes = diff(before.type, after.type, { dialect: before.dialect });

	if (options.json) {
		io.out(toJson(changes));
	} else {
		io.out(
			changes.length ? toLines(changes.map(describeChange)) : 'No changes\n'
		);
	}
	return changes.some(({ breaking }) => breaking) ? 1 : 0;
};

const runCommand = (
	command: string,
	args: Array<string>,
	options: Options,
	io: CliIo
): number => {
	if (command === 'diff') {
		return runDiff(args, options, io);
	}
	if (!['parse', 'flatten', 'convert'].includes(command)) {
		throw new UsageError(`Unknown command "${command}"`);
	}
	if (command === 'convert' && options.to === undefined) {
		throw new UsageError('Choose the output format with --to');
	}

	const text = readInput(args, options, io);
	const { type, dialect, warnings } = describeSyntaxError(text, () =>
		importAny(text, options.from)
	);

	if (command === 'parse') {
		io.out(
			options.json ? toJson(type) : `${formatType(type, { dialect, pretty: true })}\n`
		);
	} else if (command === 'flatten') {
		const fields = flatten(type, { dialect });
		io.out(
			options.json
				? // The tree of each field would repeat most of the output.
				toJson(fields.map(field => ({ ...field, node: undefined })))
				: toLines(fields.map(({ path, type: name }) => [path || '(whole type)', name]))
		);
	} else {
		const result = convert(type, dialect, options.to as string, options.name);
		const allWarnings = [...warnings, ...result.warnings];
		if (options.json) {
			io.out(toJson({ output: result.output, warnings: allWarnings }));
		} else {
			io.out(
				typeof result.output === 'string' && options.to !== 'avro'
					? `${result.output}\n`
					: toJson(result.output)
			);
			allWarnings.forEach((warning: string) => io.err(`Warning: ${warning}\n`));
		}
		return 0;
	}
	warnings.forEach((warning: string) => io.err(`Warning: ${warning}\n`));
	return 0;
};

/** Show the part of the text around a syntax error, with a marker below it. */
const describeSyntaxError = <T>(text: string, action: () => T): T => {
	try {
		return action();
	} catch (error) {
		if (!(error instanceof TypeParseError)) {
			throw error;
		}
		const start = Math.max(0, error.position - 40);
		const excerpt = text
			.slice(start, error.position + 40)
			.replace(/\s/g, ' ')
			.trimEnd();
		const marker = ' '.repeat(error.position - start);
		throw new Error(`${error.message}\n  ${excerpt}\n  ${marker}^`);
	}
};

/** Run the command line tool and return its exit code. */
export const runCli = (args: Array<string>, io: CliIo): number => {
	try {
		const { values, positionals } = parseArguments(args);
		if (values.help) {
			io.out(HELP);
			return 0;
		}
		const [command, ...rest] = positionals;
		if (command === undefined) {
			io.err(HELP);
			return 2;
		}
		const options: Options = {
			from: checkInputFormat(values.from as string),
			to: values.to,
			file: values.file,
			name: values.name,
			json: Boolean(values.json)
		};
		return runCommand(command, rest, options, io);
	} catch (error) {
		io.err(`${(error as Error).message}\n`);
		if (error instanceof UsageError) {
			io.err('Run json-column-parser --help for help\n');
		}
		return 2;
	}
};
