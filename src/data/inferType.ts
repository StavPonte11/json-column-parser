import {
	finishImport,
	ImportOptions,
	ImportResult,
	primitive
} from '../convert/importType';
import { TypeNode } from '../core/types';
import { childPath, fieldPath, withPath } from '../schema/path';

const MAX_DEPTH = 256;

/** Everything seen so far at one place of the samples. */
class Shape {
	/** Kinds in order of appearance, without null. */
	private readonly kinds = new Set<string>();
	private isInteger = true;
	private fitsBigint = true;
	private element?: Shape;
	private readonly fields = new Map<string, Shape>();

	add(value: unknown, path: string, depth: number): void {
		if (depth > MAX_DEPTH) {
			throw new Error(`Samples may have at most ${MAX_DEPTH} nested levels`);
		}
		if (value === null || value === undefined) {
			return;
		}
		// JSON.stringify calls this method too, for example to write dates as text.
		const { toJSON } = value as { toJSON?: unknown };
		if (typeof value === 'object' && typeof toJSON === 'function') {
			this.add(toJSON.call(value), path, depth + 1);
			return;
		}
		if (Array.isArray(value)) {
			this.kinds.add('array');
			this.element ??= new Shape();
			for (const item of value) {
				this.element.add(item, childPath(path, 'element'), depth + 1);
			}
			return;
		}

		switch (typeof value) {
		case 'object':
			this.kinds.add('object');
			Object.entries(value).forEach(([name, child], index) => {
				let shape = this.fields.get(name);
				if (!shape) {
					shape = new Shape();
					this.fields.set(name, shape);
				}
				shape.add(child, fieldPath(path, { name }, index), depth + 1);
			});
			break;
		case 'number':
			this.kinds.add('number');
			// Larger numbers have already lost digits, so they aren't exact integers.
			this.isInteger &&= Number.isSafeInteger(value);
			break;
		case 'bigint':
			this.kinds.add('number');
			this.fitsBigint &&= BigInt.asIntN(64, value) === value;
			break;
		case 'string':
		case 'boolean':
			this.kinds.add(typeof value);
			break;
		default:
			throw new Error(
				withPath(path, `${typeof value} values are not supported`)
			);
		}
	}

	toType(path: string, warnings: Array<string>): TypeNode {
		const kinds = [...this.kinds];
		if (kinds.length !== 1) {
			const reason = kinds.length
				? `found ${kinds.slice(0, -1).join(', ')} and ${kinds[kinds.length - 1]}`
				: 'no values found';
			warnings.push(withPath(path, `${reason}, so string is used`));
			return primitive('varchar');
		}

		switch (kinds[0]) {
		case 'object':
			return {
				kind: 'struct',
				fields: [...this.fields].map(([name, shape], index) => ({
					name,
					type: shape.toType(fieldPath(path, { name }, index), warnings)
				}))
			};
		case 'array':
			return {
				kind: 'array',
				element: (this.element as Shape).toType(
					childPath(path, 'element'),
					warnings
				)
			};
		case 'number':
			if (!this.isInteger) {
				return primitive('double');
			}
			return primitive(this.fitsBigint ? 'bigint' : 'hugeint');
		case 'boolean':
			return primitive('boolean');
		default:
			return primitive('varchar');
		}
	}
}

/**
 * Find a type that fits all sample values, such as parsed JSON records.
 * Fields that are missing from some records are included.
 * @throws Error when a sample contains a value that JSON doesn't have
 */
export const inferType = (
	samples: ReadonlyArray<unknown>,
	options: ImportOptions = {}
): ImportResult => {
	const shape = new Shape();
	for (const sample of samples) {
		shape.add(sample, '', 0);
	}
	const warnings: Array<string> = [];
	return finishImport(shape.toType('', warnings), warnings, options);
};
