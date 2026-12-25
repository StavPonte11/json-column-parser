# Moving from 2.x to 3.0

Version 3.0 changes `parser.parseColumns` and `parser.parseColumnType`. They now use the same parser as `parseType`. Everything that was added in 2.1 works as before.

If your types are simple, lowercase and valid, you probably don't have to change anything.

## Malformed types are errors

In 2.x, a type that couldn't be read was returned as it was. You couldn't tell it from a simple type such as `string`.

`parseColumnType` now throws a `TypeParseError` with the position of the mistake:

```js
// 2.x
parser.parseColumnType("struct<a:int"); // 'struct<a:int'

// 3.0
parser.parseColumnType("struct<a:int"); // throws: Expected ">" but found end of input at position 12
```

`parseColumns` doesn't throw for a type it can't read, so one bad column doesn't stop the others. That column keeps its text and gets a `colError`:

```js
parser.parseColumns([{ name: "a", type: "struct<a:int" }]);
// [{
//   colName: 'a',
//   colType: 'struct<a:int',
//   colDescription: '',
//   colError: 'Expected ">" but found end of input at position 12'
// }]
```

To get the old behavior of `parseColumnType`, catch the error and use the text.

## Changed output

| Type | 2.x | 3.0 |
|---|---|---|
| `map<string,int>` | `"map<string,int>"` | `{"$map":{"key":"string","value":"int"}}` |
| `array<map<string,int>>` | `["map<string","int>"]` | `[{"$map":{"key":"string","value":"int"}}]` |
| `struct<price:decimal(10,2)>` | `"struct<price:decimal(10,2)>"` | `{"price":"decimal(10,2)"}` |
| `struct<a: string, b: int>` | `{"a":" string"," b":" int"}` | `{"a":"string","b":"int"}` |
| `STRUCT<a:INT>` | `"STRUCT<a:INT>"` | `{"a":"int"}` |
| `STRING` | `"STRING"` | `"string"` |
| `decimal(10, 2)` | `"decimal(10, 2)"` | `"decimal(10,2)"` |
| `row(name varchar, age integer)` | `"row(name varchar, age integer)"` | `{"name":"varchar","age":"integer"}` |
| `array(decimal(10, 2))` | `["decimal(10"," 2)"]` | `["decimal(10,2)"]` |
| `struct<>` | `"struct<>"` | `{}` |
| `uniontype<int,string>` | `"uniontype<int,string>"` | `{"$union":["int","string"]}` |
| `struct<id:string,id:int>` | `{"id":"int"}` | Error |
| `row(integer, varchar)` | `"row(integer, varchar)"` | Error |
| `struct<a:int>>` | `"struct<a:int>>"` | Error |
| `array<row(a:int)>` | `[{"a":"int"}]` | Error |

The result is a plain object, which can't hold two fields with one name or fields without a name. Use `parseType` for such types. It also keeps the original order of fields with names such as `1`, which JavaScript objects list first.

## Dialects

Types that start with `array(`, `map(` or `row(` are read as Trino types, and all others as Hive types. For other engines, pass the dialect:

```js
parser.parseColumnType("STRUCT<id INT64>", { dialect: "bigquery" });
parser.parseColumns(columns, { dialect: "clickhouse" });
```

You no longer have to rewrite Trino types before parsing them. If you replace the spaces in `row(a varchar)` with colons, that still works for simple types, but it breaks types such as `timestamp(3) with time zone`. Remove the replacement.

## Imports

- `import` now loads an ES module. `require` works as before.
- Files inside the package can't be imported any more. Import from `json-column-parser` instead:

  ```diff
  -import type { JSONType } from "json-column-parser/lib/common/types/type.common";
  +import type { JSONType } from "json-column-parser";
  ```

  The path in this example still works in 3.x, because existing projects use it.
- `parser.handleComplicatedColumnType` is gone. Use `parser.parseColumnType`, which now throws in the same cases.
- The type `types.SupportedType` is gone.
- Node 20 or later is needed.
