# @destack/test

Write and run Destack tests: unit tests on Vitest, simulated worlds, and scenarios played through drivers.

## Overview

`@destack/test` is Vitest with seeded worlds, and plays declared scenarios through drivers.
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

`@destack/test` exports Vitest's `test`, `expect`, `describe` and `vi`, and two functions that read outcomes.

```ts
import type { Refusal } from "@destack/test";

/** Read the code, reason and message of a refused call, or "done". */
declare function refusal(pending: PromiseLike<unknown> | (() => unknown)): Promise<Refusal>;
/** Read the only item of a list, and refuse none or several. */
declare function single<Item>(items: readonly Item[]): Item;
```

### Worlds

A test opens a simulation for its effects, or reads the real host or target.

```ts
import type { Environment, HostCapability } from "@destack/environment";
import type { Simulation } from "@destack/environment/simulation";
import type { TestSimulationOptions } from "@destack/test/world";
import type { test } from "@destack/test";

/** Open a seeded simulation, fresh or restored from an image, stopped when its test ends. */
declare function testSimulation(options?: TestSimulationOptions): Simulation;
/** Read the real host, for tests that need the operating system. */
declare function testHost(): Environment<HostCapability>;
/** Read the target of a kind, such as the database of the test project. */
declare function testTarget(kind: string): string;
/** Run tests against one database only, and skip them for the others. */
declare function testOn(database: string): typeof test;
```

### Drivers

A `DriverType` starts drivers for one interaction, and a `Driver` takes its steps and reads its observations.

```ts
import type { Clock } from "@destack/environment";
import type { SimulatedTelemetry, Simulation } from "@destack/environment/simulation";
import type { Interaction, Scenario } from "@destack/scenario";
import type { JsonValue } from "@destack/schema";

interface DriverType<Step, Observation> {
    /** The interaction of the drivers. */
    interaction: Interaction<Step, Observation>;
    /** How a driver reaches the start of a scenario: restore an image, or replay the steps. */
    from: "image" | "replay";
    /** Start a driver on a scenario in a world. */
    start(
        scenario: Scenario,
        simulation: Simulation,
    ): Driver<Step, Observation> | Promise<Driver<Step, Observation>>;
}

interface Driver<Step, Observation> extends AsyncDisposable {
    /** Take one step until its work settles. */
    act(step: Step): void | Promise<void>;
    /** Read one observation. */
    observe(observation: Observation): JsonValue | Promise<JsonValue>;
    /** The clock of the world. */
    clock: Clock;
    /** The telemetry of the world. */
    telemetry: SimulatedTelemetry;
    /** Read a fingerprint of what the world did, equal across plays of one seed. */
    fingerprint(): number;
}
```

A scenario module plays its scenarios as tests through the drivers of the package, imported from `@destack/test/scenario`.
A scenario that checks nothing, with no `then` and no own step's `then` or `refuses`, is an example: it shows in the catalog and plays in benches, and a test run lists it as skipped.

```ts
import type { Scenario } from "@destack/scenario";
import type { DriverType } from "@destack/test/scenario";
import type { TestProject } from "vitest/node";

/** Play each exported scenario of a module as a test. */
declare function testModule(exports: Record<string, unknown>, types: DriverType[]): void;
/** Play one scenario as a test, in a world at its start. */
declare function testScenario(scenario: Scenario, types: DriverType[]): void;
/** Cache the worlds that scenarios start from, by the sources of the package. */
declare function testImages(
    module: URL,
    variables?: Record<string, string>,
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

`TestPlan.of(directory, files)` reads the targets of a package, and `destack test` runs them without a configuration file.

```ts
import type { TestDatabase } from "@destack/package";
import type { TestTier } from "@destack/test/config";
import type { TestKind } from "@destack/test/plan";

interface TestTarget {
    /** The name, such as `unit:dom:sqlite`. */
    name: string;
    /** The tier: `unit`, `scenario` or `bench`. */
    tier: TestTier;
    /** Where the tests run, such as Bun, a DOM or a browser. */
    kind: TestKind;
    /** The database the tests run against. */
    database: TestDatabase;
    /** The test files. */
    files: string[];
    /** The global setups, such as `src/test/setup.ts` and `src/test/scenario.setup.ts`. */
    setups: string[];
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
    description: t`Mark a tally with one database operation.`,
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

| File                        | What it holds                                         |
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

A title says what happens, _plainly_, verb first, in eight words or less.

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

Tests live next to the code they test, as in Go, with the suffixes from [Plans](#plans).
A file of tests is named after the module, never after a concept.

| File               | What it tests              |
| ------------------ | -------------------------- |
| `page.test.ts`     | `page.ts`                  |
| `page.scenario.ts` | the scenarios of `page.ts` |

### Folders

Tests that reach into a package's code sit beside it in `src/`.
Tests that use only its exports sit in `tests/`, like the integration tests of Rust.

| Path                   | What it holds                                                   |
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
- `TestSocial`: a space with a package installed, here social, and its client.
- `TestStripe`: a fake outside service, here Stripe.

### Identifiers

Take identifiers from the world, never from the output of a run.

```ts
/** Write the refusal of a stranger who updates a space. */
export function refused(stranger: { readonly scope: string; readonly id: string }, space: string) {
    // derive the stranger's identifier from the world
    return `user '${stranger.scope}/${stranger.id}' cannot update space '${space}'`;
}
```

## Comparison

### Vitest

Tests, assertions and configuration are Vitest's, imported from here.

| Vitest                    | `@destack/test`   | Difference                                                        |
| ------------------------- | ----------------- | ----------------------------------------------------------------- |
| `test`, `expect`, `vi`, … | the same          | The same.                                                         |
| `defineConfig`            | `TestPlan`        | Derives the projects from file names, with no configuration file. |
| `vi.useFakeTimers`        | `testSimulation`  | Simulates every effect of every node, from one seed.              |
| `bench`                   | an operation step | Checks its telemetry, and the bench tier reports time beside it.  |

### Go benchmarks

Benchmark results follow Go's format, so benchstat compares two runs.

| Go               | `@destack/test`   | Difference                                    |
| ---------------- | ----------------- | --------------------------------------------- |
| `BenchmarkX(b)`  | an operation step | Declares the steps it repeats as data.        |
| `-benchtime=1x`  | the scenario tier | Repeats once and skips the metric checks.     |
| `b.ReportMetric` | its `then` checks | Counts come from the world's telemetry.       |
| benchstat        | `testScenario`    | Saves results under a baseline for benchstat. |
