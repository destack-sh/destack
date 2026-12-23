import { installation } from "@destack/installation/object";
import { through, union } from "@destack/access";
import { machine, space } from "@destack/account/object";
import { defineObject, field, timed, presentable } from "@destack/object";
import { schema } from "@destack/schema";
import {
    AttributeKey,
    Attributes,
    Instrumentation,
    PersonalAttributes,
} from "../event/attribute.ts";
import { EVENT_FLUSH, TELEMETRY_RETENTION } from "../event/policy.ts";
import { argument, plural, t } from "@destack/locale";

/** A span's outcome, as OpenTelemetry's status codes name it. */
export const SPAN_STATUSES = ["unset", "ok", "error"] as const;

/** Something that happened during a span, such as an exception it recorded. */
export const SpanAnnotation = schema.object({
    /** The event's name, such as exception. */
    name: schema.string(),
    /** When it happened, in Unix microseconds. */
    time: schema.number().int(),
    /** Its attributes. */
    attributes: Attributes,
});
/** Something that happened during a span. */
export type SpanAnnotation = schema.Infer<typeof SpanAnnotation>;

/** What a span keeps beside its keys. */
export const SpanData = schema.object({
    /** The span's kind, such as server or client. */
    kind: schema.number().int().exactOptional(),
    /** The annotations it recorded, such as exceptions. */
    annotations: schema.array(SpanAnnotation),
    /** The spans it links to. */
    links: schema.array(schema.object({ trace: schema.string(), span: schema.string() })),
    /** The workload instance that emitted it. */
    instance: schema.string().exactOptional(),
    /** The library that recorded it. */
    instrumentation: Instrumentation,
    /** The attributes the emitter marked personal. */
    personal: PersonalAttributes.exactOptional(),
});

/** A span an installation or a machine emitted, one wide event each. */
export const span = defineObject(
    {
        name: "span",
        plural: "spans",
        title: t`${plural(argument("count"), { one: "span", other: "spans" })}`,
        scope: [space, machine],
        storage: {
            kind: "events",
            indexes: ["trace"],
            flush: EVENT_FLUSH,
            retention: TELEMETRY_RETENTION,
            delivery: "at-most-once",
            subject: "person",
        },
        traits: [
            presentable({ card: ["status", "duration"] }),
            timed({ start: "time", duration: "duration" }),
        ],
        fields: {
            /** The span, as 16 hexadecimal digits. */
            span: field.string().hidden(),
            /** The span, its personal attributes concealed unless the reader may reveal them. */
            data: field.json(SpanData).guard({ read: "reveal" }),
            /** The installation that emitted it, absent for the machine's own spans. */
            installation: field
                .reference(installation)
                .optional()
                .labeled(t.context("label")`installation`),
            /** The digest of the emitting build's manifest. */
            build: field.string().optional().hidden(),
            /** The span's name. */
            name: field.string().labeled(t.context("label")`name`),
            /** The trace, as 32 hexadecimal digits. */
            trace: field.string().labeled(t.context("label")`trace`),
            /** The parent span, absent for a trace's root. */
            parent: field.string().optional().references("span").hidden(),
            /** The outcome: unset, ok or error. */
            status: field
                .enum(SPAN_STATUSES, {
                    unset: { title: t.context("option")`Unset` },
                    ok: { title: t.context("option")`OK`, outcome: "success" },
                    error: { title: t.context("option")`Error`, outcome: "failure" },
                })
                .labeled(t.context("label")`status`),
            /** The duration, in microseconds. */
            duration: field.duration("microsecond").labeled(t.context("label")`duration`),
            /** The issue an exception it recorded is grouped into. */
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
            attributes: field.json(AttributeKey),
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
                "trace",
                "span",
                "parent",
                "status",
                "duration",
                "issue",
                "session",
                "person",
                "attributes",
                "data",
            ],
        }),
    }),
);
