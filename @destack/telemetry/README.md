# @destack/telemetry

Instrument Destack packages with traces, metrics, logs, exceptions and analytics.

## Overview

`@destack/telemetry` is OpenTelemetry's API with one scope per package: traces, metrics and logs, with exceptions and analytics on the same signals.

1. **Recording**: record a package's spans, metrics and logs, failures and analytics through its `TelemetryScope`.
2. **Meters**: declare a measure of what a space uses with `defineMeter`.
3. **Exporting**: start a program's OpenTelemetry SDK with `startTelemetry`, and export through an `OtlpExporter`.
4. **Testing**: read, print and benchmark a test world's telemetry with `TestTelemetry`.

For example, this is how you scope a package, and record a span with its duration and a log.

```ts
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";

/** Save a page, recording what happened on every signal. */
export async function savePage(environment: Environment, text: string) {
    const { log, span } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const attributes = { "example.page.kind": "note" };

    await span(
        "example.page.save",
        attributes,
        async () => log.info("example.page.saved", { "example.page.length": text.length }),
        { duration: { attributes } }, // example.page.save.duration
    );
}
```

## Reference

### Recording

#### Spans, metrics and logs

`TelemetryScope.of(package, telemetry)` is OpenTelemetry's `getTracer`, `getMeter` and `getLogger` for one package.
`span` follows work that answers a stream, each step in the span, and ends it once the stream ends.

```ts
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";

/** Answer a list call with a stream of pages, and check access with its decision read at the end. */
export async function* listPages(environment: Environment, pages: AsyncIterable<string>) {
    const { span } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const attributes = { "rpc.method": "note/list" };
    let decided = { "destack.access.decision": "denied" };

    await span(
        "destack.access.check",
        attributes,
        async () => (decided = { "destack.access.decision": "allowed" }),
        {
            duration: { attributes: () => decided }, // read at the end
        },
    );
    yield* await span("note/list", attributes, () => pages, {
        kind: "server",
        duration: { attributes },
    }); // a reader closing early: CLIENT_CLOSED_REQUEST
}
```

It names the package's signals under its scope, such as `example` for `@example/pages`.

| Verb                                              | What it does                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| `TelemetryScope.span(name, attributes, run)`      | runs work in a child span, and records its duration when asked            |
| `TelemetryScope.measure(name, attributes, run)`   | records the seconds work took without a span, with the failure it ends in |
| `TelemetryScope.metric.histogram`, `.counter`, …  | declares an instrument whose attributes take listed values                |
| `TelemetryScope.log.info(name, attributes)`       | emits a log record under an event name, also `debug` and `warn`           |
| `TelemetryScope.captureException(error, context)` | records a handled failure as an exception in the active trace             |
| `TelemetryScope.track(name, attributes)`          | records an action a person took                                           |
| `TelemetryScope.visit(route, detail)`             | records a view a person opened at a route                                 |

#### Failures

`captureException` records a handled failure in the active trace.

```ts
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";

/** Record a failed export as a warning, grouped with every other failed export. */
export function reportExport(environment: Environment, error: unknown) {
    const { captureException } = TelemetryScope.of(
        import.meta.destack.package,
        environment.telemetry,
    );
    captureException(error, {
        level: "warn",
        tags: { feature: "export" },
        fingerprint: ["export"],
    });
}
```

#### Analytics

`track` and `visit` record what a person did and opened.

```ts
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";

/** Record a person opening a note and sharing it with the space. */
export function shareNote(environment: Environment) {
    const { track, visit } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    visit("/notes/:id", { path: "/notes/1", title: "Groceries" });
    track("page.shared", { audience: "space" });
}
```

### Meters

`defineMeter` declares a `Meter`, a measure of what a space uses, priced apart by attribute.

```ts
import { t } from "@destack/locale";
import { defineMeter } from "@destack/telemetry/declare";

export const requests = defineMeter({
    name: "api.requests",
    description: t`Requests to the API.`,
    aggregation: "sum",
    unit: "request",
    attributes: { direction: ["read", "write"] },
});
```

A meter folds a month's events into one usage per space and attribute value.

| Aggregation | Usage                            |
| ----------- | -------------------------------- |
| `sum`       | the events' values added up      |
| `count`     | the number of events             |
| `max`       | the largest value                |
| `last`      | the latest value                 |
| `average`   | the values' mean over the period |

### Exporting

`startTelemetry` starts a program's OpenTelemetry SDK once, and `OtlpExporter.http` exports OTLP/JSON through a fetch.
`RatioSampler` and `TailSampler` sample a ratio of traces and every failed or slow trace.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { LineExporter } from "@destack/environment/line";
import { OtlpExporter, OtlpMetricExporter } from "@destack/telemetry/otlp";
import { startTelemetry } from "@destack/telemetry/bun";

/** Start the program's telemetry, exporting to an OTLP endpoint until shut down. */
export async function startExporting(endpoint: string) {
    const environment = BunEnvironment.system;
    const target = { endpoint, fetch, environment };
    const exporter = OtlpExporter.http(target, LineExporter.reportToConsole);
    const local = new LineExporter((line) => environment.process.stderr.writeSync(line));

    return await startTelemetry(
        exporter.options(import.meta.destack.package, {
            local,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        environment,
    );
}
```

### Testing

#### Exceptions

`TestTelemetry` reads a simulation's recorded exceptions.

```ts
import { TelemetryScope } from "@destack/telemetry";
import { TestTelemetry } from "@destack/telemetry/test";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";

test("capture a failed export", async () => {
    await using simulation = testSimulation();
    using telemetry = TestTelemetry.of(simulation.telemetry);
    const { captureException } = TelemetryScope.of(
        import.meta.destack.package,
        simulation.environment("host").telemetry,
    );
    captureException(new Error("export failed"));

    expect(telemetry.take().length).toBe(1);
});
```

#### Counts

`SimulatedTelemetry.counts()` gives each histogram's count and seconds, in all and by target.

```ts
import { TelemetryScope } from "@destack/telemetry";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";

test("save a page once", async () => {
    await using simulation = testSimulation();
    const { span } = TelemetryScope.of(
        import.meta.destack.package,
        simulation.environment("host").telemetry,
    );
    const before = await simulation.telemetry.counts();
    await span("example.page.save", {}, async () => "saved");
    const after = await simulation.telemetry.counts();

    expect(
        (after["example.page.save.duration.count"] ?? 0) -
            (before["example.page.save.duration.count"] ?? 0),
    ).toBe(1);
});
```

#### Trees

Setting `"DESTACK_TELEMETRY"` to `tree` prints each test world's span tree with world and host time, and its histograms with p50 and p95.

```sh
DESTACK_TELEMETRY=tree bun run test tests/apply.test.ts
```

#### Benchmarks

`destack test --tier bench` reports host seconds per operation with p50 and p95, and each histogram's count per operation, for benchstat.

```sh
destack test --tier bench
benchstat node_modules/.cache/destack/bench/main/database-sqlite.txt node_modules/.cache/destack/bench/current/database-sqlite.txt
```

## Conventions

### Signal names

Signals follow OpenTelemetry's semantic conventions, and a package's own names start with its scope.
Spans and logs carry identifiers and metrics do not, so each metric has a bounded set of series.

| Signal            | Name                                        | Such as                            |
| ----------------- | ------------------------------------------- | ---------------------------------- |
| span              | `<scope>.<noun>.<verb>`                     | `destack.controller.pass`          |
| a span's duration | the span's name and `.duration`, in seconds | `destack.controller.pass.duration` |
| wait time         | `<scope>.<noun>.wait_time`, zero included   | `destack.controller.wait_time`     |
| log event         | `<scope>.<noun>.<verb in the past tense>`   | `destack.postgres.warned`          |
| metric attribute  | `<scope>.<noun>`, which lists its values    | `destack.controller` of `page`     |
| span attribute    | `<scope>.<noun>`, any value                 | `destack.key`                      |
| failure           | `error.type`, the failure's code            | `CONFLICT`                         |
| failure reason    | `destack.error.reason`, its reason          | `"REVISION_STALE"`                 |

### Levels

Each log record has one of four levels.

| Level   | Meaning                                               | Such as                                                      |
| ------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| `ERROR` | a failure someone acts on, captured once by its owner | an unexpected throw, a key that keeps failing, a lost export |
| `WARN`  | a degraded state that recovers on its own             | `destack.replica.silenced`, `destack.replica.refused`        |
| `INFO`  | a lifecycle phase or change, once each                | `destack.space.serve`, `destack.database.migrated`           |
| `DEBUG` | detail per request or per iteration, off by default   | a page sent, a statement run                                 |

Spans take the same levels: a lifecycle phase is an info span, and a request is a debug span, the default.
The package's `TelemetryScope` records both.

```ts
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";

/** Start a space's servers in an info span, which a process prints with its duration once it ends. */
export async function startSpace(
    environment: Environment,
    space: string,
    serve: () => Promise<void>,
): Promise<void> {
    const { span } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    await span("destack.space.serve", { "destack.space.id": space }, serve, { level: "info" });
}
```

A process prints its log records and spans from the level in `"DESTACK_LOG_LEVEL"` on, `info` when absent, and exports every level.
The command line prints them only when the variable is set, and its live views then redraw over the printed lines.

```sh
DESTACK_LOG_LEVEL=debug destack dev ./notes
```

Each case uses one kind of record, and program output, such as a command's result, writes to standard output.

| Case                                       | Record                                              |
| ------------------------------------------ | --------------------------------------------------- |
| a process goes through a phase             | an info span through the package's `TelemetryScope` |
| a server answers a request                 | a span, with the request's outcome as attributes    |
| a failure reaches its owner                | one exception, captured by the owner                |
| a record refers to a user, space or object | the identifier, without secrets or personal content |

### Copy

Meters follow the copy conventions of [`@destack/locale`](../locale#copy), as usage pages show them.

| Text              | Shape          | Write               |
| ----------------- | -------------- | ------------------- |
| meter description | what it counts | "Requests to apps." |
