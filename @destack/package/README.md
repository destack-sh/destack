# @destack/package

Describe Destack packages, their declarations, builds and source code.

## Overview

`@destack/package` is Destack's package model, like npm packages with a `destack.json` beside each `package.json`.
You describe a package with its declarations, builds and source code.

1. **Packages**: describe your package in `destack.json`, such as its role and runtimes.
2. **Sandbox**: list what your package may use in `sandbox`, such as the network or the camera.
3. **Declarations**: declare things in your modules, and refer to them with `DeclarationReference`.
4. **Formats**: read the formats a build is stored in, such as `destack.package.manifest`.

For example, this is how you define a kind and read the current package.

```ts
import { defineKind } from "@destack/package";
import { schema } from "@destack/schema";

// define a kind of resource that hosts provision
export const QueueKind = defineKind({
    name: "queue",
    provisioned: { spec: schema.object({ size: schema.number() }) },
});

// read the current package
const { id, name, version } = import.meta.destack.package;
```

## Reference

### Packages

`destack.json` sits beside `package.json`, and `package.json` has the name, version and dependencies as usual.

```json
{
    "$schema": "https://destack.app/schemas/destack.json",
    "id": "package-01a0e95b-c8db-7258-a257-e7661dbc93c3",
    "role": "app",
    "language": "typescript",
    "runtimes": ["browser", "bun"]
}
```

Only `$schema`, `id`, `role` and `language` are required; the other fields extend the build and the runtime.

```ts excerpt src/definition/definition.ts
/** The declarations authored in destack.json. */
const definition = schema.object({
    /** The JSON Schema address of the release that wrote the definition. */
    $schema: SchemaAddress,
    /** The immutable identity assigned when creating this package. */
    id: PackageId,
    /** What the package is: a builtin, a library, an app, a bridge or a host. */
    role: PackageRole,
    /** The language used by the package. */
    language: Language,
    /** The runtimes the package's exports compile for. */
    runtimes: schema.array(Runtime).min(1).exactOptional(),
    /** The modules a host starts beside the bin. */
    entrypoints: schema.array(PackagePath).min(1).exactOptional(),
    /** The packages shared as one instance with the code the package loads, beyond the builtins. */
    singletons: schema.array(DependencyName).min(1).exactOptional(),
    /** What the package's workloads and views always use beyond the bare sandbox. */
    sandbox: Sandbox.exactOptional(),
    /** The declaration constructors the build describes, by name. */
    declarations: DeclarationConstructorMap.exactOptional(),
    /** The kinds the package defines for its dependents' constructors, such as `resource`. */
    kinds: schema.array(DeclarationKindDefinition).exactOptional(),
    /** The functions, tags and constructors receiving the calling module, by export path. */
    stamps: StampMap.exactOptional(),
    /** The extension building dependent packages, such as `./build#viewExtension`. */
    build: FunctionReference.exactOptional(),
    /** The packages whose build extensions compile this package beyond its runtime dependencies. */
    extensions: schema.array(PackageName).min(1).exactOptional(),
    /** How checking treats the package: the findings it accepts. */
    check: CheckSettings.exactOptional(),
    /** How the package's tests run beyond the conventions. */
    test: TestSettings.exactOptional(),
});
```

### Sandbox

A workload gets only the abilities in its sandbox, such as connections to one host.

```json
"sandbox": { "network": { "connect": ["api.github.com"] }, "files": { "access": "read" } }
```

The browser abilities follow Permissions Policy, and the others limit workloads.

| Ability                | What it allows                           |
| ---------------------- | ---------------------------------------- |
| `network: { connect }` | connecting to the listed hosts           |
| `server`               | serving connections on loopback          |
| `files: { access }`    | reading or writing granted directories   |
| `env: { names }`       | reading the listed environment variables |
| `run: { commands }`    | spawning the listed commands             |
| `process`              | running in an unsandboxed Bun process    |
| `camera`               | using the camera                         |
| `microphone`           | using the microphone                     |
| `geolocation`          | reading the location                     |
| `display-capture`      | capturing the screen                     |

`Sandbox.merge` joins sandboxes, `Sandbox.select` narrows one, and `Sandbox.policy` turns one into a Permissions Policy.

```ts
import { Sandbox } from "@destack/package";

declare const definition: Sandbox;
declare const view: Sandbox;

const sandbox = Sandbox.merge(definition, view);
const policy = Sandbox.policy(Sandbox.select(sandbox, ["camera"]));
```

### Declarations

A module declares things by calling constructors, and the build lists them.
Other packages add their own constructors, such as `defineScenario` in `@destack/scenario`.

| Constructor                                          | What it declares                          |
| ---------------------------------------------------- | ----------------------------------------- |
| `defineKind({ name, description })`                  | a kind with a schema for its declarations |
| `defineKind({ name, provisioned: { spec, state } })` | a kind of provisioned resource            |

A `DeclarationReference` points at a declaration by package id and name.
Bindings, permissions and events store declarations this way.

```ts
import { type Declaration, DeclarationReference } from "@destack/package/declare";

declare const QueueKind: Declaration;

const reference = DeclarationReference.of(QueueKind);
const key = DeclarationReference.key(reference); // "package-01a0…/queue"
```

The module transform passes the current package to each constructor, from `import.meta.destack.package`.

| Module                         | Where it installs the transform |
| ------------------------------ | ------------------------------- |
| `@destack/package/bun/preload` | Bun                             |
| `@destack/package/vite`        | Vite and Vitest                 |

### Formats

A build is stored in two [formats](../schema#format), and a reader checks the format before it reads anything else.

| Format                     | Declared as       | What it covers                                                | What another number does                                                                            |
| -------------------------- | ----------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `destack.package.manifest` | `MANIFEST_FORMAT` | a build's manifest                                            | `BuildManifest` refuses it: `format '<tag>' is not supported: this reads '<oldest>' to '<current>'` |
| `destack.package.image`    | `IMAGE_FORMAT`    | an image, which is a build and the builds of its dependencies | `BuildImage` refuses it in the same way                                                             |

## Conventions

### Roles

The role of a package sets how it ships and what it may import, and no package imports the `server` or `provider/` exports of an app or a bridge, or a test kit outside its tests.

| Role      | How it ships                   | What it may import     |
| --------- | ------------------------------ | ---------------------- |
| `builtin` | linked into the runtime        | builtins and libraries |
| `library` | bundled into each dependent    | every package          |
| `app`     | installed into a space         | every package          |
| `bridge`  | installed into a space         | every package          |
| `host`    | a program that runs the engine | every package          |

### Structure

A package's entry points sit at the top of `src/`.

| File         | What it contains            |
| ------------ | --------------------------- |
| `index.ts`   | the model for every runtime |
| `package.ts` | the package value           |

A declaration folder contains one kind of declaration.
The package of that kind sets the conventions for the folder.

| Folder      | What it contains                   | Conventions                                    |
| ----------- | ---------------------------------- | ---------------------------------------------- |
| `object/`   | the object types                   | [`@destack/object`](../object#conventions)     |
| `view/`     | the views and the parts they share | [`@destack/view`](../view#conventions)         |
| `setting/`  | the settings                       | [`@destack/setting`](../setting#conventions)   |
| `stack/`    | the stacks                         | [`@destack/installation`](../installation)     |
| `provider/` | the providers of resource kinds    | [`@destack/resource`](../resource)             |
| `scenario/` | the interactions of its scenarios  | [`@destack/scenario`](../scenario#conventions) |
| `declare/`  | the kinds and other declarations   | `@destack/package`                             |

A role folder contains one side of the package, and its runtime files contain the code for one runtime.

| Folder    | What it contains           | Runtime file        |
| --------- | -------------------------- | ------------------- |
| `client/` | the code for callers       | `client/browser.ts` |
| `device/` | the local copy on a device | `device/browser.ts` |
| `server/` | the code for servers       | `server/bun.ts`     |

Every other folder is an export of the same name, of one of these kinds.

| Kind    | Folders                       | What each contains                 |
| ------- | ----------------------------- | ---------------------------------- |
| domain  | `query/`, `text/`, `shader/`  | one domain of the package          |
| runtime | `bun/`, `browser/`            | the code for one runtime           |
| vendor  | `cloudflare/`, `s3/`          | the code for one vendor            |
| tooling | `error/`, `inspect/`, `test/` | its errors, inspection or test kit |

### Files

Name each file after the one thing it contains, in one singular word, and put its tests and scenarios beside it.

| File                 | What it contains         |
| -------------------- | ------------------------ |
| `panel.tsx`          | `Panel`                  |
| `task.handler.ts`    | the code of `task`       |
| `panel.test.tsx`     | the tests of `Panel`     |
| `panel.scenario.tsx` | the scenarios of `Panel` |
| `index.ts`           | re-exports only          |

### Scripts

A script is one verb in the `scripts` of `package.json`, and its file is `src/<folder>/<verb>.ts`, beside what it writes.

| Script     | What it does                        | Its file                |
| ---------- | ----------------------------------- | ----------------------- |
| `generate` | writes files from a source on disk  | `src/token/generate.ts` |
| `refresh`  | writes files from a page on the web | `src/vendor/refresh.ts` |

### Tests

Test each behavior in the package that implements it.
Write a test only when a mistake in the package's own code can break it.

| What you declare                                | Its test                                                    |
| ----------------------------------------------- | ----------------------------------------------------------- |
| a method, controller or function                | a test beside it                                            |
| a view                                          | one browser scenario per screen, through what a person does |
| an access rule                                  | the scenario of the screen that shows it                    |
| the fields, traits and constraints of an object | none: `@destack/object` tests how they work                 |

### README

A package's README teaches a caller how to use the package, written in the [docs voice](../locale#docs) of `@destack/locale`.
(We have some lints for this: `destack-check readme` checks the order of the sections, the code names and the listings.)

| Section     | What it contains                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| first line  | the `description` of `package.json`                                                                         |
| Overview    | what the package is and what you do with it, a numbered list of its key nouns, and its smallest use         |
| Reference   | one `###` per noun of the Overview, in its order, with one `####` per code concept                          |
| Examples    | one `###` per task, titled verb first, with one listing                                                     |
| Conventions | one `###` per name or file the package asks callers to write, and a Copy subsection where it declares texts |
| Comparison  | one `###` per prior art, titled with its name                                                               |

#### Parts

Each section is made of parts: one or two sentences, then a listing.
Open a section with where the reader meets its noun, and leave the details to the later parts.

- An **Overview** opens with what the package is, like its prior art with the differences, then what you do with it, such as the Overview of [`@destack/object`](../object#overview).
- An **Overview** item is a key noun and what a caller does with it, such as `1. **Queries**: read live rows with …`; tests go in Examples.
- A **Reference** `####` is the exact name of a code concept, such as `#### SmtpClient`.
- A **Comparison** opens with what matches the prior art and the main difference, then maps their names to ours in a table, with a short Difference (empty where nothing differs).
- Note, as always, that a long listing or prose in a listing does not replace a proper explanation; sections or parts that are hard to explain point to a problem in the design of the package.

#### Listings

Pick the form by what you show.

| Content                  | Form                                                         |
| ------------------------ | ------------------------------------------------------------ |
| the smallest use         | one `ts` listing, with `declare` for the values a caller has |
| fields and options       | a `ts excerpt` of the interface or schema                    |
| verbs                    | a `ts excerpt` of the class, object or functions             |
| values and their meaning | a table, with the value in code in the first column          |
| ordered steps            | a numbered list, or a table in order                         |
| wire formats             | an `http` or `text` listing                                  |
| trees                    | a `text` tree                                                |
| commands                 | an `sh` listing                                              |
| a constant               | inline, with its value: `MAX_STREAMS` (1000)                 |
| rules                    | a table of what to write and what to avoid                   |

All `ts` listings in one `##` or `###` section compile as one module: import and declare in the first listing, and use those names in the later ones.

| Section  | Listing                                                                      | Module |
| -------- | ---------------------------------------------------------------------------- | ------ |
| Sessions | `import { Session } from "@destack/tunnel"; declare const session: Session;` | 1      |
| Sessions | `const response = await session.fetch(request);`                             | 1      |
| Streams  | `import { Stream } from "@destack/tunnel";`                                  | 2      |

A `ts excerpt <path>` listing quotes declarations from `<path>` as written, with their doc comments but without bodies or initializers, such as `Declaration` below.
`destack-check readme` fails when a member differs from `<path>`.

```ts excerpt src/declare/declaration.ts
export interface Declaration {
    /** The declaring package, supplied by the module transform. */
    readonly package: PackageVersion;
    /** The package-local declaration name. */
    readonly name: string;
}
```

## Comparison

### npm

`destack.json` adds what npm's `package.json` lacks, and the folders of `src/` set the exports.

| npm            | `@destack/package`           | Difference                      |
| -------------- | ---------------------------- | ------------------------------- |
| `package.json` | `destack.json` beside it     | adds an id, runtimes, a sandbox |
| `exports`      | one export per `src/` folder | set by the folders              |

### Deno permissions

`Sandbox` follows Deno's permissions, declared in the package instead of given as flags.

| Deno                            | `Sandbox`              | Difference               |
| ------------------------------- | ---------------------- | ------------------------ |
| `--allow-net=host`              | `network: { connect }` |                          |
| `--allow-read`, `--allow-write` | `files: { access }`    | only granted directories |
| `--allow-env=NAME`              | `env: { names }`       |                          |
| `--allow-run=cmd`               | `run: { commands }`    |                          |
| none                            | `camera`, `usb`, …     | from Permissions Policy  |
