import { CommonType, toCommonType } from '../convert/commonType';
import { CommonName } from '../convert/typeNames';
import { formatType } from '../core/formatType';
import { Dialect, Field, PrimitiveType, TypeNode } from '../core/types';
import { fieldPath, memberPath } from './path';

export type SchemaChange = {
	/** Where the change is, in the same syntax as `flatten`. */
	path: string;
	change: 'added' | 'removed' | 'type' | 'nullability' | 'order';
	from?: string;
	to?: string;
	/** Whether existing readers or writers can fail or lose data. */
	breaking: boolean;
};

export type DiffOptions = {
	/** Dialect of both types. Defaults to `hive`. */
	dialect?: Dialect;
	/** Override the default rules. Return undefined to keep the default. */
	isBreaking?: (change: SchemaChange) => boolean | undefined;
};

// How many decimal digits the largest value has.
const INTEGER_DIGITS: Partial<Record<CommonName, number>> = {
	int8: 3,
	int16: 5,
	int32: 10,
	int64: 19,
	int128: 39,
	int256: 77,
	uint8: 3,
	uint16: 5,
	uint32: 10,
	uint64: 20,
	uint128: 39,
	uint256: 78
};

const SAFE_TARGETS: Partial<Record<CommonName, string>> = {
	int8: 'int16 int32 int64 int128 int256 float32 float64',
	int16: 'int32 int64 int128 int256 float32 float64',
	int32: 'int64 int128 int256 float64',
	int64: 'int128 int256',
	int128: 'int256',
	uint8: 'uint16 uint32 uint64 uint128 uint256 int16 int32 int64 int128 int256 float32 float64',
	uint16: 'uint32 uint64 uint128 uint256 int32 int64 int128 int256 float32 float64',
	uint32: 'uint64 uint128 uint256 int64 int128 int256 float64',
	uint64: 'uint128 uint256 int128 int256',
	uint128: 'uint256 int256',
	float32: 'float64',
	char: 'varchar string',
	varchar: 'string'
};

class Comparer {
	readonly changes: Array<SchemaChange> = [];

	constructor(
		private readonly dialect: Dialect,
		private readonly isBreaking: DiffOptions['isBreaking']
	) {}

	compare(before: TypeNode, after: TypeNode, path: string): void {
		if (Boolean(before.nullable) !== Boolean(after.nullable)) {
			this.addNullability(path, Boolean(after.nullable));
		}

		if (before.kind === 'primitive' && after.kind === 'primitive') {
			this.comparePrimitives(before, after, path);
		} else if (
			before.kind === 'array' &&
			after.kind === 'array' &&
			before.length === after.length
		) {
			this.compare(before.element, after.element, `${path}[]`);
		} else if (before.kind === 'map' && after.kind === 'map') {
			this.compare(before.key, after.key, `${path}{key}`);
			this.compare(before.value, after.value, `${path}{value}`);
		} else if (before.kind === 'struct' && after.kind === 'struct') {
			this.compareFields(before.fields, after.fields, path, fieldPath, false);
		} else if (before.kind === 'union' && after.kind === 'union') {
			// Readers that know the old members can't read values of a new one.
			this.compareFields(before.members, after.members, path, memberPath, true);
		} else {
			this.addTypeChange(before, after, path, true);
		}
	}

	private compareFields(
		before: Array<Field>,
		after: Array<Field>,
		path: string,
		pathOf: typeof fieldPath,
		addingBreaks: boolean
	): void {
		const beforeKeys = keysOf(before);
		const afterKeys = keysOf(after);
		const afterIndexes = new Map(
			afterKeys.map((key: string, index: number) => [key, index])
		);
		const beforeKeySet = new Set(beforeKeys);

		before.forEach((field: Field, index: number) => {
			const childPath = pathOf(path, field, index);
			const afterIndex = afterIndexes.get(beforeKeys[index]);
			if (afterIndex === undefined) {
				this.add({
					path: childPath,
					change: 'removed',
					from: this.format(field.type),
					breaking: true
				});
				return;
			}
			const match = after[afterIndex];
			if ((field.nullable === false) !== (match.nullable === false)) {
				this.addNullability(childPath, match.nullable !== false);
			}
			this.compare(field.type, match.type, childPath);
		});

		after.forEach((field: Field, index: number) => {
			if (!beforeKeySet.has(afterKeys[index])) {
				this.add({
					path: pathOf(path, field, index),
					change: 'added',
					to: this.format(field.type),
					breaking: addingBreaks || field.nullable === false
				});
			}
		});

		const labels = (fields: Array<Field>, keys: Array<string>, other: Set<string>) =>
			fields
				.map((field: Field, index: number) => pathOf('', field, index))
				.filter((_label: string, index: number) => other.has(keys[index]))
				.join(', ');
		const from = labels(before, beforeKeys, new Set(afterKeys));
		const to = labels(after, afterKeys, beforeKeySet);
		if (from !== to) {
			this.add({ path, change: 'order', from, to, breaking: false });
		}
	}

	private comparePrimitives(
		before: PrimitiveType,
		after: PrimitiveType,
		path: string
	): void {
		const from = toCommonType(before, this.dialect);
		const to = toCommonType(after, this.dialect);
		// Unknown types are compared as written, known ones by their meaning.
		if (JSON.stringify(from ?? before) !== JSON.stringify(to ?? after)) {
			this.addTypeChange(before, after, path, !(from && to && isSafe(from, to)));
		}
	}

	private addTypeChange(
		before: TypeNode,
		after: TypeNode,
		path: string,
		breaking: boolean
	): void {
		this.add({
			path,
			change: 'type',
			from: this.format(before),
			to: this.format(after),
			breaking
		});
	}

	private addNullability(path: string, nullable: boolean): void {
		const [from, to] = nullable
			? ['not null', 'nullable']
			: ['nullable', 'not null'];
		this.add({ path, change: 'nullability', from, to, breaking: !nullable });
	}

	private add(change: SchemaChange): void {
		this.changes.push({
			...change,
			breaking: this.isBreaking?.(change) ?? change.breaking
		});
	}

	private format(type: TypeNode): string {
		return formatType(type, { dialect: this.dialect });
	}
}

/** Whether every value of one type fits in the other without losing data. */
const isSafe = (from: CommonType, to: CommonType): boolean => {
	if (to.name === 'decimal') {
		const [precision, scale] = to.params.map(Number);
		if (from.name === 'decimal') {
			const [oldPrecision, oldScale] = from.params.map(Number);
			return precision - scale >= oldPrecision - oldScale && scale >= oldScale;
		}
		return precision - scale >= (INTEGER_DIGITS[from.name] ?? Infinity);
	}
	if (to.name === 'varchar') {
		return (
			(from.name === 'varchar' || from.name === 'char') &&
			Number(to.params[0]) >= Number(from.params[0])
		);
	}
	if (from.name === to.name) {
		return (to.precision ?? -1) >= (from.precision ?? 0);
	}
	return SAFE_TARGETS[from.name]?.split(' ').includes(to.name) ?? false;
};

/** Identify fields by name, then by position among fields with the same name. */
const keysOf = (fields: Array<Field>): Array<string> => {
	const counts = new Map<string | undefined, number>();
	return fields.map(({ name }) => {
		const count = counts.get(name) ?? 0;
		counts.set(name, count + 1);
		return JSON.stringify([name ?? null, count]);
	});
};

/**
 * Compare two versions of a type. Comments are ignored, and a renamed field
 * is reported as one removed and one added field.
 */
export const diff = (
	before: TypeNode,
	after: TypeNode,
	{ dialect = 'hive', isBreaking }: DiffOptions = {}
): Array<SchemaChange> => {
	const comparer = new Comparer(dialect, isBreaking);
	comparer.compare(before, after, '');
	return comparer.changes;
};
