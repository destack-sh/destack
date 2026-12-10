import {
    InMemoryLogRecordExporter,
    LoggerProvider,
    type LogRecordProcessor,
    type ReadableLogRecord,
    SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import {
    type DataPoint,
    DataPointType,
    type Histogram,
    MeterProvider,
    MetricReader,
    type ResourceMetrics,
} from "@opentelemetry/sdk-metrics";
import {
    type ReadableSpan,
    type Span,
    type SpanProcessor,
    TracerProvider,
} from "@opentelemetry/sdk-trace";
import type { ContextManager, TextMapPropagator } from "@opentelemetry/api";
import { SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { type Resource, resourceFromAttributes } from "@opentelemetry/resources";
import { Clock } from "../clock/clock.ts";
import type { Random } from "../random/random.ts";
import { TraceIdGenerator } from "./generator.ts";
import { type Telemetry, W3C_PROPAGATOR } from "./telemetry.ts";
import { SpanPath } from "./span.ts";
import { StatementShape } from "./statement.ts";
import { EXCEPTION_EVENT, exceptionCauses } from "./exception.ts";
import { STATE_ATTRIBUTE } from "./state.ts";
import { recordSpanDuration } from "./runner.ts";
import { type HostTime, SpanTable } from "./table.ts";

/** The span attribute counting the statements run inside a span, as the database totals them. */
const STATEMENTS = "db.client.operation.count";

/** The span attribute listing the statements a span ran itself by shape: `3 SELECT note`. */
const TABLES = "db.client.operation.tables";

/** The name of the statements no ended span ran itself, in spans still running or in none. */
const OUTSIDE = "outside spans";

/** The histogram of the statements' time, by database, operation and table. */
const DURATION = "db.client.operation.duration";

/** The histogram of the statements' engine time, apart from preparing them. */
const EXECUTION = "destack.db.client.execution.duration";

/** The histogram of the statements' prepares. */
const PREPARE = "destack.db.client.prepare.duration";

/** The operation of a transaction, whose time spans its statements'. */
const TRANSACTION = "TRANSACTION";

/** The milliseconds in a second, as OpenTelemetry records durations in seconds. */
const MILLISECONDS_PER_SECOND = 1000;

/** The nanoseconds in a millisecond, as OpenTelemetry's times carry nanoseconds. */
const NANOSECONDS_PER_MILLISECOND = 1_000_000;

/** One name path of the span tree: how many spans it has and their world and host time. */
interface SpanTotals {
    /** The spans on the path. */
    count: number;
    /** Their summed world milliseconds, as the simulated clock reads them. */
    world: number;
    /** Their summed host milliseconds, as the machine spent them. */
    host: number;
    /** Their host times, whose union is the time they were busy. */
    readonly times: HostTime[];
    /** The statements run inside them, nested spans included. */
    statements: number;
    /** The paths below, by span name. */
    readonly children: Map<string, SpanTotals>;
}

/** How many statements ran under a name, such as their shape or the span running them. */
export interface StatementCount {
    /** The shape, such as `INSERT destack__log`, or the span path, such as `apply>run`. */
    readonly name: string;
    /** The statements. */
    readonly count: number;
}

/** How many statements of a shape ran, and the host seconds they took in their turns. */
export interface StatementTime {
    /** The shape, such as `INSERT destack__log`. */
    readonly name: string;
    /** The statements. */
    readonly count: number;
    /** The host seconds from each statement's turn starting to its result. */
    readonly seconds: number;
    /** The host seconds the engine executed them, apart from preparing them. */
    readonly execution: number;
    /** The prepares of their texts. */
    readonly prepares: number;
    /** The host seconds the prepares took. */
    readonly preparation: number;
}

/** A metric reader the world collects from on demand, beside no timer. */
class CollectedMetrics extends MetricReader {
    /** Flush nothing, as collections happen on demand. */
    protected override async onForceFlush(): Promise<void> {}

    /** Stop nothing, as no timer runs. */
    protected override async onShutdown(): Promise<void> {}
}

/** Rejects once a package of the world captures its first exception. */
class ExceptionWatch implements LogRecordProcessor {
    /** Rejected with the first captured exception, never resolved. */
    readonly failed: Promise<never>;
    /** Reject the watch. */
    readonly #reject: (error: Error) => void;

    /** Watch for the first exception, observing the rejection so it never goes unhandled. */
    constructor() {
        // hold the rejection, observed once so an unwatched world raises nothing
        const { promise, reject } = Promise.withResolvers<never>();
        promise.catch(() => undefined);
        this.failed = promise;
        this.#reject = reject;
    }

    /** Reject on a captured exception's record. */
    onEmit(record: Parameters<LogRecordProcessor["onEmit"]>[0]): void {
        if (record.eventName === EXCEPTION_EVENT) {
            const { attributes } = record;
            this.#reject(
                new Error(
                    `the world captured exception '${String(attributes["exception.type"])}': '${String(attributes["exception.message"])}'`,
                ),
            );
        }
    }

    /** Flush nothing. */
    forceFlush(): Promise<void> {
        return Promise.resolve();
    }

    /** Stop nothing. */
    shutdown(): Promise<void> {
        return Promise.resolve();
    }
}

/** The telemetry a world records in memory: every span, log record and metric its nodes emit. */
export class SimulatedTelemetry implements Telemetry {
    /** The tracers, recording each ended span. */
    readonly tracers: TracerProvider;
    /** The meters, collected on demand. */
    readonly meters: MeterProvider;
    /** The loggers, recording each record. */
    readonly loggers: LoggerProvider;
    /** The W3C propagator of trace context and baggage. */
    readonly propagator: TextMapPropagator = W3C_PROPAGATOR;
    /** The context active in each node's running work. */
    readonly context: ContextManager = new AsyncLocalStorageContextManager().enable();
    /** The world's clock, which the spans and log records are stamped on. */
    readonly clock: Clock;
    /** The host's clock, which durations read as the world's clock stands still for real work. */
    readonly monotonic: Pick<Clock, "now"> = Clock.monotonic;
    /** The ended spans, column by column, each with its host time when it ran here. */
    readonly #spans = new SpanTable();
    /** The emitted log records. */
    readonly #logs = new InMemoryLogRecordExporter();
    /** The further processors each log record passes through, such as a readback's. */
    readonly #processors: readonly LogRecordProcessor[];
    /** The further processors each ended span passes through, such as a printer's. */
    readonly #spanProcessors: readonly SpanProcessor[];
    /** The readers collecting the world's metrics and each host's. */
    readonly #readers: CollectedMetrics[] = [];
    /** The watch rejecting on the first captured exception. */
    readonly #exceptions = new ExceptionWatch();
    /** The identifiers of every span, drawn from the world's randomness. */
    readonly #identifiers: TraceIdGenerator;
    /** The telemetry of each host, by host name. */
    readonly #hosts = new Map<string, Telemetry>();

    /** Record a world's telemetry in memory, drawing identifiers from its clock and randomness. */
    constructor(environment: {
        readonly clock: Clock;
        readonly random: Random;
        readonly processors?: readonly LogRecordProcessor[];
        readonly spanProcessors?: readonly SpanProcessor[];
    }) {
        // set the clock and the further processors, and record every span, record and metric in memory
        this.clock = environment.clock;
        this.#processors = environment.processors ?? [];
        this.#spanProcessors = environment.spanProcessors ?? [];
        this.#identifiers = new TraceIdGenerator(environment);
        const providers = this.#providers(resourceFromAttributes({}));
        this.tracers = providers.tracers;
        this.meters = providers.meters;
        this.loggers = providers.loggers;
    }

    /** Reject once a package of the world captures its first exception, never resolving. */
    get failed(): Promise<never> {
        return this.#exceptions.failed;
    }

    /** Read a host's telemetry, whose signals name the host and land in the world's telemetry. */
    host(name: string): Telemetry {
        // reuse the host's telemetry
        const known = this.#hosts.get(name);
        if (known !== undefined) {
            return known;
        }

        // name the host on its providers' resource as OpenTelemetry's `host.name`, and as the service a trace viewer shows
        const providers = this.#providers(
            resourceFromAttributes({ "host.name": name, "service.name": name }),
        );
        const telemetry: Telemetry = {
            ...providers,
            propagator: this.propagator,
            context: this.context,
            clock: this.clock,
            monotonic: this.monotonic,
            ingest: (spans) => this.#ingest(spans, providers.meters),
        };
        this.#hosts.set(name, telemetry);

        return telemetry;
    }

    /** Take another process's ended spans into the readback, recording their durations. */
    ingest(spans: readonly ReadableSpan[]): void {
        this.#ingest(spans, this.meters);
    }

    /** Make providers on a resource, recording into the world's spans, records and metrics. */
    #providers(resource: Resource): {
        readonly tracers: TracerProvider;
        readonly meters: MeterProvider;
        readonly loggers: LoggerProvider;
    } {
        const reader = new CollectedMetrics();
        this.#readers.push(reader);

        return {
            tracers: new TracerProvider({
                idGenerator: this.#identifiers,
                resource,
                spanProcessors: [this.#spans, ...this.#spanProcessors],
            }),
            meters: new MeterProvider({ resource, readers: [reader] }),
            loggers: new LoggerProvider({
                resource,
                processors: [
                    new SimpleLogRecordProcessor({ exporter: this.#logs }),
                    this.#exceptions,
                    ...this.#processors,
                ],
            }),
        };
    }

    /** Take another process's ended spans, recording their durations on some meters. */
    #ingest(spans: readonly ReadableSpan[], meters: MeterProvider): void {
        for (const span of spans) {
            this.#spans.add(span, undefined);
            recordSpanDuration(meters, span);
            for (const processor of this.#spanProcessors) {
                processor.onEnd(span);
            }
        }
    }

    /** The spans ended so far, oldest first. */
    get spans(): readonly ReadableSpan[] {
        return Array.from({ length: this.#spans.length }, (_, index) => this.#spans.span(index));
    }

    /** The spans ended so far on the host's clock, as a trace viewer lays them out. */
    get hostSpans(): readonly ReadableSpan[] {
        return Array.from({ length: this.#spans.length }, (_, index) =>
            this.#spans.hostSpan(index),
        );
    }

    /** The host milliseconds in which some span ran, counting overlaps once. */
    get busy(): number {
        return SimulatedTelemetry.#busy(this.#hostTimes());
    }

    /** List the running spans, oldest first, each with its host time so far in milliseconds. */
    running(): { readonly span: Span; readonly elapsed: number }[] {
        return this.#spans.running();
    }

    /** The log records emitted so far, oldest first. */
    get logs(): readonly ReadableLogRecord[] {
        return this.#logs.getFinishedLogRecords();
    }

    /** Collect the metrics recorded so far, the world's and each host's. */
    async metrics(): Promise<readonly ResourceMetrics[]> {
        const collected = await Promise.all(this.#readers.map((reader) => reader.collect()));

        return collected.map(({ resourceMetrics }) => resourceMetrics);
    }

    /** Describe the spans as a tree of name paths with world and host time, then histograms. */
    async describe(): Promise<string> {
        // sum the spans along their name paths from their roots, a linked span below its first recorded cause
        const { spans } = this;
        const root: SpanTotals = {
            count: 0,
            world: 0,
            host: 0,
            times: [],
            statements: 0,
            children: new Map(),
        };
        for (const [index, span] of spans.entries()) {
            const names: string[] = [];
            for (let current: ReadableSpan | undefined = span; current !== undefined;) {
                names.unshift(SpanPath.label(current.name, current.attributes));
                const cause: string | undefined = current.links[0]?.context.spanId;
                const parent: string | undefined =
                    cause !== undefined && this.#spans.indexOf(cause) !== undefined
                        ? cause
                        : current.parentSpanContext?.spanId;
                const at: number | undefined =
                    parent === undefined ? undefined : this.#spans.indexOf(parent);
                current = at === undefined ? undefined : spans[at];
            }
            let path = root;
            for (const name of names) {
                let child = path.children.get(name);
                if (child === undefined) {
                    child = {
                        count: 0,
                        world: 0,
                        host: 0,
                        times: [],
                        statements: 0,
                        children: new Map(),
                    };
                    path.children.set(name, child);
                }
                path = child;
            }
            const [seconds, nanoseconds] = span.duration;
            path.count += 1;
            path.world +=
                seconds * MILLISECONDS_PER_SECOND + nanoseconds / NANOSECONDS_PER_MILLISECOND;
            const time = this.#spans.hostTime(index);
            path.host += time === undefined ? 0 : time.end - time.start;
            if (time !== undefined) {
                path.times.push(time);
            }
            const statements = span.attributes[STATEMENTS];
            path.statements += typeof statements === "number" ? statements : 0;
        }

        // write the paths, the costliest first, then each histogram's count and summed milliseconds
        const lines = ["spans: count, world ms, host ms, busy ms, statements"];
        SimulatedTelemetry.#write(root, 0, lines);

        // write the states each thing that reports one went through, by its name, oldest first
        const states = new Map<string, string[]>();
        for (const record of this.logs) {
            const name = record.attributes[STATE_ATTRIBUTE];
            if (typeof name === "string") {
                const values = Object.entries(record.attributes)
                    .filter(([key]) => key !== STATE_ATTRIBUTE)
                    .map(([key, value]) => `${key}=${String(value)}`);
                const [seconds, nanoseconds] = record.hrTime;
                const at = new Date(
                    seconds * MILLISECONDS_PER_SECOND + nanoseconds / NANOSECONDS_PER_MILLISECOND,
                );
                const changes = states.get(name) ?? [];
                changes.push(`    ${at.toISOString()} ${values.join(" ")}`);
                states.set(name, changes);
            }
        }
        lines.push("states: each thing's changes, oldest first");
        for (const [name, changes] of states) {
            lines.push(`  ${name}`, ...changes);
        }

        // write each captured exception once with how often it was captured
        const exceptions = new Map<string, number>();
        for (const record of this.logs.filter((each) => each.eventName === EXCEPTION_EVENT)) {
            const type = String(record.attributes["exception.type"]);
            const message = String(record.attributes["exception.message"]);
            const tags = Object.entries(record.attributes)
                .filter(([name]) => name.startsWith("tag.") || name === "destack.key")
                .map(([name, value]) => `${name.replace("tag.", "")}=${String(value)}`);
            const scope = [record.instrumentationScope.name, ...tags].join(" ");
            const key = `${type}: ${message} (${scope})`;
            exceptions.set(key, (exceptions.get(key) ?? 0) + 1);
        }
        // write each failed span's name and status once with how often it failed
        const failed = new Map<string, number>();
        for (const span of spans.filter((each) => each.status.code === SpanStatusCode.ERROR)) {
            const label = SpanPath.label(span.name, span.attributes);
            const raised = span.events.find((event) => event.name === EXCEPTION_EVENT);
            const raisedMessage = raised?.attributes?.["exception.message"];
            const message = typeof raisedMessage === "string" ? raisedMessage : span.status.message;
            const stack = raised?.attributes?.["exception.stacktrace"];
            const causes = typeof stack === "string" ? exceptionCauses(stack) : [];
            const failure = message === undefined ? label : `${label}: ${message}`;
            const key = [failure, ...causes].join(" <- ");
            failed.set(key, (failed.get(key) ?? 0) + 1);
        }
        lines.push("failed spans: count, span and status");
        for (const [span, count] of failed) {
            lines.push(`  ×${count}  ${span}`);
        }
        lines.push("exceptions: count, type, message, capturing scope and tags");
        for (const [exception, count] of exceptions) {
            lines.push(`  ×${count}  ${exception}`);
        }
        lines.push("histograms: count, total, p50, p95, in ms for durations, by target");
        for (const { metrics } of (await this.metrics()).flatMap((each) => each.scopeMetrics)) {
            for (const metric of metrics) {
                if (metric.dataPointType === DataPointType.HISTOGRAM) {
                    const scale = metric.descriptor.unit === "s" ? MILLISECONDS_PER_SECOND : 1;
                    SimulatedTelemetry.#writeHistogram(
                        metric.descriptor.name,
                        metric.dataPoints,
                        scale,
                        lines,
                    );
                }
            }
        }

        return lines.join("\n");
    }

    /** Write a histogram's totals, then each group of points by target. */
    static #writeHistogram(
        name: string,
        points: readonly DataPoint<Histogram>[],
        scale: number,
        lines: string[],
    ): void {
        // merge the points by target
        const groups = new Map<string, Histogram[]>();
        for (const point of points) {
            const target = SpanPath.target(point.attributes);
            groups.set(target, [...(groups.get(target) ?? []), point.value]);
        }

        // write the whole, then the groups, the costliest first
        lines.push(`  ${name}  ${SimulatedTelemetry.#summary([...groups.values()].flat(), scale)}`);
        const ordered = [...groups].toSorted(([, left], [, right]) => summed(right) - summed(left));
        for (const [target, values] of groups.size > 1 ? ordered : []) {
            lines.push(
                `    ${target || "(unnamed)"}  ${SimulatedTelemetry.#summary(values, scale)}`,
            );
        }
    }

    /** Summarise histogram values: their count, total and estimated median and 95th percentile. */
    static #summary(values: readonly Histogram[], scale: number): string {
        // read the count and total, then estimate the quantiles from the buckets
        const count = values.reduce((sum, value) => sum + value.count, 0);
        const total = summed(values) * scale;
        const p50 = percentile(values, 0.5) * scale;
        const p95 = percentile(values, 0.95) * scale;

        return `${count}  ${total.toFixed(0)}  ${p50.toFixed(1)}  ${p95.toFixed(1)}`;
    }

    /** Write a path's children, the busiest first, indented by depth. */
    static #write(path: SpanTotals, depth: number, lines: string[]): void {
        // write the busiest paths first
        const children = [...path.children]
            .map(([name, child]) => ({
                name,
                child,
                busy: SimulatedTelemetry.#busy(child.times),
            }))
            .toSorted((left, right) => right.busy - left.busy);
        for (const { name, child, busy } of children) {
            const indent = "  ".repeat(depth + 1);
            lines.push(
                `${indent}${name}  ×${child.count}  ${child.world.toFixed(0)}  ${child.host.toFixed(0)}  ${busy.toFixed(0)}  ${child.statements}`,
            );
            SimulatedTelemetry.#write(child, depth + 1, lines);
        }
    }

    /** List the host times of the spans that ran here. */
    #hostTimes(): HostTime[] {
        return Array.from({ length: this.#spans.length }, (_, index) =>
            this.#spans.hostTime(index),
        ).filter((time) => time !== undefined);
    }

    /** Measure the time some host times were busy, counting overlaps once. */
    static #busy(times: readonly HostTime[]): number {
        // merge the times in start order, adding each gap-free run once
        let busy = 0;
        let start = Number.NEGATIVE_INFINITY;
        let end = Number.NEGATIVE_INFINITY;
        for (const time of times.toSorted((left, right) => left.start - right.start)) {
            // extend the run when the time overlaps it
            if (time.start <= end) {
                end = Math.max(end, time.end);
            }
            // close the run, if any, and open the next one
            else {
                busy += Number.isFinite(start) ? end - start : 0;
                start = time.start;
                end = time.end;
            }
        }

        return Number.isFinite(start) ? busy + end - start : 0;
    }

    /** Count and time the statements by shape, their operation and table, the most first. */
    async shapes(): Promise<StatementTime[]> {
        // add each database's points of the statements' histograms under their shape, apart from transactions
        const counts = new Map<string, StatementTime>();
        for (const { metrics } of (await this.metrics()).flatMap((each) => each.scopeMetrics)) {
            for (const metric of metrics) {
                const { name } = metric.descriptor;
                if (
                    (name === DURATION || name === EXECUTION || name === PREPARE) &&
                    metric.dataPointType === DataPointType.HISTOGRAM
                ) {
                    for (const { attributes, value } of metric.dataPoints) {
                        // name the shape by its operation and table, a query without either by its kind
                        const shape = StatementShape.of(attributes);
                        if (attributes["db.operation.name"] !== TRANSACTION) {
                            const known = counts.get(shape) ?? {
                                name: shape,
                                count: 0,
                                seconds: 0,
                                execution: 0,
                                prepares: 0,
                                preparation: 0,
                            };
                            const sum = value.sum ?? 0;

                            // add a duration point's statements and time
                            if (name === DURATION) {
                                counts.set(shape, {
                                    ...known,
                                    count: known.count + value.count,
                                    seconds: known.seconds + sum,
                                });
                            }
                            // add an execution point's engine time
                            else if (name === EXECUTION) {
                                counts.set(shape, { ...known, execution: known.execution + sum });
                            }
                            // add a prepare point's prepares and their time
                            else {
                                counts.set(shape, {
                                    ...known,
                                    prepares: known.prepares + value.count,
                                    preparation: known.preparation + sum,
                                });
                            }
                        }
                    }
                }
            }
        }

        return [...counts.values()].toSorted((left, right) => right.count - left.count);
    }

    /** Count each ended span's own statements by caller, name and shape, the rest apart. */
    async statements(): Promise<StatementCount[]> {
        // count each ended span's own statements under its caller's label, its own and their shape
        const { spans } = this;
        const counts = new Map<string, number>();
        const spanned = new Map<string, number>();
        for (const span of spans) {
            const listed = span.attributes[TABLES];
            if (typeof listed === "string" && listed !== "") {
                // label the span below its caller, as a transaction runs for its caller
                const parent = span.parentSpanContext?.spanId;
                const at = parent === undefined ? undefined : this.#spans.indexOf(parent);
                const caller = at === undefined ? undefined : spans[at];
                const label = SpanPath.label(span.name, span.attributes);
                const name =
                    caller === undefined
                        ? label
                        : `${SpanPath.label(caller.name, caller.attributes)}>${label}`;

                // add each shape's count, listed as its count, a space and its shape
                for (const entry of listed.split(", ")) {
                    const space = entry.indexOf(" ");
                    const count = Number(entry.slice(0, space));
                    const shape = entry.slice(space + 1);
                    const key = `${name}: ${shape}`;
                    counts.set(key, (counts.get(key) ?? 0) + count);
                    spanned.set(shape, (spanned.get(shape) ?? 0) + count);
                }
            }
        }

        // count the rest of each shape outside the ended spans
        for (const { name, count } of await this.shapes()) {
            const outside = count - (spanned.get(name) ?? 0);
            if (outside > 0) {
                counts.set(`${OUTSIDE}: ${name}`, outside);
            }
        }

        return SimulatedTelemetry.#ranked(counts);
    }

    /** List counts by name, the most first. */
    static #ranked(counts: ReadonlyMap<string, number>): StatementCount[] {
        return [...counts]
            .map(([name, count]) => ({ name, count }))
            .toSorted((left, right) => right.count - left.count);
    }

    /** Count each sum, and each histogram's records and sum, in all and by target. */
    async counts(): Promise<Record<string, number>> {
        // add each measurement under its key
        const counts: Record<string, number> = {};
        const add = (key: string, value: number) => {
            counts[key] = (counts[key] ?? 0) + value;
        };
        for (const { metrics } of (await this.metrics()).flatMap((each) => each.scopeMetrics)) {
            for (const metric of metrics) {
                // count a histogram's records and sum, in all and by target
                const { name, unit } = metric.descriptor;
                if (metric.dataPointType === DataPointType.HISTOGRAM) {
                    const sum = unit === "s" ? "seconds" : "sum";
                    for (const point of metric.dataPoints) {
                        const target = SpanPath.target(point.attributes);
                        add(`${name}.count`, point.value.count);
                        add(`${name}.${sum}`, point.value.sum ?? 0);
                        if (target !== "") {
                            add(`${name}.count.${target}`, point.value.count);
                            add(`${name}.${sum}.${target}`, point.value.sum ?? 0);
                        }
                    }
                }
                // add up a sum
                else if (metric.dataPointType === DataPointType.SUM) {
                    for (const point of metric.dataPoints) {
                        add(name, point.value);
                    }
                }
            }
        }

        return counts;
    }
}

/** Add up the sums of some histogram values. */
function summed(values: readonly Histogram[]): number {
    return values.reduce((sum, value) => sum + (value.sum ?? 0), 0);
}

/** Estimate a quantile of some histogram values by interpolating within their merged buckets. */
function percentile(values: readonly Histogram[], quantile: number): number {
    // merge the bucket counts, which share their boundaries
    const first = values[0];
    if (first === undefined) {
        return 0;
    }
    const { boundaries } = first.buckets;
    const counts = first.buckets.counts.map((_, index) =>
        values.reduce((sum, value) => sum + (value.buckets.counts[index] ?? 0), 0),
    );
    const count = counts.reduce((sum, each) => sum + each, 0);

    // find the bucket the quantile falls in, and interpolate between its bounds
    const target = quantile * count;
    let seen = 0;
    for (const [index, inBucket] of counts.entries()) {
        if (seen + inBucket >= target && inBucket > 0) {
            const lower = index === 0 ? 0 : (boundaries[index - 1] ?? 0);
            const upper =
                boundaries[index] ?? Math.max(...values.map((value) => value.max ?? lower));

            return lower + ((target - seen) / inBucket) * (upper - lower);
        }
        seen += inBucket;
    }

    return 0;
}
