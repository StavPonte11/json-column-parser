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

### Limitations of `parser.parseColumns` and `parser.parseColumnType`

Their output stays the same in all 2.x versions, including these known problems. Use `parseType` to avoid them.

- Maps, and structs containing types such as `decimal(10,2)`, aren't parsed correctly. An array of maps gives wrong output without an error.
- Uppercase keywords aren't recognized, and spaces end up in field names and types.
- Duplicate field names are dropped.
- Malformed types are returned unchanged, without an error.
