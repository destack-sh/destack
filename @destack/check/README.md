# @destack/check

Lint, format and check Destack packages and their READMEs with one command.

## Overview

`@destack/check` is Destack's toolchain: one fixed configuration of Oxlint, Oxfmt and TypeScript, Destack's lint rules, and the rule book, pinned per project as a development dependency.

1. **Projects**: open a package as a `Project` with its `Toolchain`, then check, fix and configure it.
2. **Tests**: run a package's tests once per input, recorded in a `TestStore` and packed onto CI runners by a `Schedule`.
3. **Rules**: lint with Destack's rules, and add your own with `defineRule`.

For example, this is how you check a package, then run its tests not yet passed.

```ts
import { Project } from "@destack/check";
import { BunEnvironment } from "@destack/environment/bun";

// open the package with the workspace's toolchain
const project = await Project.open("/work/site", BunEnvironment.system);

// check it, and run its tests once the check is clean
const result = await project.check();
export const code = result.diagnostics.length === 0 ? await project.test() : 1;
```

## Reference

### Projects

#### Project

`Project.open(directory, environment)` opens a package with the toolchain the CLI resolved from it.
`Project.check` runs every check and returns one list of findings.

| Verb                      | What it does                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `Project.check(since?)`   | formats, typechecks sources, tests and README listings, and lints, into one list          |
| `Project.fix()`           | writes the generated settings, formats and applies the lints' fixes                       |
| `Project.test(options)`   | runs the package's `TestPlan` files not yet passed over its inputs, Bun then Node targets |
| `Project.inputs(options)` | digests what a test run reads besides its files: packages, lockfile, runtime, options     |
| `Project.configure()`     | writes `tsconfig.json`, `.oxlintrc.json`, `.oxfmtrc.json` and a workspace's `AGENTS.md`   |

#### destack-check

`destack-check <command> [files]` runs in a package directory, on its files or the ones given.

| Command     | What it does                                                   |
| ----------- | -------------------------------------------------------------- |
| `check`     | lints sources and checks Markdown                              |
| `fix`       | applies the safe fixes, then checks                            |
| `format`    | formats the files, `format-check` only reports                 |
| `configure` | writes the tools' settings for the workspace                   |
| `readme`    | typechecks the README's `ts` listings in their own program     |
| `affected`  | lists the packages the changes since a base commit affect      |
| `schedule`  | packs packages' checks and unpassed test files onto CI runners |

### Tests

`Project.test` runs the test files not yet passed over the package's inputs, and a `TestStore` records which passed.

```ts
import { Project, Schedule, TestStore } from "@destack/check";
import { BunEnvironment } from "@destack/environment/bun";

// pack two packages' checks and missing test files onto CI runners
const { system } = BunEnvironment;
const store = await TestStore.open(system);
export const schedule = await Schedule.of("/work", ["@destack/db", "@destack/sync"], store, system);
export const inputs = await (await Project.open("/work/@destack/db", system)).inputs({});
```

`TestStore.open` keeps records in each package's `node_modules/.cache/destack/test`, and in a shared S3 bucket when CI sets its variables.

| Verb                                                    | What it does                                                 |
| ------------------------------------------------------- | ------------------------------------------------------------ |
| `TestStore.passed(directory, name, inputs)`             | lists the package's test files that passed over the inputs   |
| `TestStore.pass(directory, name, inputs, durations)`    | records a run's passed files and how long each took          |
| `TestStore.durations(name)`                             | reads each file's duration from the package's newest records |
| `TestStore.check(name, milliseconds)`, `.checked(name)` | records and reads how long the package's check took          |

### Rules

`defineRule` declares a lint rule, and a host passes its rules to `checkPackage` as a plugin.

```ts
import { checkPackage, defineRule, Toolchain } from "@destack/check";
import { BunEnvironment } from "@destack/environment/bun";

// refuse debugger statements
const noDebugger = defineRule({
    create: (context) => ({
        DebuggerStatement: (node) => context.report({ node, message: "debugger is forbidden" }),
    }),
});

// check a package with the rule
await checkPackage({
    directory: "/work/site",
    toolchain: Toolchain.workspace(),
    environment: BunEnvironment.system,
    plugins: [{ name: "site", specifier: "/work/rules.ts", rules: { "no-debugger": noDebugger } }],
});
```

Every rule is an error, beside Oxlint's own rules.

| Rule                      | What it requires                                                                |
| ------------------------- | ------------------------------------------------------------------------------- |
| `boolean-prefix`          | question-shaped names for booleans, such as `isOpen`                            |
| `branch-comment-position` | each if and else case's comment before the case                                 |
| `comment-style`           | short lowercase line comments                                                   |
| `deterministic-handler`   | no clock, randomness or network in handlers and workflows                       |
| `error-message-style`     | lowercase error messages without a final period                                 |
| `exact-optional`          | schema properties that may be absent to refuse an explicit `undefined`          |
| `jsdoc-sentence`          | documentation comments as sentences, right above their subject                  |
| `method-signature-style`  | function members of interfaces as properties                                    |
| `no-class-name`           | StyleX instead of class names                                                   |
| `no-import-alias`         | no renamed imports                                                              |
| `no-content-properties`   | ui components taking content in children as parts, never in properties          |
| `no-index-logic`          | index modules with re-exports only                                              |
| `no-inline-config`        | no comments changing rules, except reasoned next-line suppressions              |
| `no-ambient-effect`       | host effects only in the environment's host modules                             |
| `no-manifest-import`      | no package manifests read from source                                           |
| `no-missing-translations` | each message in every language the package has a catalog of, with its variables |
| `no-overload-cast`        | an implementation returning what its overloads return                           |
| `no-partial-assertions`   | tests asserting complete values                                                 |
| `no-test-timeout`         | tests taking timeouts from their tier alone                                     |
| `no-universe-publish`     | publishing to the universe from builtin packages only                           |
| `no-unused-translations`  | no translation of a message the package no longer has                           |
| `no-system-environment`   | system effects only in entrypoints and the environment package                  |
| `padding-before-return`   | a blank line before a final return                                              |
| `package-layout`          | only imports the package layout allows                                          |
| `prevent-abbreviations`   | whole words in declared names                                                   |
| `require-block-comment`   | a comment at the start of each block of a longer function                       |
| `require-jsdoc`           | documentation on declarations, members and fields                               |
| `require-render-element`  | a part drawn by `renderElement`                                                 |
| `style-attribute`         | StyleX styles passed as `xstyle`, inline styles as `style`                      |
| `style-focus`             | focus rings drawn with the theme's shared focus style                           |
| `style-hover`             | hover styles only where the pointer hovers                                      |
| `style-motion`            | transitions and animations with a curve                                         |
| `style-shorthand`         | one value per longhand property                                                 |
| `style-tokens`            | styles from the theme's tokens                                                  |
| `style-xstyle-last`       | a caller's `xstyle` merged after a component's styles                           |
| `valid-package-handle`    | one package handle, default-exported from `src/package.ts`                      |

Markdown files have their own rules.

| Markdown rule           | What it requires                                                    |
| ----------------------- | ------------------------------------------------------------------- |
| `one-sentence-per-line` | one sentence per line                                               |
| `single-title`          | one title                                                           |
| `heading-increment`     | headings one level apart                                            |
| `fenced-code-language`  | a language on every code block                                      |
| `readme-description`    | a README's first line equal to its package's description            |
| `readme-structure`      | a README's sections and parts in the standard's order and shape     |
| `readme-name`           | each code name in a README's prose resolving to an export or global |

## Examples

### Accept a finding

An expectation names its files, rules and reason.

```json
{
    "check": {
        "expect": [
            {
                "files": ["src/browser/devtools.ts"],
                "rules": ["eslint/no-console"],
                "reason": "the devtools exporter writes telemetry to the browser console"
            }
        ]
    }
}
```

### Add a lint rule

A host passes its own rules as a plugin.

```ts
import { checkPackage, defineRule, Toolchain } from "@destack/check";
import { BunEnvironment } from "@destack/environment/bun";

// refuse debugger statements
const noDebugger = defineRule({
    create: (context) => ({
        DebuggerStatement: (node) => context.report({ node, message: "debugger is forbidden" }),
    }),
});

// check a package with the rule
await checkPackage({
    directory: "/work/site",
    toolchain: Toolchain.workspace(),
    environment: BunEnvironment.system,
    plugins: [{ name: "site", specifier: "/work/rules.ts", rules: { "no-debugger": noDebugger } }],
});
```

`check.expect` in `destack.json` accepts named rules in named files with a reason, and an entry that matches nothing fails.

```json
{
    "check": {
        "expect": [
            {
                "files": ["src/browser/devtools.ts"],
                "rules": ["eslint/no-console"],
                "reason": "the devtools exporter writes telemetry to the browser console"
            }
        ]
    }
}
```

## Comparison

### Oxlint

Rules, plugins and fixes follow Oxlint, which `check` runs.

| Oxlint                       | `@destack/check`  | Difference                                                   |
| ---------------------------- | ----------------- | ------------------------------------------------------------ |
| `.oxlintrc.json` per project | one configuration | Packages can't override rules.                               |
| `// oxlint-disable`          | `check.expect`    | Accepts a finding with a reason, and fails once it is stale. |
| JavaScript and TypeScript    | also Markdown     | READMEs get their own rules and typechecks.                  |
