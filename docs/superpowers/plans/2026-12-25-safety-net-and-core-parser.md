# Safety Net and Core Parser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the project safe to change (#17-#20), then add a correct Hive/Spark type parser beside the old one (#21).

**Architecture:** The old pipeline in `src/utils` stays untouched. New code lives in `src/core`: a tokenizer feeds a recursive parser configured by a dialect object, producing a `TypeNode` tree. `toJson` turns that tree into the familiar JSON shape.

**Tech Stack:** TypeScript 5, Jest 30 with Babel, ESLint 8, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-24-schema-toolkit-design.md`

## Global Constraints

- No file in `src/utils` or `common` changes, except lint and type fixes with identical runtime values. Existing exports and output stay identical, including wrong output.
- Zero runtime dependencies.
- Published `lib/...`, `src/...` and `common/...` paths keep resolving. No `exports` map.
- Field order and duplicate names survive parsing.
- Trino, `formatType` and the other toolkit functions are out of scope.
- Nothing is published to npm.

## Review Focus

1. Field named after a keyword (`struct<map:int,comment:string>`): parsed as an ordinary name. Task 4.
2. Unquoted names with spaces, dashes or leading digits, as metastores store them (`struct<first name:string,1-a:int>`): name kept as written. Task 4.
3. `undefined` or other non-string input from JavaScript: `safeParseType` returns an error, never throws. Task 4.
4. Field named `__proto__`: appears as an ordinary own key in `toJson`. Task 5.
5. Commas, brackets and quotes inside a comment: do not affect structure. Task 4.

---

### Task 1: Working tests and characterization (#17, #18)

**Files:** Create `jest.config.js`, `test/characterization.test.ts`. Delete `jest.config.ts`. Modify `package.json`, `test/helper/TestSuits/hive.test.ts`.

- [x] Replace `jest.config.ts` with a `jest.config.js` holding the same five settings. Scripts become `"test": "jest"`, `"test:watch": "jest --watch"`, `"test:lint": "eslint . --ignore-path .gitignore"`; remove `test:env`.
- [x] Run `npm test`. Expected: 40 passed.
- [x] In the three "Invalid" parse tests, assert `() => handleComplicatedColumnType(<that input>)` throws `SyntaxError`.
- [x] Add table-driven characterization tests of the output of `parseColumnType`, one table for correct output and one titled "known wrong in 2.x, do not fix here" with:
  - `array<map<string,int>>` gives `['map<string', 'int>']`
  - `struct<a: string, b: int>` gives `{ a: ' string', ' b': ' int' }`
  - `struct<id:string,id:int>` gives `{ id: 'int' }`
  - `map<string,int>`, `struct<price:decimal(10,2)>`, `STRUCT<a:INT>`, `row(name varchar, age integer)`, `struct<a:int>>` return the input
- [x] Assert `parseColumns` output shape, the `''` default description, and that the original three export names exist.
- [x] Run against unchanged source. Expected: all pass. Commit.

### Task 2: Package contents (#20)

**Files:** Modify `package.json`, `package-lock.json`.

- [x] Add `"files": ["lib", "src", "common"]` (sources stay because source maps point to them). Remove `source-map-support`. Rename `prepublish` to `prepublishOnly`, using `npm run test:lint && npm test` so publishing never rewrites files.
- [x] Run `npm pack --dry-run`. Expected: `lib`, `src`, `common`, README, LICENSE and `package.json` only. Commit.

### Task 3: CI and package smoke test (#19)

**Files:** Create `.github/workflows/ci.yml`, `scripts/smoke-pack.mjs`. Modify `package.json`.

- [x] `scripts/smoke-pack.mjs` packs the project, installs the tarball in a temporary directory, checks `require`, `import` and the deep path `json-column-parser/lib/src/utils/parseColumn.util`, then removes the directory. Script name: `test:pack`.
- [x] CI runs on pushes to `main` and on pull requests with read-only permissions: `npm ci`, lint, `tsc --noEmit`, tests and `test:pack`, on Node 20, 22 and 24.
- [x] Run each command locally. Expected: exit code 0. Commit.

### Task 4: `parseType` and `safeParseType` (#21)

**Files:** Create `src/core/types.ts`, `errors.ts`, `tokenizer.ts`, `dialects.ts`, `parseType.ts`, `test/core/parseType.test.ts`.

**Produces:**
```ts
type Dialect = 'hive' | 'spark';                       // default 'hive'
parseType(input: string, options?: ParseOptions): TypeNode
safeParseType(input: string, options?: ParseOptions): ParseResult
class TypeParseError extends SyntaxError { position: number; expected: string; found: string }
```
`TypeNode` and `Field` are exactly as in the spec.

Decisions:
- Primitive names are lowercased. Integer parameters become numbers; others stay strings.
- Hive requires `:` between name and type; Spark makes it optional. Only Hive has `uniontype`.
- `NOT NULL` sets `nullable: false`; otherwise `nullable` is absent.
- Backticks quote names, with a doubled backtick as the escape.
- Multi-word primitives are an explicit list: `double precision`, `timestamp with [local] time zone`, `interval <unit> [to <unit>]`.
- Maximum nesting is 256 levels. Unknown dialects throw `RangeError`.

- [x] Write failing tests for every node kind, the decisions above, the Review Focus lines, and error positions: `struct<a:int>>` at 13, `struct<a:int` at 12, `struct<a int>` at 12 in Hive (names may contain spaces, so the missing colon is only certain at `>`), `array<>` at 6.
- [x] Implement, then run the tests. Expected: PASS. Commit.

### Task 5: `toJson`, public exports and docs (#21)

**Files:** Create `src/core/toJson.ts`, `test/core/toJson.test.ts`. Modify `src/index.ts`, `README.md`, `test/characterization.test.ts`, `scripts/smoke-pack.mjs`.

**Produces:** `toJson(type: TypeNode): JSONType`

- [x] Write failing tests: every valid subject in `test/testSubjects.ts` gives the same result as the old `parseColumnType`; maps give `{ $map: { key, value } }`; unions give `{ $union: [...] }`; `decimal(10,2)` stays that string; duplicate names throw an error naming the field; `__proto__` is an own key.
- [x] Implement, export the new functions and types from `src/index.ts`, and extend the smoke test to call `parseType`.
- [x] Document the new API and the 2.x limitations in the README.
- [x] Run lint, `tsc --noEmit`, tests and `test:pack`. Confirm `git diff main -- src/utils common` is empty. Commit.
