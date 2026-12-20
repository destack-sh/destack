# @destack/test

Write and run Destack tests: unit tests on Vitest, simulated worlds, and scenarios played through drivers.

## Overview

`@destack/test` is Destack's test runner, like Vitest with seeded worlds and scenarios played through drivers.
A test runs the same way on every run, because its world takes its time and randomness from one seed.

1. **Tests**: write tests with Vitest's `test` and `expect`, and check refusals with `refusal`.
2. **Worlds**: run a test in a world from `testSimulation`, or on the real host from `testHost`.
3. **Drivers**: play scenarios as tests with `testModule`, through a `Driver` for each kind of world.
4. **Matrix**: play each scenario across values of its globals with `destack test --matrix`.
5. **Plans**: name test files by suffix, and `destack test` finds and runs them.

For example, this is how you sleep a minute of simulated time in a test.

```ts
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";

test("sleep a minute of simulated time at once", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("host");

    // sleep a minute, which takes no real time
    const before = environment.clock.now();
    await simulation.sleep(60_000);

    expect(environment.clock.now() - before).toBe(60_000);
});
```

## Reference

### Tests

`@destack/test` exports Vitest's `test`, `expect`, `describe` and `vi`, so a test imports everything from one package.
`refusal` turns a refused call into one value, which one assertion checks.

```ts excerpt src/refusal/refusal.ts
/** Read the code, reason and message a call or a function refuses with, or "done". */
export function refusal(pending: PromiseLike<unknown> | (() => unknown)): Promise<Refusal>;
```

`single` reads the one item a query should find.

```ts excerpt src/single/single.ts
/** Read the only item of a list, refusing none or several. */
export function single<Item>(items: readonly Item[]): Item;
```

### Worlds

Most tests run in a seeded simulation, which `testSimulation` opens and stops when the test ends.

```ts excerpt src/world/world.ts
/** Open a test's own running world, fresh or restored from an image, until its test ends. */
export function testSimulation(options: TestSimulationOptions = {}): Simulation;
```

A test that needs the operating system reads the real host instead.

```ts excerpt src/host/host.ts
/** Read the real host, for the integration tests that need the operating system itself. */
export function testHost(): Environment<HostCapability>;
```

A test run targets one database at a time; `testOn` skips tests written for another.

```ts excerpt src/project/target.ts
/** Read the target of a kind a test or a setup's project runs against, such as its database. */
export function testTarget(kind: string, project?: Pick<TestProject, "getProvidedContext">): string;

/** Run tests against one database alone, and skip them while the project targets another. */
export function testOn(database: string): ReturnType<typeof test.skipIf>;
```

### Drivers

A `DriverType` starts drivers for one interaction, and a `Driver` takes its steps and reads its observations.

```ts excerpt src/scenario/scenario.ts
/** The drivers of one interaction. */
export interface DriverType<Step = unknown, Observation = unknown, Instance = unknown> {
    /** The interaction of the drivers. */
    readonly interaction: Interaction<Step, Observation>;
    /** The settings that change the numbers, such as durability. */
    readonly configuration: Configuration;
    /** How a driver reaches a scenario's start: restore its `from`'s image, or replay its steps. */
    readonly from: "image" | "replay";
    /** Whether the drivers render a scenario's `render`, such as one without an interaction. */
    readonly isRendering: boolean;
    /** Whether drivers play side by side in one process, each in a world and a page of its own. */
    readonly isConcurrent: boolean;
    /** Whether host processes reach its worlds' network, as sandboxed runners do. */
    readonly isBridged: boolean;
    /** The observations it saves to files, by file name such as `markup.html`. */
    readonly files: Readonly<Record<string, Observation>>;
    /** Prepare driver resources once before checked scenarios run, outside test timeouts. */
    readonly prepare?: () => Promise<void>;
    /** Start a driver on a scenario in a world at its start, within its test, none for a build. */
    start(
        scenario: Scenario<unknown, Step, Observation, unknown, Instance>,
        simulation: Simulation,
        testContext: TestContext | undefined,
    ): Driver<Step, Observation> | Promise<Driver<Step, Observation>>;
}

/** A driver that takes the steps of an interaction and reads its observations. */
export interface Driver<Step = unknown, Observation = unknown> extends AsyncDisposable {
    /** The simulation the world runs on: its clock, network and telemetry. */
    readonly simulation: Simulation;
    /** Take one step until its work settles. */
    act(step: SetStep | Step): void | Promise<void>;
    /** Read one observation. */
    observe(observation: Observation): JsonValue | Promise<JsonValue>;
    /** Read the fingerprint of what the world did, equal across plays of one seed. */
    readonly fingerprint: () => number;
    /** Stop a step past its limit, and write where it ran. */
    readonly halt?: () => Promise<string>;
    /** Flush the telemetry of processes outside the world into it, such as a browser page's. */
    readonly flush?: () => Promise<void>;
}
```

A scenario module plays its scenarios as tests through the drivers of the package, with `testModule` from `@destack/test/scenario`.
A scenario that checks nothing is an example: it shows in the catalog and plays in benches, and a test run lists it as skipped.

```ts excerpt src/scenario/scenario.ts
/** Play the scenarios a test file exports as tests. */
export function testModule(
    exports: Readonly<Record<string, unknown>>,
    types: readonly DriverType[],
    module: string,
): void;

/** Play a scenario as a test in a world restored at its start, in each cell of the run's matrix. */
export function testScenario(scenario: Scenario, types: readonly DriverType[]): void;
```

`testImages` caches the worlds scenarios start from, by the sources of the package, and a scenario restores its start from the cache.

```ts excerpt src/scenario/image.ts
/** Set up a run's scenario images, keyed by a package's sources, targets and some variables. */
export function testImages(
    module: URL,
    variables: Readonly<Record<string, string>> = {},
    shared: Readonly<Record<string, SharedImages>> = {},
): (project: TestProject) => Promise<() => Promise<void>>;
```

### Matrix

`destack test --matrix` plays each scenario once for each combination of global values.
Each axis is a global's dotted path with its values.

```sh
destack test ./notebooks --matrix theme.name=destack,enceladus --matrix theme.appearance=light,dark
```

Each combination is a cell, and every cell must pass.

| Cell                  | What it is                                                    |
| --------------------- | ------------------------------------------------------------- |
| name                  | the scenario and the values, such as `busy triton-dark`       |
| test                  | its own, side by side where the driver type is `isConcurrent` |
| observations          | below `.destack/test/<scenario>/<cell>/`                      |
| screenshots of a step | one sheet, `<step>.screenshot.svg`                            |

### Plans

`destack test` reads the targets of a package with `TestPlan.of`, and runs them without a configuration file.

```ts excerpt src/plan/plan.ts
/** One runnable set of a package's test files, in one tier, kind and database. */
export interface TestTarget {
    /** The target's name, such as `unit:dom:sqlite`, which reports and filters use. */
    readonly name: string;
    /** The tier: unit, scenario or bench. */
    readonly tier: TestTier;
    /** Where the tests run. */
    readonly kind: TestKind;
    /** The database the tests run against. */
    readonly database: TestDatabase;
    /** The test files, relative to the package. */
    readonly files: readonly string[];
    /** The global setups, relative to the package. */
    readonly setups: readonly string[];
}
```

The suffix of a file sets its tier and kind, and every target runs once per database in `test.databases` of `destack.json`.

| File                        | Tier       | Runs in                                                     |
| --------------------------- | ---------- | ----------------------------------------------------------- |
| `page.test.ts`              | `unit`     | Bun                                                         |
| `page.test.tsx`             | `unit`     | a DOM                                                       |
| `page.server.test.tsx`      | `unit`     | a server render                                             |
| `page.hydration.test.tsx`   | `unit`     | a hydration                                                 |
| `page.node.test.ts`         | `unit`     | Node, for tools that refuse Bun                             |
| `page.scenario.test.ts`     | `scenario` | Bun, or a DOM for `.tsx`                                    |
| `page.scenario.tsx`         | `scenario` | a DOM, or Chromium for `--open`, `--matrix` and screenshots |
| `page.browser.scenario.tsx` | `scenario` | Chromium                                                    |
| `page.scenario.ts`          | `scenario` | the drivers, and measured in `bench`                        |

## Examples

### Assert a refused call

`refusal` turns a refused call into a value, so one assertion checks code, reason and message.

```ts
import { expect, refusal, test } from "@destack/test";

/** Read a page by its identifier. */
declare function readPage(id: string): Promise<unknown>;

test("refuse reading a missing page", async () => {
    expect(await refusal(readPage("p1"))).toEqual([
        "NOT_FOUND",
        "PAGE_NOT_FOUND",
        "page 'p1' not found",
    ]);
});
```

### Bound an operation

The scenario tier sets an operation's repetition parameters to one, and the bench tier checks its metrics.

```ts
import { t } from "@destack/locale";
import { defineScenario, type Interaction } from "@destack/scenario";

/** A tally of marks. */
declare const Tally: (properties: { readonly marks?: number }) => { readonly marks: number };

/** The interaction of a tally. */
declare const tally: Interaction<
    { readonly mark: Record<string, never> },
    { readonly count: "marks" }
>;

// allow one database operation per mark
export const tallyMark = defineScenario({
    of: Tally,
    interaction: tally,
    name: "mark",
    parameters: { calls: 10 },
    when: [
        {
            mark: {},
            operation: "tally.mark",
            times: "{calls}",
            then: [
                { metric: { name: "db.client.operation.duration" }, atMost: 1 },
                { logs: { severity: "ERROR" }, count: 0 },
            ],
        },
    ],
    // count the marks, at any repetition
    then: [{ count: "marks", is: "{calls}" }],
});
```

### Play scenarios

A `*.scenario.ts` module plays its exported scenarios through the drivers that `src/test/index.ts` exports.

| File                        | What it contains                                      |
| --------------------------- | ----------------------------------------------------- |
| `src/note/note.scenario.ts` | the scenarios, each a `defineScenario` export         |
| `src/test/index.ts`         | the drivers, such as `ObjectDriver`, and the test kit |

### Profile a test

Bun profiles processes but not worker threads, so profile a test in a forked process.
The fork writes the largest profile; its stacks end at each await, so group samples by their nearest package frame.

```sh
# run from the package's directory, with the variables the test command sets
BUN_OPTIONS="--cpu-prof --cpu-prof-dir=/tmp/profiles" \
DESTACK_VERSION=<version> DESTACK_TEST_TIERS=unit,scenario DESTACK_TEST_RUNTIME=bun \
bun --bun --conditions=development <vitest>/vitest.mjs run \
    --config ../test/src/plan/vitest.ts --configLoader native \
    --pool=forks --maxWorkers=1 --testNamePattern "role.create" src/scenario/role.scenario.ts
```

## Conventions

### Titles

A title describes what happens, _plainly_, verb first, in eight words or less.

- `rotate an endpoint secret`
- `conceal missing versions`
- `sign up by mailed code`

The steps go in comments in the body.

```ts
import { expect, test } from "@destack/test";

/** Count the words of a text. */
function count(text: string): number {
    return text.split(/\s+/u).filter(Boolean).length;
}

test("count words across spaces", () => {
    // write a text with doubled and trailing spaces
    const text = "rotate  an endpoint secret ";

    // count four words, skipping the empty runs
    expect(count(text)).toBe(4);
});
```

### Tiers

A test file runs in the tier of what it starts, like the test sizes of Google.

| Tier       | Starts                            | Slow after | Fails after |
| ---------- | --------------------------------- | ---------- | ----------- |
| `unit`     | nothing, or a simulation          | 100 ms     | 5 s         |
| `scenario` | a prepared image or a server      | 5 s        | 60 s        |
| `bench`    | a scenario's operations, measured | none       | 600 s       |

### Files

Tests live next to the code they test, like in Go, with the suffixes from [Plans](#plans).
A file of tests takes the name of its module.

| File               | What it tests              |
| ------------------ | -------------------------- |
| `page.test.ts`     | `page.ts`                  |
| `page.scenario.ts` | the scenarios of `page.ts` |

### Folders

Tests that reach into a package's code sit beside it in `src/`.
Tests that use only its exports sit in `tests/`, like the integration tests of Rust.

| Path                   | What it contains                                                |
| ---------------------- | --------------------------------------------------------------- |
| `src/<path>.test.ts`   | the tests of `src/<path>.ts`                                    |
| `src/test/`            | the package's test kit, exported as `./test` for other packages |
| `tests/<name>.test.ts` | tests that import the package by name                           |
| `tests/fixture/`       | fixture packages and data                                       |

### Fixtures

Scenarios run on fixtures, and each fixture builds on the one below it.
A test opens its world with the `open` of a fixture, and acts through its methods.

- `TestUniverse`: a universe in the test's process.
- `TestComputer`: a machine and its device in a simulated world.
- `TestSpace`: a space on a machine.
- `TestActivity`: a space with a package installed, here articles with comments, and its clients.
- `TestStripe`: a fake outside service, here Stripe.

### Identifiers

Take identifiers from the world, such as the `scope` and `id` of a fixture's objects.

```ts
/** Write the refusal of a stranger who updates a space. */
export function refused(stranger: { readonly scope: string; readonly id: string }, space: string) {
    // derive the stranger's identifier from the world
    return `user '${stranger.scope}/${stranger.id}' cannot update space '${space}'`;
}
```

## Comparison

### Vitest

Tests, assertions and mocks are Vitest's, imported from here.
`destack test` derives the Vitest projects from file names, and a simulation replaces fake timers.

| Vitest                    | `@destack/test`           | Difference                                    |
| ------------------------- | ------------------------- | --------------------------------------------- |
| `test`, `expect`, `vi`, … | `test`, `expect`, `vi`, … |                                               |
| `defineConfig`            | `TestPlan`                | from file names, without a configuration file |
| `vi.useFakeTimers`        | `testSimulation`          | simulates every effect, from one seed         |
| `bench`                   | an operation step         | checks its telemetry too                      |

### Go benchmarks

Bench results use Go's benchmark format, so benchstat compares two runs.
The steps a bench repeats are data in the scenario instead of a loop.

| Go               | `@destack/test`   | Difference                        |
| ---------------- | ----------------- | --------------------------------- |
| `BenchmarkX(b)`  | an operation step | declared as data                  |
| `-benchtime=1x`  | the scenario tier | also skips the metric checks      |
| `b.ReportMetric` | its `then` checks | counts from the world's telemetry |
| benchstat        | benchstat         |                                   |
