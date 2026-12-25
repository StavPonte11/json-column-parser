import { toCommonType } from '../convert/commonType';
import { CodeOptions, enumValues } from '../convert/generateCode';
import { Field, PrimitiveType, TypeNode } from '../core/types';
import { flatten } from '../schema/flatten';
import { childPath, fieldPath, memberPath } from '../schema/path';
import { Random } from './random';

export type MockContext = {
	/** Index of the row, starting at 0. */
	row: number;
	/** Seeded replacement for `Math.random`. */
	random: () => number;
};

export type MockOptions = Pick<CodeOptions, 'dialect' | 'bigint' | 'decimal'> & {
	/** Number of rows. Defaults to 10. */
	rows?: number;
	/** The same seed gives the same rows. Defaults to 1. */
	seed?: number;
	/** How often a nullable value is null, from 0 to 1. Defaults to 0.1. */
	nullRate?: number;
	/** Smallest and largest size of arrays and maps. Defaults to [0, 3]. */
	arrayLength?: [number, number];
	/** Values to pick from, or a function, by path as in `flatten`. */
	overrides?: Record<
		string,
		ReadonlyArray<unknown> | ((context: MockContext) => unknown)
	>;
};

const WORDS =
	'amber birch cedar delta ember fjord grove haven iris juniper kite lotus maple north olive pine quartz river sage tidal umber violet willow yarrow zephyr'.split(
		' '
	);
const PEOPLE = ['Noa', 'Dana', 'Omar', 'Mei', 'Lucas', 'Amara', 'Yael', 'Ivan'];
const CITIES = ['Haifa', 'Lisbon', 'Osaka', 'Nairobi', 'Toronto', 'Lima'];
const COUNTRIES = ['IL', 'PT', 'JP', 'KE', 'CA', 'PE'];

/** Choose text that suits the field name. */
const realisticText = (path: string, random: Random): string => {
	// The last name in the path, so that lists use the name of their field.
	const [name] = path.toLowerCase().match(/[^.|]*$/) ?? [''];
	if (/e_?mail/.test(name)) {
		return `${random.pick(PEOPLE).toLowerCase()}${random.integer(1, 99)}@example.com`;
	}
	if (/url|link|website/.test(name)) {
		return `https://example.com/${random.pick(WORDS)}`;
	}
	if (/phone/.test(name)) {
		return `+1555${random.digits(7)}`;
	}
	if (/city/.test(name)) {
		return random.pick(CITIES);
	}
	if (/country/.test(name)) {
		return random.pick(COUNTRIES);
	}
	if (/name/.test(name)) {
		return random.pick(PEOPLE);
	}
	return `${random.pick(WORDS)} ${random.pick(WORDS)}`;
};

/** Largest value of each integer type. Smaller than allowed for large types. */
const MAX_INTEGERS: Record<string, number> = {
	int8: 127,
	int16: 32767,
	int32: 100000,
	int64: 1e12,
	int128: 1e15,
	int256: 1e15,
	uint8: 255,
	uint16: 65535,
	uint32: 100000,
	uint64: 1e12,
	uint128: 1e15,
	uint256: 1e15
};

const START = Date.UTC(2020, 0, 1);
const RANGE = Date.UTC(2026, 0, 1) - START;

class Mocker {
	private row = 0;
	private readonly random: Random;
	private readonly nullRate: number;
	private readonly arrayLength: [number, number];

	constructor(private readonly options: MockOptions) {
		this.random = new Random(options.seed ?? 1);
		this.nullRate = options.nullRate ?? 0.1;
		this.arrayLength = options.arrayLength ?? [0, 3];
	}

	createRow(type: TypeNode, row: number): unknown {
		this.row = row;
		return this.create(type, '', true);
	}

	private create(type: TypeNode, path: string, required: boolean): unknown {
		const { overrides = {}, dialect } = this.options;
		if (Object.prototype.hasOwnProperty.call(overrides, path)) {
			const override = overrides[path];
			return typeof override === 'function'
				? override({ row: this.row, random: () => this.random.next() })
				: this.random.pick(override);
		}
		const nullable =
			dialect === 'clickhouse' ? type.nullable === true : !required;
		if (nullable && this.random.next() < this.nullRate) {
			return null;
		}

		switch (type.kind) {
		case 'primitive':
			return this.createPrimitive(type, path);
		case 'array': {
			const length = type.length ?? this.random.integer(...this.arrayLength);
			return Array.from({ length }, () =>
				this.create(type.element, childPath(path, 'element'), false)
			);
		}
		case 'map': {
			const length = this.random.integer(...this.arrayLength);
			return Object.fromEntries(
				Array.from({ length }, () => [
					String(this.create(type.key, childPath(path, 'key'), true)),
					this.create(type.value, childPath(path, 'value'), false)
				])
			);
		}
		case 'union': {
			const index = this.random.integer(0, type.members.length - 1);
			const member = type.members[index];
			return this.create(member.type, memberPath(path, member, index), true);
		}
		case 'struct':
			return this.createStruct(type.fields, path);
		}
	}

	private createStruct(fields: Array<Field>, path: string): unknown {
		const values = fields.map((field: Field, index: number) =>
			this.create(
				field.type,
				fieldPath(path, field, index),
				field.nullable === false
			)
		);
		return fields.some(({ name }) => name === undefined)
			? values
			: Object.fromEntries(
				fields.map(({ name }, index: number) => [name, values[index]])
			);
	}

	private createPrimitive(type: PrimitiveType, path: string): unknown {
		const { dialect = 'hive', bigint = 'string', decimal = 'string' } =
			this.options;
		const { random } = this;
		const common = toCommonType(type, dialect);
		const name = common?.name ?? 'string';
		const [size = 0, scale = 0] = (common?.params ?? []).map(Number);

		if (name in MAX_INTEGERS) {
			const value = random.integer(0, MAX_INTEGERS[name]);
			if (!/64|128|256/.test(name) || bigint === 'number') {
				return value;
			}
			return bigint === 'bigint' ? BigInt(value) : String(value);
		}

		switch (name) {
		case 'decimal': {
			// Fewer digits than allowed keep the numbers readable.
			const digits = random.integer(1, Math.min(6, Math.max(1, size - scale)));
			const whole = size > scale ? Number(random.digits(digits)) : 0;
			const text = scale ? `${whole}.${random.digits(scale)}` : String(whole);
			return decimal === 'number' ? Number(text) : text;
		}
		case 'float32':
		case 'float64':
			return Math.round(random.next() * 1e5) / 100;
		case 'boolean':
			return random.next() < 0.5;
		case 'date':
			return this.createDate().slice(0, 10);
		case 'time':
			return this.createDate().slice(11, 19);
		case 'timestamp':
			return this.createDate().slice(0, 19).replace('T', ' ');
		case 'timestamptz':
			return this.createDate();
		case 'uuid':
			return this.createUuid();
		case 'binary':
			// Eight hexadecimal digits are also valid Base64.
			return this.createUuid().slice(0, 8);
		case 'enum': {
			const values = enumValues(type, dialect);
			return values.length ? random.pick(values) : random.pick(WORDS);
		}
		case 'json':
			return { [random.pick(WORDS)]: random.integer(0, 100) };
		default: {
			const text = realisticText(path, random);
			return size > 0 ? text.slice(0, size) : text;
		}
		}
	}

	private createDate(): string {
		const seconds = Math.floor((this.random.next() * RANGE) / 1000);
		return new Date(START + seconds * 1000).toISOString();
	}

	private createUuid(): string {
		const hex = (count: number) =>
			Array.from({ length: count }, () =>
				this.random.integer(0, 15).toString(16)
			).join('');
		const variant = this.random.pick(['8', '9', 'a', 'b']);
		return `${hex(8)}-${hex(4)}-4${hex(3)}-${variant}${hex(3)}-${hex(12)}`;
	}
}

const checkOptions = (type: TypeNode, options: MockOptions): void => {
	const { rows = 10, nullRate = 0, arrayLength = [0, 0], overrides } = options;
	const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0;

	if (!isCount(rows)) {
		throw new RangeError('rows must be a whole number of at least 0');
	}
	if (!(nullRate >= 0 && nullRate <= 1)) {
		throw new RangeError('nullRate must be from 0 to 1');
	}
	if (!arrayLength.every(isCount) || arrayLength[0] > arrayLength[1]) {
		throw new RangeError('arrayLength must be [smallest, largest]');
	}
	if (overrides) {
		const { dialect } = options;
		const paths = new Set(
			flatten(type, { dialect, includeParents: true }).map(({ path }) => path)
		);
		for (const [path, override] of Object.entries(overrides)) {
			if (!paths.has(path)) {
				throw new Error(`The type has no path "${path}" to override`);
			}
			if (typeof override !== 'function' && !override.length) {
				throw new Error(`The override for "${path}" has no values`);
			}
		}
	}
};

/** Create random rows in JSON form that fit a type. */
export const mock = (
	type: TypeNode,
	options: MockOptions = {}
): Array<unknown> => {
	checkOptions(type, options);
	const mocker = new Mocker(options);
	return Array.from({ length: options.rows ?? 10 }, (_value, row: number) =>
		mocker.createRow(type, row)
	);
};
