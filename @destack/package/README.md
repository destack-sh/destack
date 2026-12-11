# @destack/package

Describe Destack packages, their declarations, builds and source code.

## Overview

`@destack/package` is the npm package model with Destack extensions.
Every Destack package is an npm package with a `destack.json` beside its `package.json`.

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

`destack.json` sits beside `package.json`, and `package.json` keeps the name, version and dependencies as usual.

```json
{
    "id": "package-01a0e95b-c8db-7258-a257-e7661dbc93c3",
    "role": "app",
    "language": "typescript",
    "runtimes": ["browser", "bun", "workerd"]
}
```

The main fields of `destack.json` are these.

```ts
import type {
    DeclarationConstructorMap,
    DeclarationKindDefinition,
    Expectation,
    Language,
    PackageId,
    Sandbox,
    StampMap,
    TestDatabase,
} from "@destack/package";

interface PackageDefinition {
    /** The fixed identity of the package. */
    id: PackageId;
    /** What the package is: a builtin, a library or an app. */
    role: "builtin" | "library" | "app";
    /** The source language, such as `"typescript"`. */
    language: Language;
    /** The runtimes that its exports compile for. */
    runtimes?: ("browser" | "bun" | "workerd")[];
    /** The abilities its workloads and views always use. */
    sandbox?: Sandbox;
    /** The kinds it defines for its dependents, such as `resource`. */
    kinds?: DeclarationKindDefinition[];
    /** The declaration constructors the build reads, by name. */
    declarations?: DeclarationConstructorMap;
    /** The functions and constructors that receive the calling module, by export path. */
    stamps?: StampMap;
    /** The modules a host starts beside the bin, such as Worker scripts. */
    entrypoints?: string[];
    /** The packages its programs share with the code they load. */
    singletons?: string[];
    /** The build extension for dependent packages, such as `./build#viewExtension`. */
    build?: string;
    /** The packages whose build extensions compile this package. */
    extensions?: string[];
    /** The findings that checks accept. */
    check?: { expect: Expectation[] };
    /** The databases that every test runs against. */
    test?: { databases: TestDatabase[] };
}
```

### Sandbox

A workload gets only the abilities in its sandbox, such as connections to one host.

```json
"sandbox": { "network": { "connect": ["api.github.com"] }, "files": { "access": "read" } }
```

The browser abilities follow Permissions Policy, and the others limit workloads.

| Ability                | What it allows                                        |
| ---------------------- | ----------------------------------------------------- |
| `network: { connect }` | connecting to the listed hosts                        |
| `server`               | serving connections on loopback                       |
| `files: { access }`    | reading or writing granted directories                |
| `env: { names }`       | reading the listed environment variables              |
| `run: { commands }`    | spawning the listed commands                          |
| `process`              | running in a Bun process instead of a workerd isolate |
| `camera`               | using the camera, as in Permissions Policy            |
| `microphone`           | using the microphone, as in Permissions Policy        |
| `geolocation`          | reading the location, as in Permissions Policy        |
| `display-capture`      | capturing the screen, as in Permissions Policy        |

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

The role of a package sets how it ships and what it may import.

| Role      | How it ships                | What it may import                                                                               |
| --------- | --------------------------- | ------------------------------------------------------------------------------------------------ |
| `builtin` | linked into the runtime     | builtins and libraries                                                                           |
| `library` | bundled into each dependent | builtins and libraries                                                                           |
| `app`     | installed into a space      | builtins, libraries, and the `object`, `declare`, `client`, `setting` and `view` exports of apps |

### Structure

Two files at the top of `src/` are the entry points of a package.

| File         | What it holds               |
| ------------ | --------------------------- |
| `index.ts`   | the model for every runtime |
| `package.ts` | the package value           |

A declaration folder holds one kind of declaration.
The package of that kind sets the conventions for the folder.

| Folder      | What it holds                      | Conventions                                    |
| ----------- | ---------------------------------- | ---------------------------------------------- |
| `object/`   | the object types                   | [`@destack/object`](../object#conventions)     |
| `view/`     | the views and the parts they share | [`@destack/view`](../view#conventions)         |
| `setting/`  | the settings                       | [`@destack/setting`](../setting#conventions)   |
| `stack/`    | the stacks                         | [`@destack/installation`](../stack)            |
| `provider/` | the providers of resource kinds    | [`@destack/resource`](../resource)             |
| `scenario/` | the interactions of its scenarios  | [`@destack/scenario`](../scenario#conventions) |
| `declare/`  | the kinds and other declarations   | `@destack/package`                             |

A role folder holds one side of the package, and its runtime files hold the code for one runtime.

| Folder    | What it holds              | Runtime file        |
| --------- | -------------------------- | ------------------- |
| `client/` | the code for callers       | `client/browser.ts` |
| `device/` | the local copy on a device | `device/browser.ts` |
| `server/` | the code for servers       | `server/bun.ts`     |

Every other folder is an export of the same name, of one of these kinds.

| Kind    | Folders                        | What each holds                    |
| ------- | ------------------------------ | ---------------------------------- |
| domain  | `query/`, `text/`, `shader/`   | one domain of the package          |
| runtime | `bun/`, `browser/`, `workerd/` | the code for one runtime           |
| vendor  | `cloudflare/`, `s3/`           | the code for one vendor            |
| tooling | `error/`, `inspect/`, `test/`  | its errors, inspection or test kit |

### Files

Name each file after the one thing it holds, in one singular word, and put its tests and scenarios beside it.

| File                   | What it holds              |
| ---------------------- | -------------------------- |
| `sidebar.tsx`          | `Sidebar`                  |
| `sidebar.test.tsx`     | the tests of `Sidebar`     |
| `sidebar.scenario.tsx` | the scenarios of `Sidebar` |
| `index.ts`             | re-exports only            |

### README

A package's README teaches a caller to use the package in a nicely standardised form

| Section     | What it holds                                                                                                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| first line  | the package's description                                                                                                                                                               |
| Overview    | what the package is beside its prior art, a numbered list of the Reference subsections as the steps a caller takes, verb first, with their code concepts in backticks, its smallest use |
| Reference   | one subsection per item of the Overview list, in its order, with one part per concept                                                                                                   |
| Examples    | one subsection per task, titled verb first, with one listing, ordered like the Reference, when it has some                                                                              |
| Conventions | the names and files the package asks callers to write, and a Copy part linking the copy conventions of [`@destack/locale`](../locale#copy) where it declares texts, when it has some    |
| Comparison  | one subsection per prior art: theirs, ours, the difference, when it has some                                                                                                            |

Each section has one or more parts, and each part follows these rules.

- One or two sentences per part (active voice preferred, natural-ish register, see other READMEs for examples), followed by some sort of listing (code, table, lists, etc.), where a small example before a table helps most.
- Try to avoid using large code listings / prose in code listings to hack around this requirement, just work to factor the explanation properly (and if that is hard, that is backpressure on the package design itself).

## Comparison

### npm

`destack.json` adds what npm's `package.json` lacks, and the folders of `src/` set the exports.

| npm            | `@destack/package`           | Difference                                 |
| -------------- | ---------------------------- | ------------------------------------------ |
| `package.json` | `destack.json` beside it     | Adds an id, runtimes, a sandbox and kinds. |
| `exports`      | one export per `src/` folder | Each folder is an export of the same name. |

### Deno permissions

`Sandbox` follows Deno's permissions, declared in the package instead of given as flags.

| Deno                            | `Sandbox`              | Difference                                |
| ------------------------------- | ---------------------- | ----------------------------------------- |
| `--allow-net=host`              | `network: { connect }` | The same.                                 |
| `--allow-read`, `--allow-write` | `files: { access }`    | Only granted directories.                 |
| `--allow-env=NAME`              | `env: { names }`       | The same.                                 |
| `--allow-run=cmd`               | `run: { commands }`    | The same.                                 |
| none                            | `camera`, `usb`, …     | Browser features from Permissions Policy. |
