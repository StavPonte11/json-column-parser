# Changelog

This project follows [semantic versioning](https://semver.org).

## 3.0.0-beta.1

See [MIGRATION.md](MIGRATION.md) for examples of every change.

### Breaking

- `parser.parseColumns` and `parser.parseColumnType` use the new parser. Maps, spaces, uppercase keywords and types such as `decimal(10,2)` now work.
- `parser.parseColumnType` throws for a malformed type instead of returning the text. `parser.parseColumns` adds a `colError` to that column.
- `parser.handleComplicatedColumnType` and `types.SupportedType` are gone.
- Files inside the package can't be imported any more.
- Node 20 or later is needed.

### Added

- An ES module build.
- `parser.parseColumns` and `parser.parseColumnType` accept a `dialect`.
- `JSONType`, `ParsedColumn` and `RawColumn` can be imported directly.
- Trino types with colons, such as `row(a:varchar)`, can be read.

## 2.1.0

Nothing changes for code that works with 2.0.0. `parser.parseColumns` and `parser.parseColumnType` return exactly what they did before.

### Added

- `parseType` and `safeParseType`: a new parser for Hive, Spark, Trino, BigQuery, DuckDB and ClickHouse types. It keeps types such as `decimal(10,2)` and `timestamp(3) with time zone` whole, supports maps and unions, and says where a mistake is.
- `formatType` and `convertType`: write a type, or translate it to another dialect with a list of what gets lost.
- `flatten`, `findType` and `diff`: list nested fields, look one up, and find breaking changes between two versions.
- `toTypeScript`, `toZod`, `toJsonSchema` and `toAvro`, and `fromJsonSchema` and `fromAvro`.
- `inferType` and `mock`: find the type of JSON records, and create test data.
- `unnestSql`: write the query that reads a nested field.
- `parseValue`: read nested values that Trino and Spark print.
- `toPrompt` and `toJson`: a short outline and a compact JSON form of a type.
- The `json-column-parser` command. It needs Node 18.11 or later.
- A GitHub Action that reports breaking schema changes in pull requests.
- A [playground](https://stavponte11.github.io/json-column-parser/) in the browser.

### Changed

- Development dependencies are updated. The package still has no runtime dependencies.

### Known problems

The original functions still have the problems listed in the README. They will use the new parser in 3.0.
