import { quoteName } from '../core/formatType';
import { getDialect } from '../core/dialects';
import { Dialect, Field, StructType, TypeNode } from '../core/types';
import { findType, parsePath, PathStep } from '../schema/path';

export type UnnestOptions = {
	/** Dialect of the query. Defaults to `hive`. */
	dialect?: Dialect;
	/** Table name, such as `db.orders`. Use an array if a name contains dots. */
	table: string | Array<string>;
	/** Column that has the type. */
	column: string;
	/**
	 * Keep rows whose arrays are empty or null. Their values are null, or the
	 * default value of the type in ClickHouse.
	 */
	keepEmpty?: boolean;
};

/** How to refer to a value that has been reached in the query. */
type Reference = {
	type: TypeNode;
	sql: string;
	/** Trino turns the fields of an unnested row into columns of this table. */
	columnsOf?: string;
};

type Unnested = { key: string; element: Reference; mapValue?: Reference };

class QueryBuilder {
	private readonly joins: Array<string> = [];
	/** Arrays and maps that are already unnested, by path. */
	private readonly unnested: Array<Unnested> = [];
	private readonly quote: '`' | '"';

	constructor(
		private readonly dialect: Dialect,
		private readonly keepEmpty: boolean
	) {
		this.quote = getDialect(dialect).quote;
	}

	build(
		root: TypeNode,
		paths: Array<string>,
		{ table, column }: UnnestOptions
	): string {
		const start = { type: root, sql: `t.${this.name(column)}` };
		const taken = new Set<string>();
		const columns = paths.map((path: string) => {
			const steps = parsePath(path);
			const { sql, columnsOf } = this.resolve(start, steps, path);
			return columnsOf
				? `${columnsOf}.*`
				: `${sql} AS ${this.name(this.columnName(steps, column, taken))}`;
		});

		return [
			`SELECT\n  ${columns.join(',\n  ')}`,
			`FROM ${this.tableName(table)} AS t`,
			...this.joins
		].join('\n');
	}

	private resolve(
		start: Reference,
		steps: Array<PathStep>,
		path: string
	): Reference {
		let current = start;
		let key = '';
		let position = 0;

		for (const step of steps) {
			key += JSON.stringify(step.kind === 'value' ? { kind: 'key' } : step);
			switch (step.kind) {
			case 'field':
				current = this.accessField(current, step);
				break;
			case 'member':
				throw new Error(`Cannot query the union members in "${path}"`);
			default: {
				const unnested = this.unnest(current, key, position++);
				current =
						step.kind === 'value'
							? (unnested.mapValue as Reference)
							: unnested.element;
			}
			}
		}
		return current;
	}

	private accessField(
		{ type, sql, columnsOf }: Reference,
		step: PathStep & { kind: 'field' | 'member' }
	): Reference {
		const { fields } = type as StructType;
		const index =
			step.index ?? fields.findIndex(({ name }) => name === step.name);
		const field = fields[index];
		const result = (code: string) => ({ type: field.type, sql: code });

		if (columnsOf) {
			return result(`${columnsOf}.${this.name(columnNames(fields)[index])}`);
		}
		if (this.dialect === 'clickhouse') {
			const key =
				field.name === undefined ? index + 1 : quoteText(field.name);
			return result(`tupleElement(${sql}, ${key})`);
		}
		if (field.name === undefined) {
			if (this.dialect !== 'trino') {
				throw new Error(
					`Fields without a name can't be queried in ${this.dialect}`
				);
			}
			return result(`${sql}[${index + 1}]`);
		}
		// Without parentheses, DuckDB could read the first part as a table name.
		const base = this.dialect === 'duckdb' ? `(${sql})` : sql;
		return result(`${base}.${this.name(field.name)}`);
	}

	private unnest(
		{ type, sql }: Reference,
		key: string,
		position: number
	): Unnested {
		const existing = this.unnested[position];
		if (existing?.key === key) {
			return existing;
		}
		if (existing) {
			throw new Error(
				'The paths use different arrays or maps side by side, which would ' +
					'combine every element of one with every element of the other. ' +
					'Use separate queries'
			);
		}
		const alias = `e${position + 1}`;
		const unnested =
			type.kind === 'map'
				? { key, ...this.joinMap(sql, alias, type.key, type.value) }
				: {
					key,
					element: this.joinArray(
						sql,
						alias,
						(type as { element: TypeNode }).element
					)
				};
		this.unnested.push(unnested);
		return unnested;
	}

	private joinArray(sql: string, alias: string, type: TypeNode): Reference {
		switch (this.dialect) {
		case 'hive':
		case 'spark':
			this.lateralView(sql, alias, 'item');
			return { type, sql: `${alias}.item` };
		case 'trino': {
			if (type.kind !== 'struct') {
				this.crossJoin(sql, `${alias} (item)`);
				return { type, sql: `${alias}.item` };
			}
			const names = columnNames(type.fields).map(name => this.name(name));
			this.crossJoin(sql, `${alias} (${names.join(', ')})`);
			return { type, sql: alias, columnsOf: alias };
		}
		case 'bigquery':
			this.crossJoin(sql, alias);
			return { type, sql: alias };
		case 'duckdb':
			this.crossJoin(sql, `${alias} (item)`);
			return { type, sql: `${alias}.item` };
		case 'clickhouse':
			this.arrayJoin(`${sql} AS ${alias}`);
			return { type, sql: alias };
		}
	}

	private joinMap(
		sql: string,
		alias: string,
		keyType: TypeNode,
		valueType: TypeNode
	): { element: Reference; mapValue: Reference } {
		const references = (key: string, value: string) => ({
			element: { type: keyType, sql: key },
			mapValue: { type: valueType, sql: value }
		});

		switch (this.dialect) {
		case 'hive':
		case 'spark':
			this.lateralView(sql, alias, 'map_key, map_value');
			return references(`${alias}.map_key`, `${alias}.map_value`);
		case 'trino':
			this.crossJoin(sql, `${alias} (map_key, map_value)`);
			return references(`${alias}.map_key`, `${alias}.map_value`);
		case 'duckdb':
			this.crossJoin(`map_entries(${sql})`, `${alias} (item)`);
			return references(`(${alias}.item)."key"`, `(${alias}.item)."value"`);
		case 'clickhouse':
			this.arrayJoin(
				`mapKeys(${sql}) AS ${alias}_key, mapValues(${sql}) AS ${alias}_value`
			);
			return references(`${alias}_key`, `${alias}_value`);
		case 'bigquery':
			throw new Error('BigQuery has no map type');
		}
	}

	private lateralView(sql: string, alias: string, columns: string): void {
		const outer = this.keepEmpty ? 'OUTER ' : '';
		this.joins.push(
			`LATERAL VIEW ${outer}explode(${sql}) ${alias} AS ${columns}`
		);
	}

	private crossJoin(sql: string, alias: string): void {
		this.joins.push(
			this.keepEmpty
				? `LEFT JOIN UNNEST(${sql}) AS ${alias} ON TRUE`
				: `CROSS JOIN UNNEST(${sql}) AS ${alias}`
		);
	}

	private arrayJoin(content: string): void {
		this.joins.push(`${this.keepEmpty ? 'LEFT ' : ''}ARRAY JOIN ${content}`);
	}

	private columnName(
		steps: Array<PathStep>,
		column: string,
		taken: Set<string>
	): string {
		let name = column;
		for (const step of steps) {
			if (step.kind === 'field') {
				name = step.name || `field${(step.index ?? 0) + 1}`;
			} else if (step.kind !== 'element') {
				name = `${column}_${step.kind}`;
			}
		}
		let unique = name;
		for (let suffix = 2; taken.has(unique.toLowerCase()); suffix++) {
			unique = `${name}_${suffix}`;
		}
		taken.add(unique.toLowerCase());
		return unique;
	}

	private tableName(table: string | Array<string>): string {
		const parts = Array.isArray(table) ? table : table.split('.');
		if (!parts.length || parts.includes('')) {
			throw new Error('The table name is empty or has an empty part');
		}
		return parts.map((part: string) => this.name(part)).join('.');
	}

	private name(name: string): string {
		return quoteName(name, this.quote);
	}
}

/** Column names for the fields of an unnested Trino row. */
const columnNames = (fields: Array<Field>): Array<string> => {
	const taken = new Set<string>();
	return fields.map(({ name }, index: number) => {
		const key = name?.toLowerCase();
		if (!name || !key || taken.has(key)) {
			return `field${index + 1}`;
		}
		taken.add(key);
		return name;
	});
};

const quoteText = (text: string): string =>
	`'${text.replace(/[\\']/g, '\\$&')}'`;

/**
 * Write a query that selects nested values, with one row for each element of
 * the arrays and maps on the way.
 *
 * Several paths may share arrays, as in `items[].id` and `items[].tags[]`.
 * @param path One path or more, in the same syntax as `flatten`
 * @throws Error when a path doesn't exist or can't be queried in the dialect
 */
export const unnestSql = (
	type: TypeNode,
	path: string | Array<string>,
	options: UnnestOptions
): string => {
	const { dialect = 'hive', keepEmpty = false } = options;
	const paths = Array.isArray(path) ? path : [path];
	if (!paths.length) {
		throw new Error('Pass at least one path');
	}
	for (const item of paths) {
		if (!findType(type, item)) {
			throw new Error(`The type has no path "${item}"`);
		}
	}
	return new QueryBuilder(dialect, keepEmpty).build(type, paths, options);
};
