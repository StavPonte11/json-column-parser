![npm](https://img.shields.io/npm/v/json-column-parser) ![npm](https://img.shields.io/npm/dw/json-column-parser) ![GitHub](https://img.shields.io/github/license/StavPonte11/json-column-parser) ![npm bundle size](https://img.shields.io/bundlephobia/minzip/json-column-parser)

# json-column-parser
A JSON parser for several big data sources formatted columns.

This package provides the required functionality to process the type of a complex column to a convenient json representation.

### Nested Hive Column Example
```
array<struct<student:struct<name:string,id:string,subjects:array<struct<sub_name:string,sub_id:bigint>>>,supply:struct<
amount:bigint,product:struct<product_id:string,product_name:string,template:struct<code:string,currency:string>>,color:string>>>
```

## Quick Start

### Installation
Install this component with [NPM](https://www.npmjs.com/package/json-column-parser).
```shell
npm install --save json-column-parser
```

### Implementation
```js
import { parser, types } from "json-column-parser";

// Parse one or more columns
// The nestedColumn used is the one from the example 	above
const parsed = parser.parseColumns([
  { name: "test_column", type: nestedColumn, description: "test_description" },
]);

console.dir(parsed[0].colType);
console.dir((parsed[0].colType as types.JSONArray)[0]);
```

### Output

```js
[
  {
    student: { name: 'string', id: 'string', subjects: [Array] },
    supply: { amount: 'bigint', product: [Object], color: 'string' }
  }
]
```

```js
{
  student: { name: 'string', id: 'string', subjects: [ [Object] ] },
  supply: {
    amount: 'bigint',
    product: {
      product_id: 'string',
      product_name: 'string',
      template: [Object]
    },
    color: 'string'
  }
}
```

## Typed parser

`parseType` is a newer parser that handles maps, unions, parameterized types such as `decimal(10,2)`, comments, any letter case and whitespace. It supports the `hive` (default), `spark`, `trino`, `bigquery`, `duckdb` and `clickhouse` dialects.

```js
import { parseType, safeParseType, toJson } from "json-column-parser";

const type = parseType("struct<id:bigint, prices:map<string,decimal(10,2)>>");

type.fields[0];
// { name: 'id', type: { kind: 'primitive', name: 'bigint', params: [] } }

toJson(type);
// { id: 'bigint', prices: { '$map': { key: 'string', value: 'decimal(10,2)' } } }

parseType("STRUCT<id BIGINT NOT NULL COMMENT 'key'>", { dialect: "spark" });
```

Malformed input throws a `TypeParseError` with `position`, `expected` and `found`. Use `safeParseType` to get the error as a value instead:

```js
const result = safeParseType("struct<a:int>>");

if (!result.ok) {
  console.log(result.error.message);
  // Expected end of input but found ">" at position 13
}
```

`toJson` throws if a struct has duplicate field names, because a JavaScript object can't hold both. The tree from `parseType` keeps every field in its original order.

## Playground

[Open the playground](https://stavponte11.github.io/json-column-parser/) to explore, compare and convert types in the browser. Your types aren't sent to a server.

![A nested type shown as layers, with the path and query of the selected field](docs/playground.png)

To run it locally, use `npm run site`.

## Command line

```shell
npx json-column-parser parse 'struct<id:int,tags:array<string>>'
npx json-column-parser flatten 'struct<id:int,tags:array<string>>'
npx json-column-parser convert 'struct<id:int>' --to trino
npx json-column-parser convert --file user.avsc --from avro --to typescript
npx json-column-parser diff old.txt new.txt
```

`diff` exits with code 1 if it finds a breaking change, so you can use it in CI. Errors exit with code 2. Add `--json` for output that scripts can read, or `--help` for all options. The command needs Node 18.3 or later.

## Check pull requests

The GitHub Action in this repository compares schema files in a pull request. It comments with the changes, and fails if any of them are breaking.

```yaml
name: Schemas
on: pull_request

permissions:
  contents: read
  pull-requests: write

jobs:
  schemas:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: StavPonte11/json-column-parser@main
        with:
          files: schemas/**/*.schema
```

Each file contains one type string, or one Avro or JSON Schema document if you set `from: avro` or `from: json-schema`. Set `fail-on-breaking: false` to only report changes. In pull requests from forks, GitHub doesn't allow the comment, so the report is only in the summary of the run.

## Format and convert types

`formatType` writes a tree back as a type string. `convertType` also translates type names to another dialect, and tells you what gets lost.

```js
import { convertType, formatType, parseType } from "json-column-parser";

formatType(parseType("struct<id:int,tags:array<string>>"), { pretty: true });
// struct<
//   id: int,
//   tags: array<string>
// >

convertType("struct<id:bigint,tags:map<string,int>>", { from: "hive", to: "bigquery" });
// {
//   text: 'STRUCT<id INT64, tags ARRAY<STRUCT<key STRING, value INT64>>>',
//   warnings: ['tags: map becomes an array of key and value structs'],
//   type: { ... }
// }
```

Types without a known equivalent are kept as they are, with a warning. Converting a union throws an error if the target dialect has no union type.

## List fields and compare schemas

`flatten` lists every nested field with its path, and `findType` looks one up.

```js
import { diff, findType, flatten, parseType } from "json-column-parser";

const type = parseType("array<struct<student:struct<name:string>,scores:map<string,int>>>");

flatten(type).map(({ path, type }) => `${path} ${type}`);
// ['[].student.name string', '[].scores{key} string', '[].scores{value} int']

findType(type, "[].student.name");
// { kind: 'primitive', name: 'string', params: [] }
```

Paths use `[]` for array elements, `{key}` and `{value}` for maps, `|name` for union members and `#2` for the second field when it has no name. Names with special characters are written in backticks, such as `` `a.b` ``.

`diff` compares two versions of a type.

```js
diff(
  parseType("struct<id:int,price:decimal(10,2)>"),
  parseType("struct<id:bigint,price:string,note:string>")
);
// [
//   { path: 'id', change: 'type', from: 'int', to: 'bigint', breaking: false },
//   { path: 'price', change: 'type', from: 'decimal(10,2)', to: 'string', breaking: true },
//   { path: 'note', change: 'added', to: 'string', breaking: false }
// ]
```

| Change | Breaking by default |
|---|---|
| Removed field, or a renamed one | Yes |
| Added field | Only if it's `NOT NULL` |
| Added union member | Yes |
| Type change | Yes, unless every old value fits, such as `int` to `bigint` |
| Nullable to `NOT NULL` | Yes |
| `NOT NULL` to nullable | No |
| Different field order | No |

Pass `isBreaking` to change these rules. For example, treat field order as breaking if your readers match fields by position:

```js
diff(before, after, {
  isBreaking: ({ change }) => (change === "order" ? true : undefined),
});
```

Pass `dialect` to `flatten` and `diff` if the types aren't Hive types.

## Read nested values printed by an engine

Trino and Spark print nested values as text that isn't JSON. With the type, `parseValue` can read them.

```js
import { parseValue } from "json-column-parser";

parseValue("{id=7, city=Haifa, scores=[1, 2]}", "struct<id:int,city:string,scores:array<int>>");
// { value: { id: 7, city: 'Haifa', scores: [1, 2] }, ambiguous: false }

parseValue("[a, b]", "array<string>");
// { value: ['a', 'b'], ambiguous: true }
```

`ambiguous` means that the text has another possible reading. Engines don't quote strings, so `[a, b]` could also be one string with a comma in it. If you control the query, select the value as JSON instead, for example with `json_format(CAST(x AS JSON))` in Trino.

Pass `format: "spark"` for Spark, which prints structs without field names. The `trino` format should also fit Presto and Athena.

## Write SQL for nested fields

`unnestSql` writes the query that reads a nested field, with one row for each array element on the way.

```js
import { parseType, unnestSql } from "json-column-parser";

const type = parseType("array<struct<student:struct<name:string>,grades:array<int>>>");

unnestSql(type, ["[].student.name", "[].grades[]"], {
  dialect: "trino",
  table: "school.classes",
  column: "data",
});
// SELECT
//   e1.student.name AS name,
//   e2.item AS grades
// FROM school.classes AS t
// CROSS JOIN UNNEST(t.data) AS e1 (student, grades)
// CROSS JOIN UNNEST(e1.grades) AS e2 (item)
```

Rows with empty arrays are left out, as usual in SQL. Pass `keepEmpty: true` to keep them. Two arrays side by side need separate queries, because one query would combine every element of one with every element of the other.

## Generate TypeScript types and Zod schemas

```js
import { parseType, toTypeScript, toZod } from "json-column-parser";

const type = parseType("struct<id:bigint,tags:array<string>>");

toTypeScript(type, { name: "Item" });
// export interface Item {
//   id: string | null;
//   tags: Array<string | null> | null;
// }

toZod(type, { name: "Item" });
// import { z } from 'zod';
//
// export const Item = z.object({
//   id: z.string().regex(/^-?\d+$/).nullable(),
//   tags: z.array(z.string().nullable()).nullable(),
// });
```

Both describe values in JSON form. These options control the output:

- `bigint`: `"string"` (default), `"number"` or `"bigint"`. A JavaScript `number` can't hold every 64-bit integer.
- `decimal`: `"string"` (default) or `"number"`.
- `nullable`: set to `false` to leave out `null` everywhere.
- `dialect`: the dialect of the type. Defaults to `"hive"`.

The Zod output needs Zod 4.

## JSON Schema and Avro

`toJsonSchema` and `toAvro` export a type. `fromJsonSchema` and `fromAvro` import one, in the dialect you choose. All four report what couldn't be kept in `warnings`.

```js
import { formatType, fromAvro, parseType, toJsonSchema } from "json-column-parser";

toJsonSchema(parseType("struct<id:bigint,price:decimal(10,2)>"));
// {
//   schema: { $schema: '...', type: 'object', properties: { ... } },
//   warnings: ['price: a decimal becomes a number without its exact precision']
// }

const { type } = fromAvro(
  { type: "record", name: "User", fields: [{ name: "id", type: ["null", "long"] }] },
  { dialect: "trino" }
);
formatType(type, { dialect: "trino" });
// row(id bigint)
```

Recursive schemas can't be written as a column type, so importing one throws an error. JSON Schema references are followed only within the same schema.

## Infer a type from JSON, or create mock data

`inferType` finds a type that fits all sample records.

```js
import { formatType, inferType, mock, parseType } from "json-column-parser";

const { type, warnings } = inferType([
  { id: 1, tags: ["a"] },
  { id: 2, tags: [], note: "hi" },
]);
formatType(type);
// struct<id:bigint,tags:array<string>,note:string>
```

If a field has different kinds of values, it becomes a string and `warnings` says where. Dates in JSON are strings, so they stay strings.

`mock` creates random rows that fit a type. The same `seed` always gives the same rows.

```js
mock(parseType("struct<id:int,name:string,city:string,tags:array<string>>"), {
  seed: 42,
  rows: 2,
});
// [
//   { id: 44829, name: "Amara", city: "Nairobi", tags: ["lotus grove", "sage haven"] },
//   { id: 50073, name: "Lucas", city: null, tags: [null, "amber grove", null] }
// ]
```

Use `nullRate`, `arrayLength` and `overrides` to control the values:

```js
mock(type, {
  nullRate: 0,
  arrayLength: [1, 5],
  overrides: { id: ({ row }) => row + 1, "tags[]": ["new", "sale"] },
});
```

## Describe a type to a language model

`toPrompt` writes an outline of a type. For wide types, pass only the relevant fields. It always says how many fields were left out.

```js
toPrompt(
  parseType("struct<id:bigint,student:struct<name:string,email:string>,scores:array<int>>"),
  { include: ["id", "student.name"] }
);
// id bigint
// student struct
//   name string
//   ... 1 more field
// ... 1 more field
```

The saving comes from leaving fields out. An outline of a whole type is slightly longer than the type string itself.

### Limitations of `parser.parseColumns` and `parser.parseColumnType`

Their output stays the same in all 2.x versions, including these known problems. Use `parseType` to avoid them.

- Maps, and structs containing types such as `decimal(10,2)`, aren't parsed correctly. An array of maps gives wrong output without an error.
- Uppercase keywords aren't recognized, and spaces end up in field names and types.
- Duplicate field names are dropped.
- Malformed types are returned unchanged, without an error.
