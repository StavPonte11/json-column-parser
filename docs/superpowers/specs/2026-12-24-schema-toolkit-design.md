# From column parser to nested-schema toolkit

Status: direction agreed on 2026-12-24. Items marked *(call)* are proposals made while writing this up.

## Why

This is a portfolio side project that should also be able to win real users. Today it turns Hive type
strings into JSON. The bigger problem is that nested schemas are hard to read, compare, query and move
between tools.

**Vision: any nested schema in, one tree, anything useful out.**

```
type strings  ─┐                      ┌─ JSON / JSON Schema / TypeScript / Zod / Avro
Avro           ├─►  one typed tree ──►├─ flattened paths, schema diff
JSON Schema    │                      ├─ SQL that unnests a path, mock data
JSON samples  ─┘                      └─ CLI, playground, GitHub Action, LLM context
```

## Goals

- Parse real Hive, Spark/Delta and Trino/Presto types correctly, with errors that say where and why.
- Stay tiny: zero runtime dependencies, works in browsers and Node.
- Offer something demonstrable: a playground and a breaking-change check.

## Non-goals

- Parsing whole SQL statements.
- Ports to other programming languages.
- Being the most complete dialect converter. `polyglot-sql` already converts types between dialects, but
  its JS SDK unpacks to about 28 MB. Size and schema-specific features are the difference here.

## Compatibility rule

Nothing that works in 2.0.0 may change in any 2.x release.

- `parser.parseColumns`, `parser.parseColumnType`, `parser.handleComplicatedColumnType`, `types` and
  `SupportedDataSources` keep their names, signatures and output, **including known wrong output**.
- Characterization tests record 2.0.0 behaviour before any source file changes.
- New behaviour arrives as new exports, in minor releases.
- Published file paths (`lib/src/...`) stay. An `exports` map would block deep imports, so it waits for v3.
- Moving the old functions onto the new parser happens only in 3.0.0, with a migration guide.

So the parsing bugs are fixed in the new API during 2.x, and in the old functions in 3.0.0.

## Approaches

1. **Patch the existing regex pipeline.** Smallest diff, but commas and colons are split without knowing
   nesting depth, so `map`, `decimal(10,2)` and comments each need special cases. Every patch also risks
   changing existing output.
2. **Wrap an existing SQL parser.** Wide dialect coverage immediately, but adds a large dependency and
   leaves little of the project's own.
3. **New recursive parser beside the old code (chosen).** More work up front, but it is correct by
   construction, stays small, and leaves the old functions untouched.

## Design

### Core

```ts
parseType(input: string, options?: { dialect?: Dialect }): TypeNode   // throws TypeParseError
safeParseType(input, options?): { ok: true; type: TypeNode } | { ok: false; error: TypeParseError }

type TypeNode =
  | { kind: 'primitive'; name: string; params: (string | number)[] }
  | { kind: 'array'; element: TypeNode }
  | { kind: 'map'; key: TypeNode; value: TypeNode }
  | { kind: 'struct'; fields: Field[] }
  | { kind: 'union'; members: TypeNode[] };

type Field = { name?: string; type: TypeNode; comment?: string; nullable?: boolean };
```

- `fields` is an array, so order, duplicate names and unnamed Trino fields survive. *(call)*
- Keywords are case-insensitive; field names keep their original case.
- `TypeParseError` carries `position`, `expected` and `found`.
- Nesting depth is limited, so hostile input gives an error rather than a stack overflow. *(call)*
- Unknown type names parse as primitives, because engines add types often. *(call)*
- A dialect is a small config object (keywords, brackets, field separator), not a separate parser.
- `toJson(type)` returns the familiar shape. A map becomes `{ "$map": { "key": ..., "value": ... } }`, and
  duplicate names throw instead of dropping a field. *(call)*

### Toolkit

Pure functions over `TypeNode`: `formatType`, `flatten`, `diff`, exporters, importers, inference, mock data
and SQL generation. Each is separately importable and tree-shakeable.

`diff` treats removed fields and narrowed types as breaking, and added nullable fields and known safe
widenings (`int` to `bigint`) as not breaking. Rules can be overridden. *(call)*

### Surfaces

The CLI, playground and GitHub Action only call the toolkit; they contain no schema logic. They live
outside the core package so it stays dependency-free. *(call)*

## Testing

- Characterization tests for 2.0.0, run on every change.
- Table-driven cases per dialect, taken from each engine's documentation.
- Property test: `parseType(formatType(tree))` equals `tree`.
- CI also installs the packed tarball and runs a smoke test against it.

## Order

1. **Safety net:** fix `npm test`, characterization tests, CI, package cleanup.
2. **2.1:** core parser, Hive/Spark/Trino, `formatType`, `toJson`.
3. **2.2:** `flatten`, `diff`, CLI, playground.
4. **Later, by interest:** exporters, importers, value parsing, SQL generation, GitHub Action, LLM output.
5. **3.0:** old functions move to the new parser.
