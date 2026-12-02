# @destack/package

Describe Destack packages, their declarations, builds and source code.

## Overview

`@destack/package` is npm's package model extended for Destack: a `destack.json` beside `package.json`, declarations read back from modules, and builds addressed by digest.

You describe a package and what it may use:

- `PackageDefinition`: a package's `destack.json`, with its id, role, runtimes, sandbox and kinds.
- `Sandbox`: the abilities a package's workloads and views use, such as the network or the camera.

Modules declare things:

- `Kind`: a kind of declaration your package defines for others, declared with `defineKind`.
- `Scenario`: a declaration in a state, or the steps it takes and the checks after them.
- `Interaction`: the steps and observations of one kind of world.

Builds are stored by digest:

- `PackageManifest`: one build's files, outputs, requirements and interface.
- `BuildImage`: a root build and the build of each package it runs with.
- `BuildReader`: a build opened by its manifest, every file checked against its digest.

Define a kind, and read the calling package's version inside a module:

```ts
import { defineKind } from "@destack/package";
import type {} from "@destack/package/import-meta";
import { schema } from "@destack/schema";

// define a kind of resource that hosts provision
export const QueueKind = defineKind({
    name: "queue",
    provisioned: { spec: schema.object({ size: schema.number() }) },
});

// read the package this module belongs to
const { id, name, version } = import.meta.destack.package;
```

## Reference

### PackageDefinition

`destack.json` sits beside the regular `package.json` (which keeps the name, version, dependencies, etc. as usual).

| Field                 | What it is                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| `id`                  | the package's identity, fixed when it is created                                                     |
| `role`                | `"app"`, `"library"` or `"builtin"`                                                                  |
| `language`            | the source language, such as `"typescript"`                                                          |
| `runtimes`            | the runtimes its exports compile for: `browser`, `bun`, `workerd`                                    |
| `sandbox`             | the abilities its workloads and views always use                                                     |
| `kinds`               | the kinds it defines for its dependents                                                              |
| `declarations`        | the declaration constructors the build describes, by name                                            |
| `entrypoints`         | the modules a host starts beside the bin, such as Worker scripts                                     |
| `shares`              | the packages its programs share with the code they load                                              |
| `build`, `extensions` | the build extension it gives dependents, such as `./build#viewExtension`, and the ones that build it |

### Sandbox

A workload gets only the abilities its sandbox lists.

| Ability                                                     | What it allows                                              |
| ----------------------------------------------------------- | ----------------------------------------------------------- |
| `network: { connect }`                                      | connections to the listed hosts                             |
| `server`                                                    | serving connections on loopback                             |
| `files: { access }`                                         | reading or writing the directories a person grants          |
| `env: { names }`                                            | reading the listed environment variables                    |
| `run: { commands }`                                         | spawning the listed commands                                |
| `process`                                                   | running in a Bun process instead of a workerd isolate       |
| `camera`, `microphone`, `geolocation`, `display-capture`, … | the browser features of the same name in Permissions Policy |

`Sandbox.merge` joins sandboxes, `Sandbox.select` keeps some abilities, and `Sandbox.policy` writes the Permissions Policy.

### Declarations

A module declares things by calling constructors, and the build lists them.

| Constructor                                               | What it declares                                        |
| --------------------------------------------------------- | ------------------------------------------------------- |
| `defineKind({ name, description })`                       | a kind whose declarations are described by a schema     |
| `defineKind({ name, provisioned: { spec, state } })`      | a kind of resource that providers provision             |
| `defineScenario({ of, name, from, render, when, then })`  | a declaration at a point, or its steps and checks       |
| `defineInteraction({ name, step, observation, globals })` | the steps a world takes and the observations it answers |

The module transform passes each constructor its package, as `import.meta.destack.package` has it.
`@destack/package/bun/preload` installs the transform in Bun, and `@destack/package/vite` in Vite and Vitest.

### PackageManifest

A manifest describes one build, and its digest is the build's address in every store.

| Field         | What it is                                                                                |
| ------------- | ----------------------------------------------------------------------------------------- |
| `package`     | the package and version it builds, or an npm release                                      |
| `role`        | what the package is                                                                       |
| `destack`     | the Destack version whose toolchain built it                                              |
| `sideEffects` | which of its modules run code on import, as its package.json declares them                |
| `requires`    | the packages it requires, by name, at their declared ranges                               |
| `lists`       | the digests of its file, source map and declaration lists                                 |
| `interface`   | the digest of what dependents' compilations read, so an unchanged one skips their rebuild |
| `outputs`     | its compiled outputs by name, each with its runtime and exports                           |

### BuildImage

An image is `{ root, builds }`: a root build, and one build per package it runs with.
`BuildImage.digest` addresses it, `BuildImage.builds` lists every build, and `BuildImage.entries` reads them with their packages.

### BuildReader

`BuildReader.open(location, fetch, crypto, lists)` opens a build a store serves, and `openDirectory` one on disk; readers of one owner share a `BuildListCache`, which parses each listed file once per digest.

| Verb                         | What it does                                           |
| ---------------------------- | ------------------------------------------------------ |
| `digest()`                   | reads the manifest's digest                            |
| `files()`                    | lists the source, executable and asset files           |
| `load(path)`, `stream(path)` | reads a file whole or as a stream, checking its digest |
| `read(path, schema)`         | reads a JSON file with a schema                        |
| `declarations()`             | reads the declarations the build described             |
| `loaded(output)`             | lists the files an output's runtime loads              |
| `writeDirectory(directory)`  | writes the build to a directory, its manifest last     |

## Examples

### Describe a package

`destack.json` sets a package's id, role, runtimes and the abilities it always uses.

```json
{
    "id": "package-01a0e95b-c8db-7258-a257-e7661dbc93c3",
    "role": "app",
    "language": "typescript",
    "runtimes": ["browser", "bun", "workerd"],
    "sandbox": {
        "network": { "connect": ["api.github.com"] },
        "files": { "access": "read" }
    }
}
```

### Declare a scenario

`defineScenario` declares a point, a declaration with set properties, here `badge.many`.

```ts
import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";

/** A badge with an unread count. */
const Badge = (properties: { readonly count?: number }) => `${properties.count ?? 0}`;

export const badgeMany = defineScenario({
    of: Badge,
    name: "many",
    description: t`A badge counting many unread notifications.`,
    render: Badge,
    when: [{ set: { count: 120 } }],
});
```

A trajectory takes steps from where another scenario ends, then checks the result.

```ts
import { t } from "@destack/locale";
import { defineInteraction, defineScenario } from "@destack/package/declare";
import { schema } from "@destack/schema";

/** A tally of marks, starting at a count. */
const Tally = (properties: { readonly marks?: number }) => ({ marks: properties.marks ?? 0 });

/** A tally's steps: mark, or erase a mark. */
const tallyInteraction = defineInteraction({
    name: "tally",
    step: schema.union([
        schema.object({ mark: schema.object({}) }),
        schema.object({ erase: schema.object({}) }),
    ]),
    observation: schema.object({ count: schema.literal("marks") }),
    globals: schema.object({}),
});

/** A tally of two marks. */
export const tallyTwo = defineScenario({
    of: Tally,
    name: "two",
    description: t`A tally of two marks.`,
    render: Tally,
    when: [{ set: { marks: 2 } }],
});

/** Erase every mark, then one too many. */
export const tallyEraseAll = defineScenario({
    of: Tally,
    interaction: tallyInteraction,
    name: "eraseAll",
    description: t`Erase every mark of a tally, refused once it is empty.`,
    from: tallyTwo,
    when: [
        { erase: {}, times: 2 },
        { erase: {}, refuses: "TALLY_EMPTY" },
    ],
    then: [{ count: "marks", is: 0 }],
});
```

### Read a build's README

`BuildReader.open` checks every file it reads against the manifest.

```ts
import { BuildListCache, BuildReader, type PackageLocation } from "@destack/package/manifest";
import { BunEnvironment } from "@destack/environment/bun";

/** Read the README a build ships. */
export async function readReadme(location: PackageLocation): Promise<string> {
    // open the build, then read the file against its digest
    const reader = await BuildReader.open(
        location,
        fetch,
        BunEnvironment.system.crypto,
        new BuildListCache(),
    );
    const bytes = await reader.load("README.md");

    return new TextDecoder().decode(bytes);
}
```

## Conventions

### Roles

A package's role says how it ships.

| Role      | What it is                               |
| --------- | ---------------------------------------- |
| `builtin` | runtime-linked it, Destack platform only |
| `library` | import-bundled                           |
| `app`     | installed                                |

Builtins and libraries import only builtins and other libraries; apps also get to import other apps' `object`, `declare`, `client`, `setting` and `view`.

### Exports

A package exports its parts by role, by declaration kind and by runtime or vendor, one subpath each.

| Subpath                                                                 | What it holds                                                         |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `.`                                                                     | the package's model: its types and the logic every runtime runs       |
| `./client`                                                              | calling the package from elsewhere: connections, nodes, queries       |
| `./device`                                                              | a person's local copy of it: its store, outbox and sync on a database |
| `./server`                                                              | serving it: its workloads and handlers                                |
| `./object`, `./declare`, `./setting`, `./view`, `./stack`, `./provider` | its declarations of one kind                                          |
| `./package`, `./error`, `./inspect`, `./test`                           | its package value, errors, inspection and test kit                    |
| `./<domain>`                                                            | one domain module, such as `./trace` or `./manifest`                  |
| `./<runtime>`, `./<vendor>`                                             | its code for one runtime or vendor, from `src/<name>/`                |
| `./<role>/<runtime>`                                                    | one role's code for one runtime, from `src/<role>/<runtime>.ts`       |

Each subpath loads only what its role runs, so a page importing `./client` never loads a device or a server.

```json
{
    "exports": {
        ".": "./src/index.ts",
        "./client": "./src/client/index.ts",
        "./client/browser": "./src/client/browser.ts",
        "./device": "./src/device/index.ts",
        "./device/browser": "./src/device/browser.ts",
        "./server": "./src/server/index.ts",
        "./cloudflare": "./src/cloudflare/index.ts"
    }
}
```

### Files

Every package has the same layout, whatever its size.
`src/package.ts` declares the package, and each kind of declaration it exports has its own folder.
A folder's `index.ts` only re-exports.
Each view has its own folder, with its declaration in `view.ts` and its content in `root.tsx`.

| Path                                          | What it holds                                              | Export      |
| --------------------------------------------- | ---------------------------------------------------------- | ----------- |
| `src/package.ts`                              | the package: its objects, views, actions and access        | `./package` |
| `src/object/index.ts`, `src/object/<type>.ts` | the object types, one per file                             | `./object`  |
| `src/view/index.ts`                           | the views, re-exported                                     | `./view`    |
| `src/view/<view>/view.ts`                     | a view's declaration                                       |             |
| `src/view/<view>/root.tsx`                    | a view's content, next to the components only it uses      |             |
| `src/component/<name>.tsx`                    | the components several views share                         |             |
| `src/<kind>/index.ts`, `src/<kind>/<name>.ts` | each further kind, such as `setting`, `server` or `client` | `./<kind>`  |

```text
src/
    package.ts
    object/
        index.ts
        task.ts
        list.ts
    view/
        index.ts
        tasks/
            view.ts
            root.tsx
            item.tsx
    component/
        header.tsx
```

Every view folder uses the same file names.
Views use `@destack/ui` components with the queries and methods of their objects.
Creating goes through a declared action, which the `@destack/ui` action dialog asks for.
Packages that declare objects do not declare views for them.

| File                        | Contents                                          |
| --------------------------- | ------------------------------------------------- |
| `view.ts`                   | The view declaration.                             |
| `root.tsx`                  | The root component, which picks the screen.       |
| `header.tsx`                | The bar at the top of each screen.                |
| `toolbar.tsx`               | The places, filter and display options.           |
| `list.tsx`, `board.tsx`     | The objects as a list and as a board.             |
| `group.tsx`                 | The heading of one group of objects.              |
| `item.tsx`, `card.tsx`      | One object as a list item and as a board card.    |
| `peek.tsx`, `page.tsx`      | One object in the side panel and on its own page. |
| `properties.tsx`            | The properties of one object.                     |
| `activity.tsx`              | The history and comments of one object.           |
| `read.ts`, `write.ts`       | The queries and the writes.                       |
| `view.example.ts`           | The examples.                                     |
| `view.browser.scenario.tsx` | The browser scenarios.                            |

Component files put constants first, then styles, then components, with the main component first.

### Scenarios

A scenario's name is `<shown>.<member>`: the module transform writes the export its `of` shows, in camelCase, before the member its definition gives.

| Definition                              | Name                       |
| --------------------------------------- | -------------------------- |
| `of: Tabs, name: "files"`               | `tabs.files`               |
| `of: PaneGroup, name: "files"`          | `paneGroup.files`          |
| `of: Tabs, name: "selectWithArrowKeys"` | `tabs.selectWithArrowKeys` |

A point's member names one state, from one category, in this order in its module.
A value a declared property takes is no example of its own: the editor's matrix and inspector lay every value out.

| Category | Member                                                                                   |
| -------- | ---------------------------------------------------------------------------------------- |
| default  | `default`, once, first                                                                   |
| state    | a state no declared property sets: `open`, `expanded`, `controlled`, `invalid`, `failed` |
| content  | `empty`, `long`, `overflowing`, `many`, `partial`, or what it says: `delete`             |
| part     | the part's name: `indicator`, `badge`, `submenu`                                         |
| use      | what the composition is: `files`, `noteToolbar`, `tasks`                                 |

A trajectory's member is what happens, verb first, then what it happens to and by what: `<verb>[<object>][With<input>]`.
A size or count goes in `parameters`, not the member: `writeToSubscribers` with `{ subscribers: 100 }`.

| Part  | Words                                                                                                                                                                              |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| verb  | `move`, `select`, `open`, `close`, `check`, `expand`, `collapse`, `choose`, `filter`, `type`, `drag`, `drop`, `dismiss`, `scroll`, `jump`, or an operation's verb such as `create` |
| input | `ArrowKeys`, `Enter`, `Escape`, `Tab`, `Pointer`, `Touch`, `Pen`, `Shortcut`                                                                                                       |

A point's description is a `t` sentence starting with what it shows, then what sets it apart: "A note's tabs, its history tab unavailable."
A trajectory's description is a `t` sentence saying what happens, verb first: "Select tabs as the arrow keys move the focus."

### Steps and checks

A step is one approved verb from `VERBS`, with its argument.

| Step                                                    | What it does                              |
| ------------------------------------------------------- | ----------------------------------------- |
| `{ set: { count: 120 } }`                               | sets properties                           |
| `{ press: "Control+i", as: "alice" }`                   | an argument as the value, `as` the person |
| `{ merge: { parties: 2, changes: 50 } }`                | several arguments as an object            |
| `{ unmark: {} }`                                        | no argument                               |
| `{ call: "notebook.create", as: "alice", input, bind }` | calls a method, binding its output        |
| `{ query: "notebook", as: "alice" }`                    | follows a type in a person's client       |
| `{ call: …, refuses: "PERMISSION_DENIED" }`             | expects a refusal                         |
| `{ call: …, times, warmup, operation, then }`           | repeats, measures and checks              |

A check names what it reads and the value it expects.

| Check                                                        | What it reads                |
| ------------------------------------------------------------ | ---------------------------- |
| `{ count: "notebook", is: 2 }`                               | a type's objects             |
| `{ rows: "instance", fields: ["status"], is: [["failed"]] }` | some fields of a type's rows |
| `{ answer: "secret.read", as, input, is }`                   | a query method's answer      |

### References

A string in a step or check can refer to an earlier output, a person or a parameter.

| Reference     | What it is                                   |
| ------------- | -------------------------------------------- |
| `$name`       | the id of the output bound as `name` last    |
| `$name.2`     | the id of the third output bound as `name`   |
| `$name.field` | a field of that output, along a dotted path  |
| `@name`       | the principal of the person `name`           |
| `{parameter}` | a parameter, or sums of products of them     |
| `{n}`         | the repetition an operation takes, from zero |

### README

A package's README teaches a caller to use the package in a nicely standardised form

| Section       | What it holds                                                                |
| ------------- | ---------------------------------------------------------------------------- |
| first line    | the package's description                                                    |
| `Overview`    | what the package is beside its prior art, its key concepts, its smallest use |
| `Reference`   | one subsection per concept: what it is, its main verbs, what its values mean |
| `Examples`    | one subsection per task, titled verb first, with one listing                 |
| `Conventions` | the names and files the package asks callers to write, when it has some      |
| `Comparison`  | one subsection per prior art: theirs, ours, the difference, when it has some |

One or multiple parts per section, one or two sentences per part (active voice preferred, natural-ish register, see other READMEs for examples), followed by some sort of listing (code, table, lists, etc.).
Try to avoid using large code listings / prose in code listings to hack around this requirement, just work to factor the explanation properly (and if that is hard, that is backpressure on the package design itself).

## Comparison

### npm

`destack.json` adds what npm's `package.json` lacks, and images work like a flat `package-lock.json`.

| npm                  | `@destack/package`           | Difference                                                |
| -------------------- | ---------------------------- | --------------------------------------------------------- |
| `package.json`       | `destack.json` beside it     | Adds an id, runtimes, a sandbox and kinds.                |
| a tarball by version | `PackageManifest`            | Addressed by its digest, with every file checked.         |
| `package-lock.json`  | `BuildImage`                 | One build per name, each by digest.                       |
| a dev version        | `2026.11.0-dev.<time>.<key>` | Stamped from the build's key, as in Go's pseudo-versions. |

### Deno permissions

`Sandbox` follows Deno's permissions, declared in the package instead of given as flags.

| Deno                            | `Sandbox`              | Difference                                        |
| ------------------------------- | ---------------------- | ------------------------------------------------- |
| `--allow-net=host`              | `network: { connect }` | The same.                                         |
| `--allow-read`, `--allow-write` | `files: { access }`    | Only directories a person grants.                 |
| `--allow-env=NAME`              | `env: { names }`       | The same.                                         |
| `--allow-run=cmd`               | `run: { commands }`    | The same.                                         |
| none                            | `camera`, `usb`, …     | Browser features, as Permissions Policy has them. |
