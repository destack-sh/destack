import { installation } from "@destack/installation/object";
import { through, union } from "@destack/access";
import { machine, space } from "@destack/account/object";
import { type ChoiceDefinitions, defineObject, field } from "@destack/object";
import { schema } from "@destack/schema";
import { AttributeKey, Instrumentation, PersonalAttributes } from "../event/attribute.ts";
import { EVENT_FLUSH } from "../event/policy.ts";
import { telemetryRetention } from "../setting/index.ts";
import { argument, plural, t } from "@destack/locale";

/** The severity ranges OpenTelemetry numbers in fours from 1, each with its tone. */
const SEVERITY_RANGES = [
    { name: "TRACE" },
    { name: "DEBUG" },
    { name: "INFO" },
    { name: "WARN", color: "yellow" },
    { name: "ERROR", color: "red" },
    { name: "FATAL", color: "red" },
] as const;

/** The severities 0 to 24 by short name: TRACE for 1, TRACE2 to TRACE4 for 2 to 4, and so on. */
const SEVERITIES: ChoiceDefinitions = Object.fromEntries<ChoiceDefinitions[string]>([
    [0, { title: t.context("option")`UNSPECIFIED` }],
    ...SEVERITY_RANGES.flatMap((range, index) =>
        [1, 2, 3, 4].map((step): [number, ChoiceDefinitions[string]] => [
            4 * index + step,
            {
                title:
                    step === 1
                        ? t.context("option")`${range.name}`
                        : t.context("option")`${range.name}${step}`,
                ...("color" in range ? { color: range.color } : {}),
            },
        ]),
    ),
]);

/** What a log record keeps beside its keys. */
export const LogData = schema.object({
    /** The body, as text or JSON. */
    body: schema.string().exactOptional(),
    /** The workload instance that emitted it. */
    instance: schema.string().exactOptional(),
    /** The library that recorded it. */
    instrumentation: Instrumentation,
    /** When the collector observed it, in Unix microseconds. */
    observed: schema.number().int().exactOptional(),
    /** The attributes the emitter marked personal. */
    personal: PersonalAttributes.exactOptional(),
});

/** A log record an installation or a machine emitted. */
export const log = defineObject(
    {
        name: "log",
        plural: "logs",
        title: t`${plural(argument("count"), { one: "Log", other: "Logs" })}`,
        scope: [space, machine],
        storage: {
            kind: "events",
            // index each trace's logs
            indexes: ["trace"],
            flush: EVENT_FLUSH,
            retention: { setting: telemetryRetention.definition },
            delivery: "at-most-once",
            subject: "person",
        },
        // present logs as lines: the time, severity, name and attributes
        presentable: {
            icon: false,
            color: false,
            views: [
                {
                    name: "feed",
                    title: t.context("option")`Feed`,
                    layout: { kind: "feed" },
                    fields: ["severity", "name", "attributes"],
                },
            ],
        },
        fields: {
            /** The record, its personal attributes masked unless the reader may unmask them. */
            data: field.json(LogData).guard({ read: "unmask" }),
            /** The installation that emitted it, absent for the machine's own records. */
            installation: field.reference(installation).optional(),
            /** The digest of the emitting build's manifest. */
            build: field.string().optional(),
            /** The event name, or a text body naming none. */
            name: field.string(),
            /** The severity, 1 to 24 as OpenTelemetry numbers it, 0 when unspecified. */
            severity: field.integer(SEVERITIES),
            /** The trace it was emitted in, as 32 hexadecimal digits. */
            trace: field.string().optional(),
            /** The span it was emitted in, as 16 hexadecimal digits. */
            span: field.string().optional(),
            /** The issue its exception is grouped into. */
            issue: field.string().optional(),
            /** The session it was recorded in. */
            session: field.string().optional(),
            /** The person it acted for, whose key seals its personal attributes. */
            person: field.string().optional(),
            /** The attributes, the personal ones left out. */
            attributes: field.json(AttributeKey),
        },
        access: {
            permissions: {
                read: union(through("installation", "observe"), through("scope", "observe")),
                unmask: union(through("installation", "unmask"), through("scope", "unmask")),
                // let the machine serving the scope append what it forwards
                append: through("scope", "serve"),
            },
        },
    },
    (method) => ({
        /** Append the records an export carries. */
        append: method.createMany("append", {
            visibility: "package",
            fields: [
                "installation",
                "build",
                "name",
                "severity",
                "trace",
                "span",
                "issue",
                "session",
                "person",
                "attributes",
                "data",
            ],
        }),
    }),
);
