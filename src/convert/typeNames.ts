import { Dialect } from '../core/types';

/** Dialect-independent names, so that each dialect needs only one table. */
export type CommonName =
	| 'int8' | 'int16' | 'int32' | 'int64' | 'int128' | 'int256'
	| 'uint8' | 'uint16' | 'uint32' | 'uint64' | 'uint128' | 'uint256'
	| 'float32' | 'float64' | 'decimal'
	| 'string' | 'varchar' | 'char'
	| 'boolean' | 'date' | 'time' | 'timestamp' | 'timestamptz'
	| 'binary' | 'uuid' | 'json' | 'enum';

const table = (
	entries: Partial<Record<CommonName, string>>
): ReadonlyMap<string, CommonName> =>
	new Map(
		(Object.entries(entries) as Array<[CommonName, string]>).flatMap(
			([common, names]) =>
				names
					.split(', ')
					.map((name: string): [string, CommonName] => [name, common])
		)
	);

const HIVE_NAMES = {
	int8: 'tinyint',
	int16: 'smallint',
	int32: 'int, integer',
	int64: 'bigint',
	float32: 'float',
	float64: 'double, double precision',
	decimal: 'decimal, dec, numeric',
	string: 'string',
	varchar: 'varchar',
	char: 'char',
	boolean: 'boolean',
	date: 'date',
	timestamp: 'timestamp',
	timestamptz: 'timestamp with local time zone',
	binary: 'binary'
};

/**
 * All names of a type in each dialect. The first one is used for writing.
 * The same name can differ: `int8` has 8 bits in ClickHouse, 8 bytes in DuckDB.
 */
export const TYPE_NAMES: Record<Dialect, ReadonlyMap<string, CommonName>> = {
	hive: table(HIVE_NAMES),
	spark: table({
		...HIVE_NAMES,
		int8: 'tinyint, byte',
		int16: 'smallint, short',
		int64: 'bigint, long',
		float32: 'float, real',
		timestamp: 'timestamp_ntz',
		timestamptz: 'timestamp, timestamp_ltz'
	}),
	trino: table({
		int8: 'tinyint',
		int16: 'smallint',
		int32: 'integer, int',
		int64: 'bigint',
		float32: 'real',
		float64: 'double, double precision',
		decimal: 'decimal, dec, numeric',
		varchar: 'varchar',
		char: 'char',
		boolean: 'boolean',
		date: 'date',
		time: 'time',
		timestamp: 'timestamp',
		timestamptz: 'timestamp with time zone',
		binary: 'varbinary',
		uuid: 'uuid',
		json: 'json'
	}),
	bigquery: table({
		int64: 'int64, int, integer, bigint, smallint, tinyint, byteint',
		float64: 'float64',
		decimal: 'numeric, decimal, bignumeric, bigdecimal',
		varchar: 'string',
		boolean: 'bool, boolean',
		date: 'date',
		time: 'time',
		timestamp: 'datetime',
		timestamptz: 'timestamp',
		binary: 'bytes',
		json: 'json'
	}),
	duckdb: table({
		int8: 'tinyint, int1',
		int16: 'smallint, int2, int16, short',
		int32: 'integer, int, int4, int32, signed',
		int64: 'bigint, int8, int64, long',
		int128: 'hugeint, int128',
		uint8: 'utinyint, uint8',
		uint16: 'usmallint, uint16',
		uint32: 'uinteger, uint32',
		uint64: 'ubigint, uint64',
		uint128: 'uhugeint, uint128',
		float32: 'float, float4, real',
		float64: 'double, float8, double precision',
		decimal: 'decimal, dec, numeric',
		varchar: 'varchar, string, text, char, bpchar',
		boolean: 'boolean, bool, logical',
		date: 'date',
		time: 'time',
		timestamp: 'timestamp, datetime, timestamp_s, timestamp_ms, timestamp_ns',
		timestamptz: 'timestamp with time zone, timestamptz',
		binary: 'blob, bytea, binary, varbinary',
		uuid: 'uuid',
		json: 'json',
		enum: 'enum'
	}),
	clickhouse: table({
		int8: 'int8',
		int16: 'int16',
		int32: 'int32',
		int64: 'int64',
		int128: 'int128',
		int256: 'int256',
		uint8: 'uint8',
		uint16: 'uint16',
		uint32: 'uint32',
		uint64: 'uint64',
		uint128: 'uint128',
		uint256: 'uint256',
		float32: 'float32',
		float64: 'float64',
		decimal: 'decimal, decimal32, decimal64, decimal128, decimal256',
		string: 'string',
		char: 'fixedstring',
		boolean: 'bool',
		date: 'date32, date',
		timestamptz: 'datetime64, datetime',
		uuid: 'uuid',
		json: 'json',
		enum: 'enum8, enum16, enum'
	})
};

/** Precision and scale of a decimal written without parameters. */
export const DEFAULT_DECIMAL: Record<string, [number, number]> = {
	hive: [10, 0],
	spark: [10, 0],
	trino: [38, 0],
	bigquery: [38, 9],
	duckdb: [18, 3],
	clickhouse: [10, 0]
};

/** Fractional second digits: without parameters, and at most. */
export const TIMESTAMP_PRECISION: Record<Dialect, [number, number]> = {
	hive: [9, 9],
	spark: [6, 6],
	trino: [3, 12],
	bigquery: [6, 6],
	duckdb: [6, 6],
	clickhouse: [0, 9]
};
