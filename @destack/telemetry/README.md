# @destack/telemetry

Instrument Destack packages with traces, metrics, logs, exceptions and analytics.

## Overview

`@destack/telemetry` is a package's telemetry, like OpenTelemetry's API with one scope per package.
You record traces, metrics and logs, and record exceptions and analytics on the same signals.

1. **Scopes**: record the spans, metrics, logs, failures and analytics of a package through its `TelemetryScope`.
2. **Attributes**: describe work by identifiers, types and counts, without what people write.
3. **Meters**: declare a measure of what a space uses with `defineMeter`.
4. **Exporters**: start a program's OpenTelemetry SDK with `startTelemetry`, and export through an `OtlpExporter`.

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

### Scopes

#### TelemetryScope

A package records every signal through one `TelemetryScope`, which `TelemetryScope.of` creates from the OpenTelemetry tracer, meter and logger of the package.
`span` also follows work that returns a stream: it ends once the stream ends, and records a reader that closes early as `CLIENT_CLOSED_REQUEST`.

```ts
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";

/** Serve a list call with a stream of pages, and check access with its decision read at the end. */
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

The scope prefixes the names of the package's signals, such as `example.` for `@example/pages`.

```ts excerpt src/scope/scope.ts
export interface TelemetryScope {
    /** Emit structured log records named by literal event names. */
    readonly log: Log;
    /** Run work in a child span, or read the active span. */
    readonly span: SpanRunner;
    /** Run work, recording its seconds on the named duration, with the failure it ends in. */
    readonly measure: SpanRunner["measure"];
    /** Declare metric instruments whose attributes take bounded values. */
    readonly metric: TelemetryMeter;
    /** Record a failure the package handled as an exception in the active trace. */
    readonly captureException: (error: unknown, context?: CaptureContext) => void;
    /** Record an action a person took under a literal name, with its properties. */
    readonly track: (name: string, attributes?: Attributes) => void;
    /** Record a view a person opened at a route. */
    readonly visit: (route: string, detail?: VisitDetail) => void;
}
```

#### TelemetryScope.captureException

`captureException` records a failure the package handled, such as a failed export, as an exception in the active trace; `@destack/observability` groups exceptions into issues by fingerprint.

```ts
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

`tags` and `fingerprint` decide how issues group; `attributes` only describe the exception.

```ts excerpt src/scope/scope.ts
export interface CaptureContext {
    /** How bad the failure is, error by default. */
    readonly level?: Level;
    /** Bounded labels to filter and group issues by, such as the feature. */
    readonly tags?: Readonly<Record<string, string>>;
    /** The fingerprint grouping the failure into an issue, replacing the one its frames give. */
    readonly fingerprint?: readonly string[];
    /** Details beside the tags that issues never group by, such as the failing key. */
    readonly attributes?: Attributes;
    /** Whether the failure escaped the code it ran in, such as a request handler. */
    readonly isEscaped?: boolean;
}
```

#### TelemetryScope.track

`track` records what a person did, and `visit` records what a person opened.

```ts
/** Record a person opening a note and sharing it with the space. */
export function shareNote(environment: Environment) {
    const { track, visit } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    visit("/notes/:id", { path: "/notes/1" });
    track("page.shared", { audience: "space" });
}
```

### Attributes

Attributes describe work by identifiers, types, field names, operators, sizes and counts.
People who may not read an object can read a space's telemetry, so what people write stays out of names, attributes and error messages: titles, text, comments, searched words and the values of filters.

| Record                 | As                                               |
| ---------------------- | ------------------------------------------------ |
| an object              | its type and identifier                          |
| a text or a search     | its length                                       |
| a filter               | `Condition.mask`, such as `{"title":{"eq":"?"}}` |
| a view a person opened | its route pattern and path                       |

### Meters

`defineMeter` declares a `Meter`: a measure of what a space uses, priced apart by attribute value.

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

`defineMeter` parses the definition with `MeterMetadata`, so a wrong field fails when the module loads.

```ts excerpt src/meter/meter.ts
export const MeterMetadata = schema.object({
    /** The package-local name. */
    name: DeclarationName,
    /** What the meter counts. */
    description: Message,
    /** How the meter folds a period's events. */
    aggregation: MeterAggregation,
    /** The unit of an event's value, such as request or byte. */
    unit: schema.string().min(1),
    /** The attributes its events carry, each with the values it takes, priced apart. */
    attributes: schema.record(schema.string().min(1), MeterAttribute),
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

### Exporters

`startTelemetry` starts a program's OpenTelemetry SDK once, and `OtlpExporter.http` exports OTLP/JSON through a fetch.
`RatioSampler` samples 1 in 100 traces by default; `TailSampler` samples every failed or slow trace, visit and action.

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

## Examples

### Test a captured exception

`TestTelemetry` reads the exceptions a simulation recorded.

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

### Count a span in a test

`SimulatedTelemetry.counts()` returns the count and seconds of each histogram, in all and by target.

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

### Print the span tree of a test

Setting `"DESTACK_TELEMETRY"` to `tree` prints the span tree of each test world with world and host time, and its histograms with p50 and p95.

```sh
DESTACK_TELEMETRY=tree bun run test tests/apply.test.ts
```

### Benchmark a change

`destack test --tier bench` reports host seconds per operation with p50 and p95, and each histogram's count per operation, for benchstat.

```sh
destack test --tier bench
benchstat node_modules/.cache/destack/bench/main/database-sqlite.txt node_modules/.cache/destack/bench/current/database-sqlite.txt
```

## Conventions

### Signal names

Signals follow OpenTelemetry's semantic conventions, and a package's own names start with its scope.
Spans and logs have identifiers, and metrics leave them out, so each metric has a bounded set of series.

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

A level sets who acts on a record, and whether a process prints it.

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
| a server handles a request                 | a span, with the request's outcome as attributes    |
| a failure reaches its owner                | one exception, captured by the owner                |
| a record refers to a user, space or object | the identifier, without secrets or personal content |

### Copy

Meters follow the copy conventions of [`@destack/locale`](../locale#copy), since usage pages show them.

| Text              | Shape          | Write               |
| ----------------- | -------------- | ------------------- |
| meter description | what it counts | "Requests to apps." |
