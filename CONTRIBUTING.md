# Contributing

You need Node 20 or later to work on the project.

```shell
npm install
npm test            # tests
npm run test:lint   # code style
npm run test:pack   # installs the built package and tries it
npm run site        # the playground, on your computer
```

## What must not change

Code that works with one 2.x version has to work with all later ones. That includes the exact output of `parser.parseColumns` and `parser.parseColumnType`, even where it's wrong. `test/characterization.test.ts` records it. New behavior goes into new functions or options.

The package has no runtime dependencies. Please keep it that way.

## Where things are

```text
src/
├── core/      type strings to a tree, and back
├── convert/   other dialects, code and schemas
├── schema/    paths, field lists and comparisons
├── query/     SQL
├── data/      values: reading, inferring and mocking
├── cli/       the command
├── action/    the GitHub Action
└── utils/     the original parser, which stays as it is
site/          the playground
```

## Add a dialect

TypeScript and the tests point out most of what's missing after the first step.

1. Add the name to `Dialect` in `src/core/types.ts`, and its syntax to `DIALECTS` in `src/core/dialects.ts`. Most dialects need only a configuration, not new parser code.
2. Map its type names in `src/convert/typeNames.ts`.
3. Decide how it unnests arrays in `src/query/unnestSql.ts`.
4. Add it to `DIALECT_NAMES` in `src/convert/importAny.ts`, the two lists in `site/index.html`, and `TARGETS` in `site/state.ts`.
5. Add tests in `test/core/dialects.test.ts`, and a row and column in the README tables. `test/readme.test.ts` checks those tables.

Use type strings that the engine itself printed as test cases, for example from `DESCRIBE`. Documentation often leaves out quoting, spacing and letter case.

## Pull requests

Write a test that fails without your change. For a bug, start with the type string from the report.
