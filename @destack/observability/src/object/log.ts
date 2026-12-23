import { installation } from "@destack/installation/object";
import { through, union } from "@destack/access";
import { machine, space } from "@destack/account/object";
import { type ChoiceDefinition, defineObject, field, presentable } from "@destack/object";
import { schema } from "@destack/schema";
import { AttributeKey, Instrumentation, PersonalAttributes } from "../event/attribute.ts";
import { EVENT_FLUSH, TELEMETRY_RETENTION } from "../event/policy.ts";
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
const SEVERITIES: Readonly<Record<string, ChoiceDefinition>> = Object.fromEntries<ChoiceDefinition>(
    [
        [0, { title: t.context("option")`UNSPECIFIED` }],
        ...SEVERITY_RANGES.flatMap((range, index) =>
            [1, 2, 3, 4].map((step): [number, ChoiceDefinition] => [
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
    ],
);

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
        title: t`${plural(argument("count"), { one: "log", other: "logs" })}`,
        scope: [space, machine],
        storage: {
            kind: "events",
            indexes: ["trace"],
            flush: EVENT_FLUSH,
            retention: TELEMETRY_RETENTION,
            delivery: "at-most-once",
            subject: "person",
        },
        traits: [presentable({ card: ["severity", "attributes"] })],
        fields: {
            /** The record, its personal attributes concealed unless the reader may reveal them. */
            data: field.json(LogData).guard({ read: "reveal" }),
            /** The installation that emitted it, absent for the machine's own records. */
            installation: field
                .reference(installation)
                .optional()
                .labeled(t.context("label")`installation`),
            /** The digest of the emitting build's manifest. */
            build: field.string().optional().hidden(),
            /** The event name, or a text body naming none. */
            name: field.string().labeled(t.context("label")`name`),
            /** The severity, 1 to 24 as OpenTelemetry numbers it, 0 when unspecified. */
            severity: field.integer(SEVERITIES).labeled(t.context("label")`severity`),
            /** The trace it was emitted in, as 32 hexadecimal digits. */
            trace: field
                .string()
                .optional()
                .labeled(t.context("label")`trace`),
            /** The span it was emitted in, as 16 hexadecimal digits. */
            span: field
                .string()
                .optional()
                .labeled(t.context("label")`span`),
            /** The issue its exception is grouped into. */
            issue: field
                .string()
                .optional()
                .labeled(t.context("label")`issue`),
            /** The session it was recorded in. */
            session: field
                .string()
                .optional()
                .labeled(t.context("label")`session`),
            /** The person it acted for, whose key seals its personal attributes. */
            person: field.string().optional().hidden(),
            /** The attributes, the personal ones left out. */
            attributes: field.json(AttributeKey).labeled(t.context("label")`attributes`),
        },
        access: {
            permissions: {
                read: union(through("installation", "observe"), through("scope", "observe")),
                reveal: union(through("installation", "reveal"), through("scope", "reveal")),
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
