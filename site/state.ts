import { InputFormat, isDialect } from '../src/convert/importAny';

export const VIEWS = ['explore', 'compare', 'convert'] as const;
export type View = (typeof VIEWS)[number];

export const TARGETS = [
	'hive',
	'spark',
	'trino',
	'bigquery',
	'duckdb',
	'clickhouse',
	'typescript',
	'zod',
	'json-schema',
	'avro'
] as const;
export type Target = (typeof TARGETS)[number];

export type State = {
	view: View;
	from: InputFormat;
	to: Target;
	type: string;
	/** The newer version, for the comparison. */
	after: string;
};

export const EXAMPLE: State = {
	view: 'explore',
	from: 'hive',
	to: 'trino',
	type: `array<struct<
  student:struct<
    name:string,
    id:string,
    subjects:array<struct<
      sub_name:string,
      sub_id:bigint
    >>
  >,
  supply:struct<
    amount:bigint,
    product:struct<
      product_id:string,
      price:decimal(10,2),
      template:struct<code:string,currency:string>
    >,
    labels:map<string,string>
  >
>>`,
	after: `array<struct<
  student:struct<
    name:string,
    id:bigint,
    subjects:array<struct<
      sub_name:string,
      sub_id:bigint
    >>
  >,
  supply:struct<
    amount:bigint,
    product:struct<
      product_id:string,
      price:decimal(12,2),
      template:struct<code:string>,
      in_stock:boolean
    >,
    labels:map<string,string>
  >
>>`
};

/**
 * Keep the state in the part of the address after #. Browsers don't send that
 * part to the server.
 */
export const toHash = (state: State): string => {
	const { after, ...rest } = state;
	const params = new URLSearchParams(rest);
	if (state.view === 'compare') {
		params.set('after', after);
	}
	return `#${params}`;
};

const oneOf = <T extends string>(
	value: string | null,
	allowed: ReadonlyArray<T>,
	fallback: T
): T => (allowed.includes(value as T) ? (value as T) : fallback);

/** Read a shared link. Unknown values fall back to the example. */
export const fromHash = (hash: string): State => {
	const params = new URLSearchParams(hash.replace(/^#/, ''));
	const type = params.get('type');
	if (type === null) {
		return EXAMPLE;
	}
	const from = params.get('from') ?? '';
	return {
		view: oneOf(params.get('view'), VIEWS, EXAMPLE.view),
		from:
			isDialect(from) || from === 'avro' || from === 'json-schema'
				? from
				: EXAMPLE.from,
		to: oneOf(params.get('to'), TARGETS, EXAMPLE.to),
		type,
		after: params.get('after') ?? type
	};
};
