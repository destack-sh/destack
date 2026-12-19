import { type Attributes, type HrTime, ValueType } from "@opentelemetry/api";
import { hrTimeDuration } from "@opentelemetry/core";
import {
    JsonLogsSerializer,
    JsonMetricsSerializer,
    JsonTraceSerializer,
} from "@opentelemetry/otlp-transformer";
import { resourceFromAttributes } from "@opentelemetry/resources";
import type { ReadableLogRecord } from "@opentelemetry/sdk-logs";
import {
    AggregationTemporality,
    DataPointType,
    type DataPoint,
    type MetricData,
    type ResourceMetrics,
} from "@opentelemetry/sdk-metrics";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import type { SimulatedTelemetry } from "@destack/environment/simulation";
import { schema } from "@destack/schema";
import { StackFrame } from "@destack/package/stack";
import { TelemetryError } from "../error/error.ts";
import { FRAMES_ATTRIBUTE, type OtlpSignal } from "./exporter.ts";

/** The OTLP aggregation temporality of deltas, any other being cumulative. */
const OTLP_DELTA = 1;

/** The resource attributes a forwarding machine sets, by emitter field. */
export const EMITTER_ATTRIBUTES = {
    installation: "destack.installation.id",
    instance: "service.instance.id",
    build: "destack.build.manifest",
    person: "enduser.id",
    address: "client.address",
    userAgent: "user_agent.original",
} as const;

/** The field holding an export's resource groups, by signal. */
const RESOURCE_GROUPS = {
    logs: "resourceLogs",
    traces: "resourceSpans",
    metrics: "resourceMetrics",
} as const;

/** A 64-bit integer in OTLP/JSON: a decimal string or a number. */
const Integer = schema.union([schema.string().regex(/^-?\d+$/u), schema.number().int()]);

/** An OTLP attribute value. */
export type OtlpValue = {
    readonly stringValue?: string;
    readonly boolValue?: boolean;
    readonly intValue?: string | number;
    readonly doubleValue?: number;
    readonly bytesValue?: string;
    readonly arrayValue?: { readonly values?: readonly OtlpValue[] };
    readonly kvlistValue?: { readonly values?: readonly OtlpKeyValue[] };
};

/** An OTLP attribute. */
export type OtlpKeyValue = { readonly key: string; readonly value?: OtlpValue };

/** An OTLP attribute value, recursive. */
const OtlpValue: schema.Schema<OtlpValue> = schema.lazy(() =>
    schema.looseObject({
        stringValue: schema.string().exactOptional(),
        boolValue: schema.boolean().exactOptional(),
        intValue: Integer.exactOptional(),
        doubleValue: schema.number().exactOptional(),
        bytesValue: schema.string().exactOptional(),
        arrayValue: schema
            .looseObject({ values: schema.array(OtlpValue).exactOptional() })
            .exactOptional(),
        kvlistValue: schema
            .looseObject({ values: schema.array(OtlpKeyValue).exactOptional() })
            .exactOptional(),
    }),
);

/** An OTLP attribute. */
const OtlpKeyValue: schema.Schema<OtlpKeyValue> = schema.lazy(() =>
    schema.looseObject({ key: schema.string(), value: OtlpValue.exactOptional() }),
);

/** The attributes of a resource or an item. */
const OtlpAttributes = schema.array(OtlpKeyValue).default([]);
/** A record's attributes. */
type OtlpAttributes = schema.Infer<typeof OtlpAttributes>;

/** The resource around a group of items. */
const Resource = schema.looseObject({ attributes: OtlpAttributes }).default({ attributes: [] });

/** The instrumentation scope around a group of items. */
const Scope = schema
    .object({ name: schema.string().default(""), version: schema.string().default("") })
    .default({ name: "", version: "" });

/** A trace identifier, or an empty one for none. */
const OptionalTrace = schema
    .string()
    .regex(/^(?:[0-9a-f]{32})?$/u)
    .exactOptional();

/** A span identifier, or an empty one for none. */
const OptionalSpan = schema
    .string()
    .regex(/^(?:[0-9a-f]{16})?$/u)
    .exactOptional();

/** The attribute holding an exception's resolved frames. */
const FramesEntry = schema.looseObject({
    key: schema.literal(FRAMES_ATTRIBUTE),
    value: schema.looseObject({ stringValue: schema.string() }),
});

/** The attribute holding an exception's raw stack trace. */
const StacktraceEntry = schema.looseObject({
    key: schema.literal("exception.stacktrace"),
    value: schema.looseObject({ stringValue: schema.string() }),
});

/** An OTLP/JSON logs export request. */
export const OtlpLogsRequest = schema.looseObject({
    resourceLogs: schema
        .array(
            schema.looseObject({
                resource: Resource,
                scopeLogs: schema
                    .array(
                        schema.looseObject({
                            scope: Scope,
                            logRecords: schema
                                .array(
                                    schema.looseObject({
                                        timeUnixNano: Integer.exactOptional(),
                                        observedTimeUnixNano: Integer.exactOptional(),
                                        severityNumber: schema
                                            .number()
                                            .int()
                                            .min(0)
                                            .max(24)
                                            .exactOptional(),
                                        eventName: schema.string().exactOptional(),
                                        body: OtlpValue.exactOptional(),
                                        attributes: OtlpAttributes,
                                        traceId: OptionalTrace,
                                        spanId: OptionalSpan,
                                    }),
                                )
                                .default([]),
                        }),
                    )
                    .default([]),
            }),
        )
        .default([]),
});
/** An OTLP/JSON logs export request. */
export type OtlpLogsRequest = schema.Infer<typeof OtlpLogsRequest>;

/** An OTLP/JSON traces export request. */
export const OtlpTracesRequest = schema.looseObject({
    resourceSpans: schema
        .array(
            schema.looseObject({
                resource: Resource,
                scopeSpans: schema
                    .array(
                        schema.looseObject({
                            scope: Scope,
                            spans: schema
                                .array(
                                    schema.looseObject({
                                        traceId: schema.string().regex(/^[0-9a-f]{32}$/u),
                                        spanId: schema.string().regex(/^[0-9a-f]{16}$/u),
                                        parentSpanId: OptionalSpan,
                                        name: schema.string().min(1),
                                        kind: schema.number().int().exactOptional(),
                                        startTimeUnixNano: Integer,
                                        endTimeUnixNano: Integer,
                                        attributes: OtlpAttributes,
                                        events: schema
                                            .array(
                                                schema.looseObject({
                                                    timeUnixNano: Integer,
                                                    name: schema.string(),
                                                    attributes: OtlpAttributes,
                                                }),
                                            )
                                            .default([]),
                                        links: schema
                                            .array(
                                                schema.looseObject({
                                                    traceId: schema
                                                        .string()
                                                        .regex(/^[0-9a-f]{32}$/u),
                                                    spanId: schema
                                                        .string()
                                                        .regex(/^[0-9a-f]{16}$/u),
                                                }),
                                            )
                                            .default([]),
                                        status: schema
                                            .looseObject({
                                                code: schema.literal([0, 1, 2]).default(0),
                                            })
                                            .default({ code: 0 }),
                                    }),
                                )
                                .default([]),
                        }),
                    )
                    .default([]),
            }),
        )
        .default([]),
});
/** An OTLP/JSON traces export request. */
export type OtlpTracesRequest = schema.Infer<typeof OtlpTracesRequest>;

/** A number data point of a sum or a gauge. */
const NumberPoint = schema.looseObject({
    attributes: OtlpAttributes,
    startTimeUnixNano: Integer.exactOptional(),
    timeUnixNano: Integer,
    asInt: Integer.exactOptional(),
    asDouble: schema.number().exactOptional(),
});

/** The buckets of an exponential histogram data point on one side of zero. */
const OtlpBuckets = schema
    .looseObject({
        offset: schema.number().int().default(0),
        bucketCounts: schema.array(Integer).default([]),
    })
    .default({ offset: 0, bucketCounts: [] });

/** An OTLP/JSON metrics export request. */
export const OtlpMetricsRequest = schema.looseObject({
    resourceMetrics: schema
        .array(
            schema.looseObject({
                resource: Resource,
                scopeMetrics: schema
                    .array(
                        schema.looseObject({
                            scope: Scope,
                            metrics: schema
                                .array(
                                    schema.looseObject({
                                        name: schema.string().min(1),
                                        unit: schema.string().default(""),
                                        sum: schema
                                            .looseObject({
                                                dataPoints: schema.array(NumberPoint).default([]),
                                                aggregationTemporality: schema.number().int(),
                                                isMonotonic: schema.boolean().default(false),
                                            })
                                            .exactOptional(),
                                        gauge: schema
                                            .looseObject({
                                                dataPoints: schema.array(NumberPoint).default([]),
                                            })
                                            .exactOptional(),
                                        histogram: schema
                                            .looseObject({
                                                aggregationTemporality: schema.number().int(),
                                                dataPoints: schema
                                                    .array(
                                                        schema.looseObject({
                                                            attributes: OtlpAttributes,
                                                            startTimeUnixNano:
                                                                Integer.exactOptional(),
                                                            timeUnixNano: Integer,
                                                            count: Integer,
                                                            sum: schema.number().default(0),
                                                            min: schema.number().exactOptional(),
                                                            max: schema.number().exactOptional(),
                                                            bucketCounts: schema
                                                                .array(Integer)
                                                                .default([]),
                                                            explicitBounds: schema
                                                                .array(schema.number())
                                                                .default([]),
                                                        }),
                                                    )
                                                    .default([]),
                                            })
                                            .exactOptional(),
                                        exponentialHistogram: schema
                                            .looseObject({
                                                aggregationTemporality: schema.number().int(),
                                                dataPoints: schema
                                                    .array(
                                                        schema.looseObject({
                                                            attributes: OtlpAttributes,
                                                            startTimeUnixNano:
                                                                Integer.exactOptional(),
                                                            timeUnixNano: Integer,
                                                            count: Integer,
                                                            sum: schema.number().default(0),
                                                            min: schema.number().exactOptional(),
                                                            max: schema.number().exactOptional(),
                                                            scale: schema.number().int(),
                                                            zeroCount: Integer.default(0),
                                                            positive: OtlpBuckets,
                                                            negative: OtlpBuckets,
                                                        }),
                                                    )
                                                    .default([]),
                                            })
                                            .exactOptional(),
                                    }),
                                )
                                .default([]),
                        }),
                    )
                    .default([]),
            }),
        )
        .default([]),
});
/** An OTLP/JSON metrics export request. */
export type OtlpMetricsRequest = schema.Infer<typeof OtlpMetricsRequest>;

/** An OTLP/JSON export request of one signal. */
export class OtlpExport {
    /** The signal. */
    readonly signal: OtlpSignal;
    /** The request body. */
    readonly body: unknown;

    /** Take an export request of a signal. */
    constructor(signal: OtlpSignal, body: unknown) {
        this.signal = signal;
        this.body = body;
    }

    /** Export ended spans as an OTLP/JSON traces request. */
    static traces(spans: readonly ReadableSpan[]): OtlpExport {
        const bytes = JsonTraceSerializer.serializeRequest([...spans]);
        const body: unknown = JSON.parse(new TextDecoder().decode(bytes));

        return new OtlpExport("traces", body);
    }

    /** Export one resource's metrics as an OTLP/JSON metrics request. */
    static metrics(metrics: ResourceMetrics): OtlpExport {
        const bytes = JsonMetricsSerializer.serializeRequest(metrics);

        return new OtlpExport("metrics", JSON.parse(new TextDecoder().decode(bytes)));
    }

    /** Export log records as an OTLP/JSON logs request. */
    static logs(records: readonly ReadableLogRecord[]): OtlpExport {
        const bytes = JsonLogsSerializer.serializeRequest([...records]);

        return new OtlpExport("logs", JSON.parse(new TextDecoder().decode(bytes)));
    }

    /** Export a world's host spans and logs. */
    static world(telemetry: SimulatedTelemetry): OtlpExport[] {
        return [OtlpExport.traces(telemetry.hostSpans), OtlpExport.logs(telemetry.logs)];
    }

    /** Read an OTLP/JSON request body, its top field telling its signal. */
    static read(body: Readonly<Record<string, unknown>>): OtlpExport {
        // tell the signal by the request's one top field
        const signal =
            "resourceSpans" in body
                ? "traces"
                : "resourceLogs" in body
                  ? "logs"
                  : "resourceMetrics" in body
                    ? "metrics"
                    : undefined;
        if (signal === undefined) {
            throw new TypeError(`an OTLP request has no signal: '${Object.keys(body).join(", ")}'`);
        }

        return new OtlpExport(signal, body);
    }

    /** Read a traces export's spans as ended spans. */
    spans(): ReadableSpan[] {
        // read each scope's spans
        const request = this.#read(OtlpTracesRequest);

        return request.resourceSpans.flatMap(({ resource, scopeSpans }) => {
            const described = resourceFromAttributes(attributesOf(resource.attributes));

            return scopeSpans.flatMap(({ scope, spans }) =>
                spans.map((span): ReadableSpan => {
                    // read the span's context and times
                    const context = { traceId: span.traceId, spanId: span.spanId, traceFlags: 1 };
                    const parent =
                        span.parentSpanId === undefined || span.parentSpanId === ""
                            ? undefined
                            : { traceId: span.traceId, spanId: span.parentSpanId, traceFlags: 1 };
                    const startTime = hrTimeOf(span.startTimeUnixNano);
                    const endTime = hrTimeOf(span.endTimeUnixNano);

                    return {
                        name: span.name,
                        kind: Math.max(0, (span.kind ?? 1) - 1),
                        spanContext: () => context,
                        ...(parent === undefined ? {} : { parentSpanContext: parent }),
                        startTime,
                        endTime,
                        duration: hrTimeDuration(startTime, endTime),
                        status: { code: span.status.code },
                        attributes: attributesOf(span.attributes),
                        links: span.links.map((link) => ({
                            context: { traceId: link.traceId, spanId: link.spanId, traceFlags: 1 },
                        })),
                        events: span.events.map((event) => ({
                            name: event.name,
                            time: hrTimeOf(event.timeUnixNano),
                            attributes: attributesOf(event.attributes),
                        })),
                        ended: true,
                        resource: described,
                        instrumentationScope: { name: scope.name, version: scope.version },
                        droppedAttributesCount: 0,
                        droppedEventsCount: 0,
                        droppedLinksCount: 0,
                    };
                }),
            );
        });
    }

    /** Read a metrics export's sums, gauges and histograms as collected metrics. */
    metrics(): ResourceMetrics[] {
        // read each scope's metrics
        const request = this.#read(OtlpMetricsRequest);

        return request.resourceMetrics.map(({ resource, scopeMetrics }) => ({
            resource: resourceFromAttributes(attributesOf(resource.attributes)),
            scopeMetrics: scopeMetrics.map(({ scope, metrics }) => ({
                scope: { name: scope.name, version: scope.version },
                metrics: metrics.map((metric) => metricOf(metric)),
            })),
        }));
    }

    /** Read a logs export's records as emitted records. */
    records(): ReadableLogRecord[] {
        // read each scope's records
        const request = this.#read(OtlpLogsRequest);

        return request.resourceLogs.flatMap(({ resource, scopeLogs }) => {
            const described = resourceFromAttributes(attributesOf(resource.attributes));

            return scopeLogs.flatMap(({ scope, logRecords }) =>
                logRecords.map((record): ReadableLogRecord => {
                    // read the record's times
                    const observed = hrTimeOf(record.observedTimeUnixNano ?? 0);
                    const at =
                        record.timeUnixNano === undefined
                            ? observed
                            : hrTimeOf(record.timeUnixNano);

                    // read the record's span
                    const context =
                        record.traceId === undefined ||
                        record.traceId === "" ||
                        record.spanId === undefined ||
                        record.spanId === ""
                            ? undefined
                            : { traceId: record.traceId, spanId: record.spanId, traceFlags: 1 };

                    return {
                        hrTime: at,
                        hrTimeObserved: observed,
                        ...(context === undefined ? {} : { spanContext: context }),
                        ...(record.severityNumber === undefined
                            ? {}
                            : { severityNumber: record.severityNumber }),
                        ...(record.eventName === undefined ? {} : { eventName: record.eventName }),
                        ...(record.body === undefined ? {} : { body: valueOf(record.body) }),
                        resource: described,
                        instrumentationScope: { name: scope.name, version: scope.version },
                        attributes: attributesOf(record.attributes),
                        droppedAttributesCount: 0,
                    };
                }),
            );
        });
    }

    /** Parse the request by its signal's schema. */
    #read<Request>(shape: schema.Schema<Request>): Request {
        // refuse it with each mismatch
        const parsed = shape.safeParse(this.body);
        if (!parsed.success) {
            const issues = parsed.error.issues.map(
                (issue) => `${issue.path.join(".")}: ${issue.message}`,
            );
            throw TelemetryError.of(
                "EXPORT_INVALID",
                `the '${this.signal}' export is invalid: '${issues.join("; ")}'`,
            );
        }

        return parsed.data;
    }

    /** Set the known emitter on each resource, refusing a claimed one. */
    stamp(emitter: Readonly<Partial<Record<keyof typeof EMITTER_ATTRIBUTES, string>>>): OtlpExport {
        // refuse resources claiming the emitter
        const groups = RESOURCE_GROUPS[this.signal];
        const request = this.#read(
            schema.looseObject({
                [groups]: schema.array(schema.looseObject({ resource: Resource })).default([]),
            }),
        );
        const resources = request[groups] ?? [];
        const reserved = new Set<string>(Object.values(EMITTER_ATTRIBUTES));
        const claimed = new Set(
            resources.flatMap((group) =>
                group.resource.attributes
                    .map((attribute) => attribute.key)
                    .filter((key) => reserved.has(key)),
            ),
        );
        if (claimed.size > 0) {
            throw TelemetryError.of(
                "EMITTER_ATTRIBUTE_DENIED",
                `export emitter '${[...claimed].join(", ")}' is forbidden: only the receiver can record an export's emitter`,
            );
        }

        // append the known attributes
        const known = Object.entries(EMITTER_ATTRIBUTES).flatMap(([name, key]) => {
            const value: unknown = Reflect.get(emitter, name);

            return typeof value === "string" ? [{ key, value: { stringValue: value } }] : [];
        });
        const stamped = resources.map((group) => ({
            ...group,
            resource: { ...group.resource, attributes: [...group.resource.attributes, ...known] },
        }));

        return new OtlpExport(this.signal, { ...request, [groups]: stamped });
    }

    /** Resolve the exception frames in the export's logs and span events. */
    async resolve(
        resolve: (frames: readonly StackFrame[]) => Promise<StackFrame[]>,
    ): Promise<OtlpExport> {
        // resolve the frames of each log record
        if (this.signal === "logs") {
            const request = this.#read(OtlpLogsRequest);
            for (const group of request.resourceLogs) {
                for (const scoped of group.scopeLogs) {
                    for (const record of scoped.logRecords) {
                        record.attributes = await resolveFrames(record.attributes, resolve);
                    }
                }
            }

            return new OtlpExport(this.signal, request);
        }
        // resolve the frames of each span's events
        else if (this.signal === "traces") {
            const request = this.#read(OtlpTracesRequest);
            for (const group of request.resourceSpans) {
                for (const scoped of group.scopeSpans) {
                    for (const event of scoped.spans.flatMap((span) => span.events)) {
                        event.attributes = await resolveFrames(event.attributes, resolve);
                    }
                }
            }

            return new OtlpExport(this.signal, request);
        }
        // keep metrics as they are
        else {
            return this;
        }
    }
}

/** Resolve an exception's frames from existing frames or its raw stack trace. */
async function resolveFrames(
    attributes: OtlpAttributes,
    resolve: (frames: readonly StackFrame[]) => Promise<StackFrame[]>,
): Promise<OtlpAttributes> {
    // rewrite existing frames when already attached
    const existing = attributes.findIndex((entry) => FramesEntry.safeParse(entry).success);
    if (existing !== -1) {
        const parsed = FramesEntry.parse(attributes[existing]);
        const read = StackFrame.array().parse(JSON.parse(parsed.value.stringValue));
        const resolved = await resolve(read);

        return attributes.map((entry, index) =>
            index === existing
                ? { ...entry, value: { stringValue: JSON.stringify(resolved) } }
                : entry,
        );
    }

    // otherwise parse the raw stack trace and attach the resolved frames
    const stacktrace = attributes
        .map((entry) => StacktraceEntry.safeParse(entry))
        .find((parsed) => parsed.success);
    if (stacktrace === undefined) {
        return attributes;
    }
    const resolved = await resolve(StackFrame.read(stacktrace.data.value.stringValue));

    return [
        ...attributes,
        { key: FRAMES_ATTRIBUTE, value: { stringValue: JSON.stringify(resolved) } },
    ];
}

/** Nanoseconds per second. */
const NANOSECONDS_PER_SECOND = 1_000_000_000n;

/** Read an OTLP time in nanoseconds as seconds and nanoseconds. */
function hrTimeOf(nanoseconds: string | number): HrTime {
    const total = BigInt(nanoseconds);

    return [Number(total / NANOSECONDS_PER_SECOND), Number(total % NANOSECONDS_PER_SECOND)];
}

/** Read OTLP attributes as span attributes. */
function attributesOf(attributes: OtlpAttributes): Attributes {
    return Object.fromEntries(
        attributes.flatMap(({ key, value }) => {
            const read = value === undefined ? undefined : valueOf(value);

            return read === undefined ? [] : [[key, read]];
        }),
    );
}

/** Read an OTLP value as an attribute value. */
function valueOf(value: OtlpValue): Attributes[string] {
    // read a scalar
    if (value.stringValue !== undefined) {
        return value.stringValue;
    } else if (value.boolValue !== undefined) {
        return value.boolValue;
    } else if (value.intValue !== undefined) {
        return Number(value.intValue);
    } else if (value.doubleValue !== undefined) {
        return value.doubleValue;
    }
    // read an array of scalars
    else if (value.arrayValue !== undefined) {
        const items = (value.arrayValue.values ?? []).map((item) => valueOf(item));
        const strings = items.filter((item) => typeof item === "string");
        const numbers = items.filter((item) => typeof item === "number");
        const booleans = items.filter((item) => typeof item === "boolean");

        return strings.length === items.length
            ? strings
            : numbers.length === items.length
              ? numbers
              : booleans.length === items.length
                ? booleans
                : undefined;
    }
    // drop bytes and key-value lists
    else {
        return undefined;
    }
}

/** A metric of an OTLP/JSON metrics request. */
type OtlpMetric =
    OtlpMetricsRequest["resourceMetrics"][number]["scopeMetrics"][number]["metrics"][number];

/** Read an OTLP metric as the collected metric of its one kind of points. */
function metricOf(metric: OtlpMetric): MetricData {
    // read the descriptor
    const descriptor = {
        name: metric.name,
        description: "",
        unit: metric.unit,
        valueType: ValueType.DOUBLE,
    };

    // read a sum
    if (metric.sum !== undefined) {
        return {
            descriptor,
            aggregationTemporality: temporalityOf(metric.sum.aggregationTemporality),
            dataPointType: DataPointType.SUM,
            dataPoints: numbersOf(metric.sum.dataPoints),
            isMonotonic: metric.sum.isMonotonic,
        };
    }
    // read a gauge
    else if (metric.gauge !== undefined) {
        return {
            descriptor,
            aggregationTemporality: AggregationTemporality.CUMULATIVE,
            dataPointType: DataPointType.GAUGE,
            dataPoints: numbersOf(metric.gauge.dataPoints),
        };
    }
    // read a histogram over its explicit bounds
    else if (metric.histogram !== undefined) {
        return {
            descriptor,
            aggregationTemporality: temporalityOf(metric.histogram.aggregationTemporality),
            dataPointType: DataPointType.HISTOGRAM,
            dataPoints: metric.histogram.dataPoints.map((point) => ({
                ...timesOf(point),
                value: {
                    buckets: {
                        boundaries: point.explicitBounds,
                        counts: point.bucketCounts.map(Number),
                    },
                    sum: point.sum,
                    count: Number(point.count),
                    ...(point.min === undefined ? {} : { min: point.min }),
                    ...(point.max === undefined ? {} : { max: point.max }),
                },
            })),
        };
    }
    // read an exponential histogram
    else if (metric.exponentialHistogram !== undefined) {
        return {
            descriptor,
            aggregationTemporality: temporalityOf(
                metric.exponentialHistogram.aggregationTemporality,
            ),
            dataPointType: DataPointType.EXPONENTIAL_HISTOGRAM,
            dataPoints: metric.exponentialHistogram.dataPoints.map((point) => ({
                ...timesOf(point),
                value: {
                    count: Number(point.count),
                    sum: point.sum,
                    scale: point.scale,
                    zeroCount: Number(point.zeroCount),
                    positive: {
                        offset: point.positive.offset,
                        bucketCounts: point.positive.bucketCounts.map(Number),
                    },
                    negative: {
                        offset: point.negative.offset,
                        bucketCounts: point.negative.bucketCounts.map(Number),
                    },
                    ...(point.min === undefined ? {} : { min: point.min }),
                    ...(point.max === undefined ? {} : { max: point.max }),
                },
            })),
        };
    }

    // refuse any other kind, such as a summary
    throw new TypeError(`metric '${metric.name}' has no sum, gauge or histogram points`);
}

/** Read an OTLP point's times and attributes. */
function timesOf(point: {
    readonly attributes: OtlpAttributes;
    readonly startTimeUnixNano?: string | number;
    readonly timeUnixNano: string | number;
}): Omit<DataPoint<unknown>, "value"> {
    return {
        startTime: hrTimeOf(point.startTimeUnixNano ?? point.timeUnixNano),
        endTime: hrTimeOf(point.timeUnixNano),
        attributes: attributesOf(point.attributes),
    };
}

/** Read an OTLP aggregation temporality as the SDK's. */
function temporalityOf(otlp: number): AggregationTemporality {
    return otlp === OTLP_DELTA ? AggregationTemporality.DELTA : AggregationTemporality.CUMULATIVE;
}

/** Read OTLP number points as the SDK's. */
function numbersOf(points: readonly schema.Infer<typeof NumberPoint>[]): DataPoint<number>[] {
    return points.map((point) => ({
        ...timesOf(point),
        value: point.asDouble ?? Number(point.asInt ?? 0),
    }));
}
