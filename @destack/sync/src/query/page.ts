import { MutationOutcome } from "../call/call.ts";
import { Scalar, LogPosition, Watermark } from "@destack/db";
import { schema } from "@destack/schema";
import { Subject } from "../call/subject.ts";

/** One row entering, changing within or leaving a subscriber's rows. */
export const RowChange = schema.object({
    /** The row's table, by SQL name. */
    table: schema.string().min(1),
    /** Whether the row enters, changes or leaves. */
    operation: schema.enum(["insert", "update", "delete"]),
    /** The row's columns as JSON, or its key for a deletion. */
    row: schema.jsonObject(),
    /** The columns the subscriber may not read. */
    concealed: schema.array(schema.string()).exactOptional(),
});
/** One row entering, changing within or leaving a subscriber's rows. */
export type RowChange = schema.Infer<typeof RowChange>;

/** One aggregate group taking new values or leaving, or every group leaving. */
export const ResultChange = schema.object({
    /** The query, by its path of names. */
    query: schema.string().min(1),
    /** The group's values, the join value first for an include, null for every group. */
    group: schema.record(schema.string(), Scalar).nullable(),
    /** The group's measures, or null once empty. */
    values: schema.record(schema.string(), Scalar).nullable(),
    /** The group's row count. */
    rows: schema.number().int().positive().exactOptional(),
    /** Each average's sum and count of present values. */
    averages: schema
        .record(schema.string(), schema.object({ sum: Scalar, count: schema.number().int() }))
        .exactOptional(),
});
/** One aggregate group taking new values or leaving, or every group leaving. */
export type ResultChange = schema.Infer<typeof ResultChange>;

/** An event sent to one topic, never stored. */
export const Broadcast = schema.object({
    /** The topic the event was sent to. */
    topic: schema.string().min(1),
    /** The event. */
    event: schema.json(),
});
/** An event sent to one topic, never stored. */
export type Broadcast = schema.Infer<typeof Broadcast>;

/** A replica of another scope the source stores for the subscriber: its scope and tables. */
export const ReplicaTables = schema.object({
    /** The scope its rows live in. */
    scope: schema.string().min(1),
    /** Its tables, by SQL name. */
    tables: schema.array(schema.string().min(1)),
});
/** A replica of another scope the source stores for the subscriber. */
export type ReplicaTables = schema.Infer<typeof ReplicaTables>;

/** A page of query rows and aggregates. */
export const Page = schema.object({
    /** Whether the page starts a snapshot. */
    reset: schema.boolean(),
    /** Whether the subscriber has all its queries after the page. */
    complete: schema.boolean(),
    /** The row changes. */
    changes: schema.array(RowChange),
    /** The group changes. */
    results: schema.array(ResultChange).exactOptional(),
    /** The log position to continue after. */
    position: LogPosition,
    /** The events since the last page. */
    broadcasts: schema.array(Broadcast).exactOptional(),
    /** The scopes the subscription reads, nearest first, when its source sends them. */
    scopes: schema.array(schema.string().min(1)).exactOptional(),
    /** The subjects the source decides the rows for, when it sends them. */
    subjects: schema.array(Subject).exactOptional(),
    /** The replicas of other scopes the source reads the queries in, when it sends them. */
    replicas: schema.array(ReplicaTables).exactOptional(),
    /** The digest of the access the source decides the rows by, when it sends it. */
    access: schema.string().min(1).exactOptional(),
    /** The parameters the stream reflects from this page on, sent once they change. */
    parameters: schema.jsonObject().exactOptional(),
    /** The watermarks the page's changes follow. */
    after: schema.array(Watermark).exactOptional(),
    /** The home position a relaying source's rows reflect at its head. */
    origin: LogPosition.exactOptional(),
    /** How the homes ended the mutations the subscriber queued at its source. */
    outcomes: schema.array(MutationOutcome).exactOptional(),
    /** The subscriber's own mutations whose changes the page carries, absent when none. */
    mutations: schema.array(schema.string().min(1)).exactOptional(),
});
/** A page of query rows and aggregates. */
export type Page = schema.Infer<typeof Page>;
