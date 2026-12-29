import type { Environment } from "@destack/environment";
import {
    and,
    asc,
    desc,
    eq,
    gte,
    inArray,
    lt,
    lte,
    listed,
    sql,
    TABLE,
    Tokenizer,
} from "@destack/db";
import {
    type BlobStore,
    BlobUpload,
    type DatabaseConnection,
    gathered,
} from "@destack/db/database";
import type { BlobPlacement } from "@destack/resource";
import { present, type Digest } from "@destack/schema";
import type { AsyncBuffer } from "hyparquet";
import { BloomFilter, type ChosenSegment, chosenSegment, eventSegment } from "./catalog.ts";
import { type Event, type EventKind, EventTime } from "../kind/kind.ts";
import { EventCursor, EventFilter, type EventOrder } from "../query/filter.ts";
import { SegmentFile } from "./segment.ts";
import { TelemetryScope } from "@destack/telemetry";

/** The characters of a gram, three as trigram indexes take them. */
const GRAM_LENGTH = 3;

/** The segmenter splitting a word into the characters people read. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The events one pruning statement deletes, far below every dialect's bound on parameters. */
const PRUNE_BATCH = 500;

/** The most rows decoded at once: 24 MB at 6 KB an event, of an isolate's 128 MB. */
const DECODED_ROWS = 4000;

/** The share of rows below which an unlocked segment is compacted with its neighbours. */
const SMALL_SHARE = 0.5;

/** The failure to read a segment's blob a collection deleted after a read chose it. */
export class DeletedSegment extends Error {
    /** Create the failure for the deleted blob. */
    constructor(digest: string) {
        super(`segment blob ${digest} was deleted`);
    }
}

/** A segment's decoded events. */
interface DecodedSegment {
    /** The segment, whose flush time orders the images of one event. */
    readonly segment: Pick<ChosenSegment, "flushedAt">;
    /** The events. */
    readonly events: readonly Event[];
}

/** The events of a filter that a read takes. */
export interface EventSelection {
    /** The event the read starts after, absent from the start. */
    readonly after?: EventCursor | undefined;
    /** The order of time, ascending by default. */
    readonly order?: EventOrder;
    /** The most events, every one by default. */
    readonly limit?: number | undefined;
}

/** Where a store writes segments. */
export interface EventArchiveOptions {
    /** The blobs of the segments, over the database of the hot events and the catalog. */
    readonly blobs: BlobStore;
    /** The telemetry the archive traces on. */
    readonly environment: Pick<Environment, "telemetry">;
}

/** The segments of a store's scopes, written, compacted, expired and read back. */
export class EventArchive {
    /** The blobs of the segments, which their catalog rows keep alive. */
    readonly #blobs: BlobStore;
    /** The spans and durations of the archive's verbs. */
    readonly #scope: TelemetryScope;

    /** Store segments as the options say. */
    constructor(options: EventArchiveOptions) {
        // store the blobs
        this.#blobs = options.blobs;
        this.#scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
    }

    /** The database of the hot events, the catalog and the blobs. */
    get #database(): DatabaseConnection {
        return this.#blobs.database;
    }

    /** Flush a scope's oldest settled hot events into a catalogued segment, returning how many. */
    flush(kind: EventKind, scope: string, now: number): Promise<number> {
        return this.#scope.span(
            "destack.event.flush",
            { "destack.event.kind": kind.key },
            async () => {
                // flush, counting the events flushed
                const flushed = await this.#flush(kind, scope, now);

                return flushed;
            },
        );
    }

    /** Write the oldest settled hot events as a segment, pruning them in the same commit. */
    async #flush(kind: EventKind, scope: string, now: number): Promise<number> {
        // read the oldest hot events, at most a segment's worth
        const { flush } = kind.policy;
        const rows = await this.#database
            .select()
            .from(kind.table)
            .where(and(eq(kind.table.scope, scope), lt(kind.table.time, EventTime.horizon(now))))
            .orderBy(asc(kind.table.time), asc(kind.table.id))
            .limit(flush.maxRows);
        const events = rows.map((row) => kind.event(row));
        if (events.length === 0) {
            return 0;
        }

        // write the segment and prune its events
        await this.#segment(kind, scope, events, now, async (transaction) => {
            for (let start = 0; start < events.length; start += PRUNE_BATCH) {
                const batch = events.slice(start, start + PRUNE_BATCH).map((event) => event.id);
                await transaction.delete(kind.table).where(inArray(kind.table.id, batch));
            }
        });

        return events.length;
    }

    /** Write events as segments per scope, with the caller's change. */
    async append(
        kind: EventKind,
        events: readonly Event[],
        now: number,
        change: (transaction: DatabaseConnection) => Promise<void>,
    ): Promise<void> {
        // split each scope's events in time order into segments of at most the kind's rows
        const { maxRows } = kind.policy.flush;
        const ordered = events.toSorted(
            (left, right) => left.time - right.time || (left.id < right.id ? -1 : 1),
        );
        const segments = [...Map.groupBy(ordered, (event) => event.scope)].flatMap(
            ([scope, scoped]) =>
                Array.from({ length: Math.ceil(scoped.length / maxRows) }, (_, index) => ({
                    scope,
                    events: scoped.slice(index * maxRows, (index + 1) * maxRows),
                })),
        );

        // write each segment, the change with the last
        const last = segments.at(-1);
        for (const segment of segments) {
            const isLast = segment === last;
            await this.#segment(
                kind,
                segment.scope,
                segment.events,
                now,
                isLast ? change : async () => {},
            );
        }

        // run the change alone without segments
        if (last === undefined) {
            await this.#database.transaction(change);
        }
    }

    /** Write past events as segments, once for any number of runs. */
    async import(kind: EventKind, events: readonly Event[], now: number): Promise<void> {
        for (const [scope, scoped] of Map.groupBy(events, (event) => event.scope)) {
            // read which of them the scope has
            const times = scoped.map((event) => event.time);
            const from = times.reduce((first, time) => Math.min(first, time));
            const to = times.reduce((last, time) => Math.max(last, time));
            const filter = { scopes: [scope], where: { time: { gte: from, lte: to } } } as const;
            const segments = await this.choose(kind, filter, undefined, "ascending");
            const stored = new Set<string>();
            for await (const page of this.decode(kind, segments, filter)) {
                page.forEach(({ id }) => stored.add(id));
            }

            // write the others
            const missing = scoped.filter(({ id }) => !stored.has(id));
            await this.append(kind, missing, now, async () => {});
        }
    }

    /** Write a scope's events as a segment with the caller's change. */
    async #segment(
        kind: EventKind,
        scope: string,
        events: readonly Event[],
        now: number,
        change: (transaction: DatabaseConnection) => Promise<void>,
    ): Promise<void> {
        const previous = kind.isLocked ? await this.#latestDigest(kind, scope) : null;
        await this.#write(kind, scope, events, { now, flushedAt: now }, previous, change);
    }

    /** Compact a scope's small segments of an unlocked kind into fuller ones. */
    compact(kind: EventKind, scope: string, now: number): Promise<number> {
        return this.#scope.span("destack.event.compact", { "destack.event.kind": kind.key }, () =>
            this.#compact(kind, scope, now),
        );
    }

    /** Rewrite consecutive small segments as one, retiring them in the same commit. */
    async #compact(kind: EventKind, scope: string, now: number): Promise<number> {
        // leave locked kinds, whose chained segments stay as written
        if (kind.isLocked) {
            return 0;
        }

        // gather consecutive small segments up to a segment's worth of rows
        const { flush } = kind.policy;
        const segments = await this.#catalog(kind, scope);
        const small = segments.filter((segment) => segment.rows < flush.maxRows * SMALL_SHARE);
        const group: typeof small = [];
        let rows = 0;
        for (const segment of small) {
            if (rows + segment.rows > flush.maxRows) {
                break;
            }
            group.push(segment);
            rows += segment.rows;
        }
        if (group.length < 2) {
            return 0;
        }

        // write their events as one segment, replacing their catalog rows together
        const read = await Promise.all(
            group.map((segment) =>
                SegmentFile.decode(
                    kind,
                    scope,
                    this.#file(segment.digest, segment.bytes, this.#database),
                    {
                        scopes: [scope],
                    },
                ),
            ),
        );
        const events = EventArchive.#latest(
            group.map((segment, index) => ({ segment, events: read[index] ?? [] })),
        ).toSorted((left, right) => left.time - right.time || (left.id < right.id ? -1 : 1));

        // take the group's latest flush time
        const flushedAt = Math.max(...group.map((segment) => segment.flushedAt));
        await this.#write(kind, scope, events, { now, flushedAt }, null, async (transaction) => {
            await EventArchive.#retire(transaction, group);
        });

        return group.length;
    }

    /** Remove expired segments from the catalog, which leaves their blobs to collection. */
    expire(segments: readonly Pick<ChosenSegment, "id">[]): Promise<void> {
        return this.#scope.span("destack.event.expire", {}, () =>
            this.#database.transaction(async (transaction) => {
                await EventArchive.#retire(transaction, segments);
            }),
        );
    }

    /** Remove segments from the catalog, ending their rows' references to their blobs. */
    static async #retire(
        transaction: DatabaseConnection,
        segments: readonly Pick<ChosenSegment, "id">[],
    ): Promise<void> {
        await transaction.delete(eventSegment).where(
            inArray(
                eventSegment.id,
                segments.map((segment) => segment.id),
            ),
        );
    }

    /** Choose the catalogued segments that may contain the events a read selects. */
    async choose(
        kind: EventKind,
        filter: EventFilter,
        after: EventCursor | undefined,
        order: EventOrder,
        database: DatabaseConnection = this.#database,
    ): Promise<ChosenSegment[]> {
        // choose by time range and key values
        const range = EventFilter.range(filter);
        const segments = await database
            .select(chosenSegment)
            .from(eventSegment)
            .where(
                and(
                    eq(eventSegment.kind, kind.key),
                    listed(eventSegment.scope, sql.param(JSON.stringify(filter.scopes))),
                    range.before === undefined ? undefined : lt(eventSegment.from, range.before),
                    gte(
                        eventSegment.to,
                        Math.max(range.from ?? 0, order === "ascending" ? (after?.time ?? 0) : 0),
                    ),
                    order === "descending" && after !== undefined
                        ? lte(eventSegment.from, after.time)
                        : undefined,
                ),
            )
            .orderBy(asc(eventSegment.from), asc(eventSegment.id));
        // choose by key values unless a log kind updates them
        const isUpdated = kind.buffer === "log";
        const held = isUpdated
            ? segments
            : segments.filter((segment) => SegmentFile.mayHold(kind, segment.keys, filter));

        // choose by identifier and the gram filters of a kind never updated
        const id = EventFilter.identity(filter);
        const words = isUpdated ? [] : EventFilter.search(filter);
        const grams = [...new Set(words.flatMap((word) => gramsOf(word)))];
        if ((id === undefined && grams.length === 0) || held.length === 0) {
            return held;
        }
        const filters = await database
            .select({ id: eventSegment.id, ids: eventSegment.ids, grams: eventSegment.grams })
            .from(eventSegment)
            .where(
                inArray(
                    eventSegment.id,
                    held.map((segment) => segment.id),
                ),
            );
        const holding = new Set(
            filters
                .filter(
                    (each) =>
                        (id === undefined || BloomFilter.mayHold(each.ids, id)) &&
                        grams.every((gram) => BloomFilter.mayHold(each.grams, gram)),
                )
                .map((each) => each.id),
        );

        return held.filter((segment) => holding.has(segment.id));
    }

    /** Read a scope's flushed event of a kind by its identity, absent when no segment has it. */
    async find(
        kind: EventKind,
        scope: string,
        id: string,
        database: DatabaseConnection = this.#database,
    ): Promise<Event | undefined> {
        // choose the segments that may have it
        const filter = { scopes: [scope], where: { id } } as const;
        const chosen = await this.choose(kind, filter, undefined, "ascending", database);
        const events = this.decode(kind, chosen, filter, { limit: 1 }, database);

        return (await Array.fromAsync(events)).flat().at(0);
    }

    /** Decode the events of chosen segments in page order, some segments at a time. */
    async *decode(
        kind: EventKind,
        segments: readonly ChosenSegment[],
        filter: EventFilter,
        { after, order = "ascending", limit = Infinity }: EventSelection = {},
        database: DatabaseConnection = this.#database,
    ): AsyncGenerator<readonly Event[]> {
        // batch the segments by the end a page starts from
        const direction = order === "ascending" ? 1 : -1;
        const start = ({ from, to }: ChosenSegment) => (order === "ascending" ? from : to);
        const ordered = segments.toSorted(
            (left, right) => direction * (start(left) - start(right)),
        );
        const batches = EventArchive.#batches(ordered, Math.min(limit, DECODED_ROWS));

        // decode whole scopes of a kind that updates its events, as an older image may match alone
        const decoding = kind.buffer === "log" ? { scopes: filter.scopes } : filter;
        const match = EventFilter.match(kind, filter);
        let pending: DecodedSegment[] = [];
        let room = limit;
        for (const [index, batch] of batches.entries()) {
            const decoded = await this.#decodeBatch(kind, batch, decoding, database);
            pending.push(...decoded);

            // take the events before the next batch, whose images are all decoded
            const next = batches[index + 1]?.[0];
            const isBefore = (event: Event) =>
                next === undefined || direction * (start(next) - event.time) > 0;
            const page = EventArchive.#latest(pending)
                .filter(isBefore)
                .filter((event) => EventCursor.isPast(event, after, order) && match(event))
                .toSorted((one, other) => direction * EventCursor.compare(one, other))
                .slice(0, room);
            yield page;

            // stop after a full page, else store the images a later segment may replace
            room -= page.length;
            if (room === 0) {
                return;
            }
            pending = pending
                .map(({ segment, events }) => ({
                    segment,
                    events: events.filter((event) => !isBefore(event)),
                }))
                .filter(({ events }) => events.length > 0);
        }
    }

    /** Group segments in order into batches of at most some rows, or of one segment. */
    static #batches(segments: readonly ChosenSegment[], most: number): ChosenSegment[][] {
        // open the first batch at the first segment
        const batches: ChosenSegment[][] = [];
        let rows = Infinity;
        for (const segment of segments) {
            // start a batch once the last is full
            rows += segment.rows;
            if (rows > most) {
                batches.push([]);
                rows = segment.rows;
            }
            batches.at(-1)?.push(segment);
        }

        return batches;
    }

    /** Decode a batch of segments at once, failing once a collection deleted one. */
    #decodeBatch(
        kind: EventKind,
        segments: readonly ChosenSegment[],
        filter: EventFilter,
        database: DatabaseConnection,
    ): Promise<DecodedSegment[]> {
        return this.#scope.span(
            "destack.event.decode",
            { "destack.event.kind": kind.key, "destack.event.segments": segments.length },
            () =>
                Promise.all(
                    segments.map(async (segment) => {
                        const file = this.#file(segment.digest, segment.bytes, database);
                        const events = await SegmentFile.decode(kind, segment.scope, file, filter);

                        return { segment, events };
                    }),
                ),
        );
    }

    /** Take each event's image from the segment flushed last. */
    static #latest(decoded: readonly DecodedSegment[]): Event[] {
        // replace each event's image by the ones of later flushes
        const latest = new Map<string, Event>();
        for (const { events } of decoded.toSorted(
            (left, right) => left.segment.flushedAt - right.segment.flushedAt,
        )) {
            for (const event of events) {
                latest.set(event.id, event);
            }
        }

        return [...latest.values()];
    }

    /** Write events as a content-named segment and catalog it with the caller's change. */
    async #write(
        kind: EventKind,
        scope: string,
        events: readonly Event[],
        times: { readonly now: number; readonly flushedAt: number },
        previous: string | null,
        change: (transaction: DatabaseConnection) => Promise<void>,
    ): Promise<void> {
        // apply the caller's change alone for events already past their retention
        const first = present(events.at(0), "a segment's first event");
        const last = present(events.at(-1), "a segment's last event");
        const expiresAt = EventTime.milliseconds(last.time) + kind.policy.retention;
        const { now, flushedAt } = times;
        if (expiresAt <= now) {
            await this.#database.transaction(change);

            return;
        }

        // store the blob, locked until expiry for a locked kind
        const data = await SegmentFile.encode(kind, events);
        const upload = await BlobUpload.bytes(data, this.#database.state.environment.crypto);
        const { digest } = upload;
        const id = `${String(first.time)}-${String(last.time)}-${digest.slice(0, 16)}`;
        const lease = kind.isLocked ? { until: expiresAt, isLocked: true } : undefined;
        await this.#blobs.put([upload], lease);

        // catalog it with the caller's change
        await this.#database.transaction(async (transaction) => {
            await transaction
                .insert(eventSegment)
                .values({
                    id,
                    kind: kind.key,
                    scope,
                    from: first.time,
                    to: last.time,
                    rows: events.length,
                    bytes: data.byteLength,
                    keys: SegmentFile.keyIndex(kind, events),
                    ids: BloomFilter.build(events.map((event) => event.id)),
                    grams: BloomFilter.build(searchedGrams(kind, events)),
                    digest,
                    previous,
                    flushedAt,
                    expiresAt,
                })
                .onConflictDoNothing();
            await change(transaction);
        });
    }

    /** Read the digest of a scope's latest segment of a kind, absent before its first. */
    async #latestDigest(kind: EventKind, scope: string): Promise<string | null> {
        const [latest] = await this.#database
            .select({ digest: eventSegment.digest })
            .from(eventSegment)
            .where(and(eq(eventSegment.kind, kind.key), eq(eventSegment.scope, scope)))
            .orderBy(desc(eventSegment.flushedAt), desc(eventSegment.to))
            .limit(1);

        return latest?.digest ?? null;
    }

    /** Read a scope's segments of a kind in time order. */
    async #catalog(kind: EventKind, scope: string) {
        return this.#database
            .select()
            .from(eventSegment)
            .where(and(eq(eventSegment.kind, kind.key), eq(eventSegment.scope, scope)))
            .orderBy(asc(eventSegment.from));
    }

    /** Read a segment's blob through ranged reads, placing it on the first read. */
    #file(digest: Digest, byteLength: number, database: DatabaseConnection): AsyncBuffer {
        let placed: Promise<BlobPlacement> | undefined;

        return {
            byteLength,
            slice: async (start, end = byteLength) => {
                // read the range from where the blob lies
                placed ??= this.#place(digest, database);
                const placement = await placed;
                try {
                    const data = await gathered(
                        this.#blobs.slicePlaced(placement, start, end - start),
                    );

                    return data.buffer;
                } catch (error) {
                    // fail as a deleted segment if collected meanwhile
                    await this.#place(digest, database);
                    throw error;
                }
            },
        };
    }

    /** Read where a segment's blob lies, failing once a collection deleted it. */
    async #place(digest: Digest, database: DatabaseConnection): Promise<BlobPlacement> {
        const [placement] = await this.#blobs.placements([digest], database);
        if (placement === undefined) {
            throw new DeletedSegment(digest);
        }

        return placement;
    }
}

/** List the distinct three-character runs of the words in events' searched keys. */
function searchedGrams(kind: EventKind, events: readonly Event[]): string[] {
    const searched = kind.table[TABLE].fullText?.properties ?? [];
    const words = events.flatMap((event) =>
        searched.flatMap((key) => {
            const value: unknown = event.keys[key];

            return typeof value === "string" ? Tokenizer.words(value) : [];
        }),
    );

    return [...new Set(words.flatMap((word) => gramsOf(word)))];
}

/** List a word's runs of three characters, which a segment's gram filter matches. */
function gramsOf(word: string): string[] {
    const characters = Array.from(GRAPHEMES.segment(word), (piece) => piece.segment);

    return characters.length < GRAM_LENGTH
        ? []
        : characters
              .slice(0, characters.length - GRAM_LENGTH + 1)
              .map((_, start) => characters.slice(start, start + GRAM_LENGTH).join(""));
}
