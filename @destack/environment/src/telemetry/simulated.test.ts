import { ROOT_CONTEXT, trace } from "@opentelemetry/api";
import { hrTimeToMilliseconds } from "@opentelemetry/core";
import { expect, test } from "@destack/test";
import { SimulatedClock } from "../clock/simulated.ts";
import { SimulatedRandom } from "../random/simulated.ts";
import { EXCEPTION_EVENT } from "./exception.ts";
import { SimulatedTelemetry } from "./simulated.ts";

test("count histogram records", async () => {
    // record three selects of one table, an insert into another, a statement of neither and a request
    const telemetry = new SimulatedTelemetry({
        clock: SimulatedClock.owned(0).clock,
        random: new SimulatedRandom(1),
    });
    const meter = telemetry.meters.getMeter("test");
    const statements = meter.createHistogram("db.client.operation.duration", { unit: "s" });
    const select = {
        "db.namespace": "main.db",
        "db.operation.name": "SELECT",
        "db.collection.name": "note",
    };
    for (const duration of [1, 2, 3]) {
        statements.record(duration, select);
    }
    statements.record(1, {
        "db.namespace": "memory",
        "db.operation.name": "INSERT",
        "db.collection.name": "task",
    });
    statements.record(1, { "db.system.name": "sqlite" });
    meter
        .createHistogram("rpc.server.call.duration", { unit: "s" })
        .record(5, { "rpc.method": "get" });

    // count and add up every histogram, and each target apart, a statement naming none only in all
    expect(await telemetry.counts()).toEqual({
        "db.client.operation.duration.count": 5,
        "db.client.operation.duration.seconds": 8,
        "db.client.operation.duration.count.main.db:SELECT:note": 3,
        "db.client.operation.duration.seconds.main.db:SELECT:note": 6,
        "db.client.operation.duration.count.memory:INSERT:task": 1,
        "db.client.operation.duration.seconds.memory:INSERT:task": 1,
        "rpc.server.call.duration.count": 1,
        "rpc.server.call.duration.seconds": 5,
        "rpc.server.call.duration.count.get": 1,
        "rpc.server.call.duration.seconds.get": 5,
    });
});

/** Record one select statement on a telemetry. */
function recordSelect(telemetry: SimulatedTelemetry): void {
    telemetry.meters
        .getMeter("test")
        .createHistogram("db.client.operation.duration", { unit: "s" })
        .record(1, { "db.operation.name": "SELECT" });
}

test("count another process's metrics as it last reported them", async () => {
    // record a statement in a world, and two in a page's process, reported once after each
    const options = { clock: SimulatedClock.owned(0).clock, random: new SimulatedRandom(1) };
    const world = new SimulatedTelemetry(options);
    const page = new SimulatedTelemetry(options);
    recordSelect(world);
    recordSelect(page);
    world.receive("page", await page.metrics());
    recordSelect(page);
    world.receive("page", await page.metrics());

    // count the world's statement and the page's two, its earlier report replaced
    expect(await world.counts()).toEqual({
        "db.client.operation.duration.count": 3,
        "db.client.operation.duration.seconds": 3,
        "db.client.operation.duration.count.SELECT": 3,
        "db.client.operation.duration.seconds.SELECT": 3,
    });
});

test("count and time statements by shape across databases", async () => {
    // record selects of one table on two databases with their engine time and a prepare, an insert,
    //  a transaction and a statement of neither
    const telemetry = new SimulatedTelemetry({
        clock: SimulatedClock.owned(0).clock,
        random: new SimulatedRandom(1),
    });
    const meter = telemetry.meters.getMeter("test");
    const statements = meter.createHistogram("db.client.operation.duration", { unit: "s" });
    const select = { "db.operation.name": "SELECT", "db.collection.name": "note" };
    for (const namespace of ["main.db", "main.db", "space.db"]) {
        statements.record(1, { "db.namespace": namespace, ...select });
    }
    meter.createHistogram("destack.db.client.execution.duration", { unit: "s" }).record(2, select);
    meter.createHistogram("destack.db.client.prepare.duration", { unit: "s" }).record(0.5, select);
    statements.record(1, { "db.operation.name": "INSERT", "db.collection.name": "task" });
    statements.record(1, { "db.operation.name": "TRANSACTION" });
    statements.record(1, { "db.operation.name": "PRAGMA" });

    // count and time the shapes with their engine time and prepares, the most first, without transactions
    expect(await telemetry.shapes()).toEqual([
        { name: "SELECT note", count: 3, seconds: 3, execution: 2, prepares: 1, preparation: 0.5 },
        { name: "INSERT task", count: 1, seconds: 1, execution: 0, prepares: 0, preparation: 0 },
        { name: "PRAGMA", count: 1, seconds: 1, execution: 0, prepares: 0, preparation: 0 },
    ]);
});

test("count the statements each span ran itself, by its caller, the rest outside spans", async () => {
    // run two selects in a transaction below an apply, an insert in the apply, and a select in no span
    const telemetry = new SimulatedTelemetry({
        clock: SimulatedClock.owned(0).clock,
        random: new SimulatedRandom(1),
    });
    const statements = telemetry.meters
        .getMeter("test")
        .createHistogram("db.client.operation.duration", { unit: "s" });
    const select = { "db.operation.name": "SELECT", "db.collection.name": "note" };
    const insert = { "db.operation.name": "INSERT", "db.collection.name": "task" };
    for (const attributes of [select, select, insert, select]) {
        statements.record(1, attributes);
    }
    const tracer = telemetry.tracers.getTracer("test");
    const tables = "destack.db.statement.shapes";
    const apply = tracer.startSpan("apply", { attributes: { [tables]: "1 INSERT task" } });
    const below = trace.setSpan(ROOT_CONTEXT, apply);
    tracer.startSpan("run", { attributes: { [tables]: "2 SELECT note" } }, below).end();
    apply.end();

    // attribute each span's own statements to its caller and its name, and the select in no span apart
    expect(await telemetry.statements()).toEqual([
        { name: "apply>run: SELECT note", count: 2 },
        { name: "apply: INSERT task", count: 1 },
        { name: "outside spans: SELECT note", count: 1 },
    ]);
});

test("place linked spans", async () => {
    // end a cause, a span linked to it below another parent, and a span linked to a cause never recorded
    const telemetry = new SimulatedTelemetry({
        clock: SimulatedClock.owned(0).clock,
        random: new SimulatedRandom(1),
    });
    const tracer = telemetry.tracers.getTracer("test");
    const cause = tracer.startSpan("commit");
    cause.end();
    const parent = tracer.startSpan("start");
    const below = trace.setSpan(ROOT_CONTEXT, parent);
    tracer.startSpan("pass", { links: [{ context: cause.spanContext() }] }, below).end();
    const absent = { traceId: "1".repeat(32), spanId: "2".repeat(16), traceFlags: 1 };
    tracer.startSpan("follow", { links: [{ context: absent }] }, below).end();
    parent.end();

    // read each span's path from the tree's indented names
    const described = await telemetry.describe();
    const paths: string[] = [];
    const open: string[] = [];
    for (const line of described.split("\n").slice(1, 5)) {
        const name = line.slice(0, line.indexOf("  ×"));
        const depth = (name.length - name.trimStart().length) / 2 - 1;
        open.length = depth;
        open.push(name.trim());
        paths.push(open.join(" > "));
    }
    expect(paths.toSorted()).toEqual(["commit", "commit > pass", "start", "start > follow"]);
});

test("count overlapping spans once as busy", () => {
    // end an outer span around an inner one, then a span after both
    const telemetry = new SimulatedTelemetry({
        clock: SimulatedClock.owned(0).clock,
        random: new SimulatedRandom(1),
    });
    const tracer = telemetry.tracers.getTracer("test");
    const outer = tracer.startSpan("outer");
    tracer.startSpan("inner", {}, trace.setSpan(ROOT_CONTEXT, outer)).end();
    outer.end();
    tracer.startSpan("after").end();

    // count the outer and the later span on the host's clock, the inner within the outer
    const durations = new Map(
        telemetry.hostSpans.map((span) => [span.name, hrTimeToMilliseconds(span.duration)]),
    );
    const expected =
        (durations.get("outer") ?? Number.NaN) + (durations.get("after") ?? Number.NaN);

    // allow the four ends' rounding to whole nanoseconds in the spans' durations, 2 ns at most
    expect(telemetry.busy).toBeCloseTo(expected, 5);
});

test("name each host on its signals", async () => {
    // emit a span, a record and a metric from two hosts and from the world itself
    const telemetry = new SimulatedTelemetry({
        clock: SimulatedClock.owned(0).clock,
        random: new SimulatedRandom(1),
    });
    const emitters = [telemetry.host("home"), telemetry.host("laptop"), telemetry];
    for (const [index, emitter] of emitters.entries()) {
        emitter.tracers.getTracer("test").startSpan(`span ${index}`).end();
        emitter.loggers.getLogger("test").emit({ body: `record ${index}` });
        emitter.meters
            .getMeter("test")
            .createCounter("count")
            .add(index + 1);
    }

    // read every signal back with the host it names, the world's naming none, and reuse each host's telemetry
    const metrics = await telemetry.metrics();
    expect({
        spans: telemetry.spans.map((span) => [span.name, hostOf(span.resource.attributes)]),
        logs: telemetry.logs.map((record) => [record.body, hostOf(record.resource.attributes)]),
        metrics: metrics.flatMap((each) =>
            each.scopeMetrics.map((scope) => [
                scope.metrics[0]?.dataPoints[0]?.value,
                hostOf(each.resource.attributes),
            ]),
        ),
        isReused: telemetry.host("home") === emitters[0],
    }).toEqual({
        spans: [
            ["span 0", "home"],
            ["span 1", "laptop"],
            ["span 2", null],
        ],
        logs: [
            ["record 0", "home"],
            ["record 1", "laptop"],
            ["record 2", null],
        ],
        metrics: [
            [3, null],
            [1, "home"],
            [2, "laptop"],
        ],
        isReused: true,
    });
});

/** Read the host a signal's resource names, null for the world's own. */
function hostOf(attributes: Record<string, unknown>): unknown {
    return attributes["host.name"] ?? null;
}

test("reject at the first exception", async () => {
    // record an ordinary record, then an exception a host captures
    const telemetry = new SimulatedTelemetry({
        clock: SimulatedClock.owned(0).clock,
        random: new SimulatedRandom(1),
    });
    const logger = telemetry.host("home").loggers.getLogger("test");
    logger.emit({ body: "started" });
    logger.emit({
        eventName: EXCEPTION_EVENT,
        attributes: { "exception.type": "TypeError", "exception.message": "it broke" },
    });

    expect(await telemetry.failed.catch((error: unknown) => error)).toEqual(
        new Error("the world captured exception 'TypeError': 'it broke'"),
    );
});
