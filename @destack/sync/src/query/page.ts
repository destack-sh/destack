import { MutationOutcome } from "../call/call.ts";
import { Scalar, LogPosition, Watermark } from "@destack/db";
import { JsonValue, schema } from "@destack/schema";
import { Subject } from "../call/subject.ts";

/**
 * The most bytes of one page, as `JsonValue.bytes` counts them.
 *
 * A page travels as one WebSocket message, and hosts and tunnels take 1 MiB in one.
 * The count takes 3 bytes for a character, and an escaped one has 6 at worst.
 * So a page has 960 KiB at worst, which leaves 64 KiB for the frame of its message.
 */
export const PAGE_BYTES = 480 * 1024;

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

/** The schema of a page. */
const pageSchema = schema.object({
    /** Whether the page starts a snapshot. */
    reset: schema.boolean(),
    /** Whether the subscriber has all its queries after the page. */
    complete: schema.boolean(),
    /** Whether the rows have their encrypted values as stored, as a capture sends them. */
    isStored: schema.literal(true).exactOptional(),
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
export type Page = schema.Infer<typeof pageSchema>;

/** A page of query rows and aggregates. */
export const Page = Object.assign(pageSchema, {
    /**
     * Split a page into pages of at most some bytes, a larger item alone.
     *
     * Only the last one completes, so its subscriber applies all of them at once.
     */
    *split(page: Page, limit: number = PAGE_BYTES): Generator<Page> {
        // list the items, apart from the rest, which only the last page sends
        const { changes, results, broadcasts, outcomes, mutations, ...rest } = page;
        const items: PageItem[] = [
            ...changes.map((change) => ({ change })),
            ...(results ?? []).map((result) => ({ result })),
            ...(broadcasts ?? []).map((broadcast) => ({ broadcast })),
            ...(outcomes ?? []).map((outcome) => ({ outcome })),
            ...(mutations ?? []).map((mutation) => ({ mutation })),
        ];

        // send the items that fit before one that does not
        const { position, isStored } = page;
        const head = { position, ...(isStored === undefined ? {} : { isStored }) };
        let taken: PageItem[] = [];
        let bytes = 0;
        let isFirst = true;
        for (const item of items) {
            const size = JsonValue.bytes(item);
            if (taken.length > 0 && bytes + size > limit) {
                yield {
                    reset: page.reset && isFirst,
                    complete: false,
                    ...head,
                    ...listsOf(taken),
                };
                isFirst = false;
                taken = [];
                bytes = 0;
            }
            taken.push(item);
            bytes += size;
        }

        // send the last items before a rest that does not fit beside them
        if (taken.length > 0 && bytes + JsonValue.bytes(rest) > limit) {
            yield { reset: page.reset && isFirst, complete: false, ...head, ...listsOf(taken) };
            isFirst = false;
            taken = [];
        }

        // send the page itself where it fits, else the rest
        yield isFirst ? page : { ...rest, reset: false, ...listsOf(taken) };
    },
});

/** One item of a page's lists. */
type PageItem =
    | { readonly change: RowChange }
    | { readonly result: ResultChange }
    | { readonly broadcast: Broadcast }
    | { readonly outcome: MutationOutcome }
    | { readonly mutation: string };

/** Collect items into a page's lists, leaving out the empty ones a page may lack. */
function listsOf(
    items: readonly PageItem[],
): Pick<Page, "changes" | "results" | "broadcasts" | "outcomes" | "mutations"> {
    // read the items of each list a page may lack
    const results = items.flatMap((item) => ("result" in item ? [item.result] : []));
    const broadcasts = items.flatMap((item) => ("broadcast" in item ? [item.broadcast] : []));
    const outcomes = items.flatMap((item) => ("outcome" in item ? [item.outcome] : []));
    const mutations = items.flatMap((item) => ("mutation" in item ? [item.mutation] : []));

    return {
        changes: items.flatMap((item) => ("change" in item ? [item.change] : [])),
        ...(results.length === 0 ? {} : { results }),
        ...(broadcasts.length === 0 ? {} : { broadcasts }),
        ...(outcomes.length === 0 ? {} : { outcomes }),
        ...(mutations.length === 0 ? {} : { mutations }),
    };
}
