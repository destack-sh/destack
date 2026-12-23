import { installation } from "@destack/installation/object";
import { through, union } from "@destack/access";
import { machine, space } from "@destack/account/object";
import { Histogram } from "@destack/event";
import { defineObject, field, presentable } from "@destack/object";
import { schema } from "@destack/schema";
import { AttributeKey, Instrumentation } from "../event/attribute.ts";
import { EVENT_FLUSH, TELEMETRY_RETENTION } from "../event/policy.ts";
import { argument, plural, t } from "@destack/locale";

/** The instruments a metric point aggregates. */
export const INSTRUMENTS = ["sum", "gauge", "histogram"] as const;

/** What a metric point keeps beside its keys. */
export const MetricData = schema.object({
    /** The start of the interval the point aggregates, in Unix microseconds. */
    start: schema.number().int(),
    /** The unit, such as ms or {block}. */
    unit: schema.string().exactOptional(),
    /** A histogram's distribution. */
    histogram: Histogram.exactOptional(),
    /** The workload instance that emitted it. */
    instance: schema.string().exactOptional(),
    /** The library that recorded it. */
    instrumentation: Instrumentation,
});

/** One data point of a metric an installation or a machine emitted. */
export const metric = defineObject(
    {
        name: "metric",
        plural: "metrics",
        title: t`${plural(argument("count"), { one: "metric", other: "metrics" })}`,
        scope: [space, machine],
        storage: {
            kind: "events",
            indexes: ["name"],
            flush: EVENT_FLUSH,
            retention: TELEMETRY_RETENTION,
            delivery: "at-most-once",
            distribution: "histogram",
        },
        traits: [presentable({ card: ["value"] })],
        fields: {
            /** The point's interval, unit and distribution. */
            data: field.json(MetricData),
            /** The installation that emitted it, absent for the machine's own metrics. */
            installation: field
                .reference(installation)
                .optional()
                .labeled(t.context("label")`installation`),
            /** The digest of the emitting build's manifest. */
            build: field.string().optional().hidden(),
            /** The metric's name. */
            name: field.string().labeled(t.context("label")`name`),
            /** The instrument: sum, gauge or histogram. */
            instrument: field.enum(INSTRUMENTS).labeled(t.context("label")`instrument`),
            /** A sum's increment, a gauge's value, or a histogram's sum. */
            value: field.number().labeled(t.context("label")`value`),
            /** A histogram's count of values, absent for a sum or a gauge. */
            count: field
                .integer()
                .optional()
                .labeled(t.context("label")`count`),
            /** The attributes, bounded as the metric declares them. */
            attributes: field.json(AttributeKey),
        },
        access: {
            permissions: {
                read: union(through("installation", "observe"), through("scope", "observe")),
                create: through("scope", "serve"),
            },
            reserved: ["read"],
        },
    },
    (method) => ({
        /** Append the records an export carries. */
        append: method.createMany({
            isUndoable: false,
            visibility: "package",
            fields: [
                "installation",
                "build",
                "name",
                "instrument",
                "value",
                "count",
                "attributes",
                "data",
            ],
        }),
    }),
);
