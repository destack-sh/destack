import { eventTables } from "../stack/db.ts";
import {
    Order,
    and,
    asc,
    desc,
    Condition,
    count,
    eq,
    inArray,
    gt,
    lt,
    max,
    min,
    or,
    sql,
    sum,
    type SQL,
    type SQLWrapper,
    TABLE,
    listed,
    Change,
    now,
} from "@destack/db";
import {
    type BlobStore,
    ControlLoop,
    type DatabaseConnection,
    type Controller,
    type Cursor,
} from "@destack/db/database";
import { canonicalize, type JsonValue, nth, schema } from "@destack/schema";
import { EventError } from "../error/index.ts";
import { TelemetryScope } from "@destack/telemetry";
import { type ChosenSegment, eventSegment } from "../archive/catalog.ts";
import { DeletedSegment, EventArchive, type EventSelection } from "../archive/archive.ts";
import {
    type Event,
    type EventKeyFields,
    EventKind,
    EventTime,
    OUT_OF_ORDER_MILLISECONDS,
} from "../kind/kind.ts";
import { type PersonalKeyring, PersonalSeal } from "./personal-keyring.ts";
import { EventCursor, EventFilter, type EventOrder } from "../query/filter.ts";
import {
    Fold,
    type Series,
    SeriesFold,
    type SeriesRequest,
    type StepFold,
} from "../query/series.ts";
import type { Clock, Environment } from "@destack/environment";

/** The events one query page has unless it asks for another number. */
const PAGE_EVENTS = 100;

/** The reads a query retries while flushes and compactions change the catalog under it. */
const SNAPSHOT_ATTEMPTS = 5;

/** The time a query may spend reading hot events from the log: 10 ms, under one 60 Hz frame. */
const HOT_READ_MILLISECONDS = 10;

/** The time a query spends on one hot event in the log, measured at 640-byte rows: 4.7 µs. */
const HOT_EVENT_MILLISECONDS = 0.0047;

/** The most hot events a kind leaves in the log before its flush: 2127, one hot read's worth. */
const HOT_EVENTS = Math.floor(HOT_READ_MILLISECONDS / HOT_EVENT_MILLISECONDS);

/** What an event has besides its identity and time. */
const MovedEvent = schema.object({
    /** The scope it happened in. */
    scope: schema.string(),
    /** The query keys. */
    keys: schema.record(schema.string(), schema.json()),
    /** The data. */
    data: schema.json(),
});

/** A page of events in time order and the cursor after its last one. */
export interface EventPage<Fields extends EventKeyFields, Data extends JsonValue> {
    /** The events. */
    readonly events: readonly Event<Fields, Data>[];
    /** The cursor after the last event, absent once no event follows. */
    readonly cursor: EventCursor | undefined;
}

/** What a host stores events of some kinds with. */
export interface EventStoreOptions {
    /** The blobs of the segments, over the database of the hot events and the segment catalog. */
    readonly blobs: BlobStore;
    /** The stored kinds. */
    readonly kinds: readonly EventKind[];
    /** The keyring sealing personal values, needed by kinds with a subject. */
    readonly personal?: PersonalKeyring;
    /** The clock segments flush, compact and expire by, and the telemetry the store traces on. */
    readonly environment: Pick<Environment, "clock" | "telemetry">;
}

/** The append-only events of a host's scopes. */
export class EventStore {
    /** The blobs of the segments, over the database of the hot events and the catalog. */
    readonly blobs: BlobStore;
    /** The kinds by their key, each start registering the kinds it stores. */
    readonly #kinds = new Map<string, EventKind>();
    /** The segments. */
    readonly #archive: EventArchive;
    /** The keyring sealing personal values. */
    readonly #personal: PersonalKeyring | undefined;
    /** The clock that tells a late event from a recent one, as segments flush by it. */
    readonly #clock: Clock;
    /** The spans and durations of the store's verbs, and the dropped writes it captures. */
    readonly #telemetry: TelemetryScope;
    /** The at-most-once events whose write failed, lost. */
    readonly #dropped;
    /** The age of the oldest event each flush of the log takes. */
    readonly #flushLag;

    /** Store events of some kinds over a host's blobs and their database. */
    constructor(options: EventStoreOptions) {
        // store segments under each kind's policy, flushed and delivered by the controllers
        this.blobs = options.blobs;
        this.#telemetry = TelemetryScope.of(
            import.meta.destack.package,
            options.environment.telemetry,
        );
        this.#dropped = this.#telemetry.metric.counter("destack.event.dropped", {
            unit: "{event}",
            attributes: {},
        });
        this.#flushLag = this.#telemetry.metric.gauge("destack.event.flush.lag", {
            unit: "ms",
            description:
                "The age of the oldest event a flush of the log takes, which a stalled flush raises.",
            attributes: {},
        });
        this.#archive = new EventArchive({
            blobs: options.blobs,
            environment: options.environment,
        });
        this.#personal = options.personal;
        this.#clock = options.environment.clock;
        this.register(options.kinds);
    }

    /** The database of the hot events, the segment catalog and the blobs. */
    get database(): DatabaseConnection {
        return this.blobs.database;
    }

    /** Store events of some more kinds, replacing an earlier kind of the same key. */
    register(kinds: readonly EventKind[]): void {
        // require a keyring for subjects
        if (this.#personal === undefined && kinds.some((kind) => kind.subject !== undefined)) {
            throw new TypeError("event kinds with a subject need a personal keyring");
        }

        // refuse a kind listed twice
        const keys = kinds.map((kind) => kind.key);
        const repeated = keys.find((key, index) => keys.indexOf(key) !== index);
        if (repeated !== undefined) {
            throw new TypeError(`event kind '${repeated}' is registered twice`);
        }

        // register each kind by its key, declaring its tables, which the database's migrations create
        for (const kind of kinds) {
            this.#kinds.set(kind.key, kind);
        }
        this.database.state.declare(eventTables(kinds));
    }

    /** Declare the controllers flushing aged events and expiring segments. */
    controllers(): Controller[] {
        // expire segments past their retention, leaving their blobs to collection
        const archive = this.#archive;
        const clock = this.#clock;
        const expiry: Controller<typeof eventSegment> = {
            name: ControlLoop.controllerName(eventSegment, "expire"),
            table: eventSegment,
            when: { expiresAt: { lte: now } },
            by: ["scope"],
            reconcile: async (rows) => archive.expire(rows),
        };

        return [
            ...[...this.#kinds.values()]
                .filter((kind) => kind.buffer === "table")
                .map((kind): Controller => ({
                    name: ControlLoop.controllerName(kind.table, "flush"),
                    table: kind.table,
                    when: {
                        time: {
                            lte: now.microseconds().minus({
                                milliseconds: Math.max(
                                    kind.policy.flush.maxAge,
                                    OUT_OF_ORDER_MILLISECONDS + 1,
                                ),
                            }),
                        },
                    },
                    by: ["scope"],
                    reconcile: async (rows) => {
                        // read the scope and the time
                        const scope = schema.string().parse(nth(rows, 0)["scope"]);
                        const at = clock.now();

                        // flush full segments and compact small ones
                        let flushed: number;
                        do {
                            flushed = await archive.flush(kind, scope, at);
                        } while (flushed === kind.policy.flush.maxRows);
                        await archive.compact(kind, scope, at);
                    },
                })),
            expiry,
        ];
    }

    /** Declare the cursors flushing the hot events in the log. */
    cursors(): Cursor[] {
        return [...this.#kinds.values()]
            .filter((kind) => kind.buffer === "log")
            .map((kind): Cursor => ({
                ...EventStore.#flushCursor(kind),
                take: async () => {
                    await this.#flushPage(kind);
                },
            }));
    }

    /** Flush the events in the log through its end, as a space's move needs before its handoff. */
    async flush(): Promise<void> {
        // read the log's end once
        const { log } = this.database;
        const { sequence } = await log.position();

        // flush each log kind's pages until its checkpoint passes the end
        for (const kind of this.#kinds.values()) {
            if (kind.buffer === "log") {
                const name = EventStore.#flushCursor(kind).name;
                while (((await log.checkpoint(name)) ?? 0) < sequence) {
                    await this.#flushPage(kind);
                }
            }
        }
    }

    /** Count the events that only the log has, by the name of their kind. */
    async unflushed(): Promise<ReadonlyMap<string, number>> {
        // count each log kind's events past its checkpoint
        const { log } = this.database;
        const counts = new Map<string, number>();
        for (const kind of this.#kinds.values()) {
            if (kind.buffer === "log") {
                const after = (await log.checkpoint(EventStore.#flushCursor(kind).name)) ?? 0;
                counts.set(kind.name, await log.count(kind.table, after));
            }
        }

        return counts;
    }

    /** Flush a kind's claimed page of the log into segments, moving its checkpoint past it. */
    async #flushPage(kind: EventKind): Promise<void> {
        // place the checkpoint at the log's oldest retained change once
        const { log } = this.database;
        const cursor = EventStore.#flushCursor(kind);
        const at = this.#clock.now();
        const expiresAt = at + cursor.batch.age;
        const placed = await log.checkpoint(cursor.name);
        if (placed === undefined) {
            await log.place(cursor, expiresAt);
        }

        // claim the page through the log's end
        const after = placed ?? 0;
        const { sequence } = await log.position();
        const claim =
            sequence > after ? await log.claim(cursor, after, sequence, at, expiresAt) : undefined;
        if (claim === undefined) {
            return;
        }

        // record the age of the oldest change the page takes
        const changes = await log.range({ tables: cursor.tables, after }, claim.through);
        if (changes.length > 0) {
            this.#flushLag.record(at - Math.min(...changes.map((change) => change.changedAt)));
        }

        // write the latest images as segments and move the checkpoint with the last
        await this.#archive.append(kind, kind.latest(changes), at, async (transaction) => {
            await transaction.log.move(cursor, after, claim.through, expiresAt);
        });
    }

    /** Describe a kind's flush cursor: its checkpoint, table and batch. */
    static #flushCursor(kind: EventKind) {
        return {
            name: `${kind.table[TABLE].sqlName}/flush`,
            tables: [kind.table],
            batch: { age: kind.policy.flush.maxAge, size: HOT_EVENTS },
            isClaimed: true,
        };
    }

    /** Append events of a kind once each, sealing personal values. */
    append<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        events: readonly Event<Fields, Data>[],
        transaction?: DatabaseConnection,
    ): Promise<void> {
        return this.#append(kind, events, transaction);
    }

    /** Check, seal and write events, counting those appended and those dropped. */
    async #append<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        events: readonly Event<Fields, Data>[],
        transaction: DatabaseConnection | undefined,
    ): Promise<void> {
        // refuse a transaction for a kind whose events outlive the work recording them
        this.kind(kind.key);
        if (transaction !== undefined && kind.delivery === "at-most-once") {
            throw new TypeError(
                `event kind '${kind.key}' is stored at most once and cannot join a caller's transaction`,
            );
        }

        // check and seal the events, leaving out late repeats of flushed ones
        const prepared = await this.#prepare(kind, events, transaction);
        const stored =
            kind.delivery === "exactly-once"
                ? await this.#skipFlushed(kind, prepared, transaction)
                : prepared;
        if (stored.length === 0) {
            return;
        }

        // append them in the caller's transaction or the store's, counting a dropped write
        const write = (connection: DatabaseConnection) => this.#write(kind, stored, connection);
        if (transaction !== undefined) {
            await write(transaction);
        } else if (kind.delivery === "at-most-once") {
            const isWritten = await this.database.transaction(write).then(
                () => true,
                (error: unknown) => {
                    this.#telemetry.captureException(error);

                    return false;
                },
            );
            if (!isWritten) {
                this.#dropped.add(stored.length);

                return;
            }
        } else {
            await this.database.transaction(write);
        }
    }

    /** Replace the latest image of hot events in the log. */
    async update<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        changes: readonly {
            readonly before: Event<Fields, Data>;
            readonly after: Event<Fields, Data>;
        }[],
        transaction: DatabaseConnection,
    ): Promise<void> {
        // refuse table kinds and moved events
        this.kind(kind.key);
        const moved = changes.find(
            ({ before, after }) =>
                before.scope !== after.scope ||
                before.id !== after.id ||
                before.time !== after.time,
        );
        if (kind.buffer !== "log") {
            throw new TypeError(
                `event kind '${kind.key}' stores its hot events in a table, which only appends`,
            );
        } else if (moved !== undefined) {
            throw new TypeError(
                `cannot update event '${moved.before.id}' of '${kind.key}': its scope, identity and time stay`,
            );
        }

        // seal both images and append the updates to the log
        const before = await this.#prepare(
            kind,
            changes.map((change) => change.before),
            transaction,
        );
        const after = await this.#prepare(
            kind,
            changes.map((change) => change.after),
            transaction,
        );
        await transaction.log.append(
            kind.table,
            after.map((event, index) => ({
                operation: "update",
                before: kind.row(nth(before, index)),
                after: kind.row(event),
            })),
        );
    }

    /** Read a page of some scopes' events in time order, hot and flushed alike. */
    query<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        page: {
            readonly after?: EventCursor;
            readonly limit?: number;
            readonly order?: EventOrder;
        } = {},
    ): Promise<EventPage<Fields, Data>> {
        return this.#telemetry.span("destack.event.query", { "destack.event.kind": kind.key }, () =>
            this.#query(kind, filter, page),
        );
    }

    /** Read one event past a page, hot and flushed alike, and open the page's. */
    async #query<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        page: {
            readonly after?: EventCursor;
            readonly limit?: number;
            readonly order?: EventOrder;
        },
    ): Promise<EventPage<Fields, Data>> {
        // read one event past the page, hot and flushed alike, and open the page's
        EventFilter.check(kind, filter);
        const limit = page.limit ?? PAGE_EVENTS;
        const candidates = await this.#candidates(
            kind,
            filter,
            page.after,
            limit + 1,
            page.order ?? "ascending",
        );
        const events = await Promise.all(
            candidates.slice(0, limit).map((candidate) => this.#open(kind, candidate)),
        );

        // end the page after its last event while another follows
        const final = events.at(-1);

        return {
            events,
            cursor:
                candidates.length > limit && final !== undefined
                    ? { time: final.time, id: final.id }
                    : undefined,
        };
    }

    /** Read one event of some scopes by its identity, hot or flushed. */
    async get<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        key: Pick<EventFilter, "scopes"> & Pick<Event, "id">,
    ): Promise<Event<Fields, Data> | undefined> {
        const page = await this.query(
            kind,
            { scopes: key.scopes, where: { id: key.id } },
            { limit: 1 },
        );

        return page.events.at(0);
    }

    /** Read every event of a scope a filter selects in time order, page by page. */
    async *export<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
    ): AsyncGenerator<Event<Fields, Data>> {
        let after: EventCursor | undefined;
        do {
            const page = await this.query(kind, filter, after === undefined ? {} : { after });
            yield* page.events;
            after = page.cursor;
        } while (after !== undefined);
    }

    /** Fold a scope's events into a series per group of key values. */
    series<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        request: SeriesRequest<Fields>,
    ): Promise<Series[]> {
        return this.#telemetry.span(
            "destack.event.series",
            { "destack.event.kind": kind.key },
            () => this.#series(kind, filter, request),
        );
    }

    /** Fold hot events in SQL and flushed ones in turn, or every opened event for its data. */
    async #series<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        request: SeriesRequest<Fields>,
    ): Promise<Series[]> {
        // refuse fields the kind lacks
        const { fold, group = [], measure } = request;
        EventFilter.check(kind, filter, [...group, ...(measure === undefined ? [] : [measure])]);

        // refuse a quantile of a kind recording no distributions
        const { from } = EventFilter.range(filter);
        const series = new SeriesFold(request, from);
        const isQuantile = Fold.isQuantile(fold);
        if (isQuantile && kind.distribution === undefined) {
            throw EventError.of(
                "SERIES_INVALID",
                `series '${fold}' is invalid: missing distributions in kind '${kind.key}'`,
            );
        }

        // refuse a fold of text
        Fold.check(fold, kind, measure);

        // fold the hot events in SQL and the flushed ones in turn
        if (fold !== "last" && fold !== "unique" && !isQuantile) {
            const match = EventFilter.match(kind, filter);
            const isLogged = kind.buffer === "log";
            return await this.#snapshot(
                kind,
                filter,
                {},
                async () => {
                    // fold a table's events in SQL, and read a log's
                    const rows = isLogged ? [] : await this.#hotSeries(kind, filter, series);
                    const events = isLogged ? await this.#logged(kind, filter) : [];

                    return { rows, events, shadowed: new Set(events.map((event) => event.id)) };
                },
                async (hot, flushed) => {
                    // start with the hot events
                    const whole = new SeriesFold(request, from);
                    const add = (event: Event) =>
                        whole.addEvent({
                            time: event.time,
                            keys: EventFilter.flatten(kind, event),
                            distribution: undefined,
                        });
                    for (const row of hot.rows) {
                        whole.add(row.keys, row.start ?? whole.stepStart(0), row.fold);
                    }
                    hot.events.filter((event) => match(event)).forEach(add);

                    // fold the flushed events they leave as each segment arrives
                    for await (const events of flushed) {
                        events.filter((event) => !hot.shadowed.has(event.id)).forEach(add);
                    }

                    return whole.close();
                },
            );
        }
        // fold each opened event the filter selects, with its distribution
        else {
            for await (const event of this.export(kind, filter)) {
                series.addEvent({
                    time: event.time,
                    keys: EventFilter.flatten(kind, event),
                    distribution: kind.readDistribution(event.data),
                });
            }
        }

        return series.close();
    }

    /** Read a page of some scopes' events in commit order after a log sequence. */
    changes<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        after: number,
        limit?: number,
    ): Promise<{ readonly events: readonly Event<Fields, Data>[]; readonly sequence: number }> {
        return this.#telemetry.span(
            "destack.event.changes",
            { "destack.event.kind": kind.key },
            async () => {
                // read the page of the kind's committed appends after the sequence
                EventFilter.check(kind, filter);
                const page = await this.database.log.read({
                    tables: [kind.table],
                    scopes: filter.scopes,
                    after,
                    ...(limit === undefined ? {} : { limit }),
                });

                return {
                    events: await this.#appended(kind, filter, page.changes),
                    sequence: page.sequence,
                };
            },
        );
    }

    /** Read the events some scopes appended after a log sequence through another, as one page. */
    range<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        after: number,
        through: number,
    ): Promise<readonly Event<Fields, Data>[]> {
        return this.#telemetry.span(
            "destack.event.range",
            { "destack.event.kind": kind.key },
            async () => {
                // read the kind's committed appends in the range
                EventFilter.check(kind, filter);
                const changes = await this.database.log.range(
                    { tables: [kind.table], scopes: filter.scopes, after },
                    through,
                );

                return await this.#appended(kind, filter, changes);
            },
        );
    }

    /** Open each event some changes append that a filter selects, in commit order. */
    async #appended<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        changes: readonly Change[],
    ): Promise<Event<Fields, Data>[]> {
        // open the appends and updates the filter selects
        const match = EventFilter.match(kind, filter);
        const appended = changes
            .filter((change) => change.operation !== "delete" && Change.of(change, kind.table))
            .map((change) => kind.event(Change.image(change)))
            .filter((stored) => match(stored));
        const events: Event<Fields, Data>[] = [];
        for (const stored of appended) {
            events.push(await this.#open(kind, stored));
        }

        return events;
    }

    /** Forget a person by their subject keys' values, erasing their sealed personal values. */
    forget(subject: readonly string[]): Promise<void> {
        return this.#telemetry.span("destack.event.forget", {}, async () => {
            // refuse a store without a keyring, then erase the person's key
            if (this.#personal === undefined) {
                throw new TypeError(
                    "a store without a personal keyring cannot encrypt personal values",
                );
            }
            await this.#personal.forget(EventKind.person(subject));
        });
    }

    /** Check events against their kind, seal their personal values and drop their secrets. */
    async #prepare<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        events: readonly Event<Fields, Data>[],
        transaction: DatabaseConnection | undefined,
    ): Promise<Event[]> {
        return Promise.all(
            events.map(async (event) => {
                // seal its personal values and drop its secrets
                const { keys, data } = event;
                const sealed = await PersonalSeal.seal(
                    kind,
                    keys,
                    data,
                    this.#personal,
                    transaction,
                );

                return {
                    scope: event.scope,
                    id: event.id,
                    time: event.time,
                    keys: kind.keyValues(keys),
                    data: sealed,
                };
            }),
        );
    }

    /** Write checked events in one transaction. */
    async #write(
        kind: EventKind,
        stored: readonly Event[],
        transaction: DatabaseConnection,
    ): Promise<void> {
        // append the log's hot events as inserts of the kind's table
        if (kind.buffer === "log") {
            await transaction.log.append(
                kind.table,
                stored.map((event) => ({ operation: "insert", after: kind.row(event) })),
            );

            return;
        }

        // write the events, requiring each one stored before to repeat its contents
        const table = kind.table[TABLE];
        const written = await transaction
            .insert(kind.table)
            .values(stored.map((event) => kind.row(event)))
            .onConflictDoNothing()
            .returning({ id: table.column("id") });
        const isWritten = new Set(written.map((row) => row.id));
        const repeated = stored.filter((event) => !isWritten.has(event.id));
        if (repeated.length > 0) {
            await this.#requireRepeats(kind, repeated, transaction);
        }
    }

    /** Skip late events a segment holds already, refusing one stored with other contents. */
    async #skipFlushed(
        kind: EventKind,
        prepared: readonly Event[],
        transaction: DatabaseConnection | undefined,
    ): Promise<Event[]> {
        // look up only events past the out-of-order window, which a flush may have taken
        // NOTE #Robustness: a flush committing between this lookup and the insert lets a late repeat through
        const horizon = EventTime.horizon(this.#clock.now());
        const unflushed: Event[] = [];
        for (const event of prepared) {
            const flushed =
                event.time < horizon
                    ? await this.#archive.find(kind, event.scope, event.id, transaction)
                    : undefined;

            // keep a new event, leave out an equal repeat, and refuse a changed one
            if (flushed === undefined) {
                unflushed.push(event);
            } else if (searchedText(kind, flushed) !== searchedText(kind, event)) {
                throw EventError.of(
                    "CONTENTS_BLOCKED",
                    `cannot store event '${event.id}' of '${kind.key}': already stored with other contents`,
                );
            }
        }

        return unflushed;
    }

    /** Require stored events to repeat their time, keys and data. */
    async #requireRepeats(
        kind: EventKind,
        repeated: readonly Event[],
        transaction: DatabaseConnection,
    ): Promise<void> {
        // read the stored events of the repeated identities
        const table = kind.table[TABLE];
        const rows = await transaction
            .select()
            .from(kind.table)
            .where(
                inArray(
                    table.column("id"),
                    repeated.map((event) => event.id),
                ),
            );
        const kept = new Map(
            rows.map((row) => {
                const event = kind.event(row);

                return [event.id, searchedText(kind, event)];
            }),
        );

        // refuse an identity stored with other contents
        const changed = repeated.find((event) => kept.get(event.id) !== searchedText(kind, event));
        if (changed !== undefined) {
            throw EventError.of(
                "CONTENTS_BLOCKED",
                `cannot store event '${changed.id}' of '${kind.key}': already stored with other contents`,
            );
        }
    }

    /** Read the hot and flushed events after a cursor in time order, once each. */
    async #candidates(
        kind: EventKind,
        filter: EventFilter,
        after: EventCursor | undefined,
        limit: number,
        order: EventOrder,
    ): Promise<Event[]> {
        // read both sides of one catalog state
        const page = { after, order, limit };
        const { hot, flushed } = await this.#snapshot(
            kind,
            filter,
            page,
            () => this.#hot(kind, filter, after, limit, order),
            async (read, events) => ({
                hot: read,
                flushed: (await Array.fromAsync(events)).flat(),
            }),
        );

        // merge the hot images over the flushed ones in page order
        const direction = order === "ascending" ? 1 : -1;
        const unshadowed = flushed.filter((event) => !hot.shadowed.has(event.id));

        return [...hot.events, ...unshadowed]
            .toSorted((left, right) => direction * EventCursor.compare(left, right))
            .slice(0, limit);
    }

    /** Read hot and flushed events of one consistent catalog state. */
    async #snapshot<Hot extends { readonly shadowed: ReadonlySet<string> }, Result>(
        kind: EventKind,
        filter: EventFilter,
        { after, order = "ascending", limit }: EventSelection,
        read: () => Promise<Hot>,
        merge: (hot: Hot, flushed: AsyncIterable<readonly Event[]>) => Promise<Result>,
    ): Promise<Result> {
        // read the catalog, the hot events and the catalog again, until both catalog reads agree
        for (let attempt = 1; attempt <= SNAPSHOT_ATTEMPTS; attempt += 1) {
            const before = await this.#archive.choose(kind, filter, after, order);
            const hot = await read();
            const current = await this.#archive.choose(kind, filter, after, order);

            // read again once the catalog changed
            if (!sameSegments(before, current)) {
                continue;
            }

            // merge as many flushed events more as hot ones may replace, unless a segment is deleted
            const flushed = this.#archive.decode(kind, current, filter, {
                after,
                order,
                limit: limit === undefined ? undefined : limit + hot.shadowed.size,
            });
            try {
                return await merge(hot, flushed);
            } catch (error) {
                if (!(error instanceof DeletedSegment)) {
                    throw error;
                }
            }
        }

        throw EventError.of(
            "UPDATE_CONFLICT",
            `cannot read the segments of '${kind.key}' in '${filter.scopes.join(", ")}': kept changing during a read`,
        );
    }

    /** Read the hot events a filter selects after a cursor, at most a number. */
    async #hot(
        kind: EventKind,
        filter: EventFilter,
        after: EventCursor | undefined,
        limit: number,
        order: EventOrder,
    ): Promise<{ readonly events: Event[]; readonly shadowed: ReadonlySet<string> }> {
        // take the selected hot events past the cursor in page order
        if (kind.buffer === "log") {
            const direction = order === "ascending" ? 1 : -1;
            const match = EventFilter.match(kind, filter);
            const latest = await this.#logged(kind, filter);
            const events = latest
                .filter((event) => match(event) && EventCursor.isPast(event, after, order))
                .toSorted((left, right) => direction * EventCursor.compare(left, right))
                .slice(0, limit);

            return { events, shadowed: new Set(latest.map((event) => event.id)) };
        }

        // select the table's events past the cursor in the page's order
        const table = kind.table;
        const past = order === "ascending" ? gt : lt;
        const direction = order === "ascending" ? asc : desc;
        const rows = await this.database
            .select()
            .from(table)
            .where(
                and(
                    this.#selection(kind, filter),
                    after === undefined
                        ? undefined
                        : or(
                              past(table.time, after.time),
                              and(eq(table.time, after.time), past(table.id, after.id)),
                          ),
                ),
            )
            .orderBy(direction(table.time), direction(table.id))
            .limit(limit);

        // let each hot event replace its flushed copy
        const events = rows.map((row) => kind.event(row));

        return { events, shadowed: new Set(events.map((event) => event.id)) };
    }

    /** Read the latest image of each hot event in the log in a filter's scopes. */
    async #logged(kind: EventKind, filter: EventFilter): Promise<Event[]> {
        // read past the flush checkpoint
        const log = this.database.log;
        const id = EventFilter.identity(filter);
        const selection = {
            tables: [kind.table],
            scopes: filter.scopes,
            after: (await log.checkpoint(EventStore.#flushCursor(kind).name)) ?? 0,
            ...(id === undefined ? {} : { key: { id } }),
        };

        // read through the log's end
        const { sequence } = await log.position();

        return kind.latest(await log.range(selection, sequence));
    }

    /** Fold the hot events in SQL per step and group. */
    async #hotSeries(
        kind: EventKind,
        filter: EventFilter,
        series: SeriesFold<EventKeyFields>,
    ): Promise<
        {
            readonly start: number | undefined;
            readonly keys: Readonly<Record<string, unknown>>;
            readonly fold: StepFold;
        }[]
    > {
        // group by the step's start and each grouping key's column or map entry in the selection
        const table = kind.table;
        const { measure, group, width } = series;
        const namespace = EventFilter.namespace(kind, filter, {
            text: group,
            numeric: measure === undefined ? [] : [measure],
        });
        const columns: SQLWrapper[] = group.map((name) => Order.expression(table, name, namespace));
        const step = sql.raw(String(width ?? 1));
        const start: SQL = sql`(${table.time} / ${step}) * ${step}`;
        const value: SQLWrapper =
            measure === undefined ? sql`0` : Order.expression(table, measure, namespace);
        const rows = await this.database
            .select({
                ...(width === undefined ? {} : { start }),
                events: count(),
                sum: sum(value),
                min: min(value.getSQL()),
                max: max(value.getSQL()),
                ...Object.fromEntries(
                    columns.map((column, index) => [
                        `key${String(index)}`,
                        sql`${column}`.as(`key${String(index)}`),
                    ]),
                ),
            })
            .from(table)
            .where(
                and(
                    this.#selection(kind, filter),
                    measure === undefined ? undefined : sql`${value} IS NOT NULL`,
                ),
            )
            .groupBy(
                ...(width === undefined ? [] : [start]),
                ...columns.map((_, index) => sql.identifier(`key${String(index)}`)),
            )
            .having(sql`${count()} > 0`);

        // read each row's group and partial fold
        return rows.map((row) => {
            const held: Readonly<Record<string, unknown>> = row;

            return {
                start: width === undefined ? undefined : Number(held["start"]),
                keys: Object.fromEntries(
                    group.map((name, index) => [name, held[`key${String(index)}`]]),
                ),
                fold: {
                    events: Number(held["events"]),
                    sum: Number(held["sum"]),
                    min: Number(held["min"]),
                    max: Number(held["max"]),
                    last: undefined,
                    distinct: undefined,
                    distribution: undefined,
                },
            };
        });
    }

    /** Select a filter's scope, time range and condition over a kind's hot events. */
    #selection(kind: EventKind, filter: EventFilter): SQL {
        const table = kind.table;
        const where = EventFilter.where(kind, filter);

        return and(
            listed(table.scope, sql.param(JSON.stringify(filter.scopes))),
            where === undefined
                ? undefined
                : Condition.render(where, table, EventFilter.namespace(kind, filter)),
        );
    }

    /** Open a stored event as its kind types it. */
    async #open<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        stored: Event,
    ): Promise<Event<Fields, Data>> {
        const keys = kind.parseKeys(stored.keys);
        const data = await PersonalSeal.open(kind, keys, stored.data, this.#personal);

        return {
            scope: stored.scope,
            id: stored.id,
            time: stored.time,
            keys,
            data: kind.parseData(data),
        };
    }

    /** Read the events of a segment as stored, also one of another scope. */
    async segment(kind: EventKind, segment: ChosenSegment): Promise<Event[]> {
        const pages = this.#archive.decode(kind, [segment], { scopes: [segment.scope] });

        return (await Array.fromAsync(pages)).flat();
    }

    /** Move past events of another scope into this store once, as a function writes them. */
    async move(
        kind: EventKind,
        events: readonly Event[],
        write: (text: string) => string,
        key: PersonalKeyring["key"],
    ): Promise<void> {
        // open the personal values with the keys they have there
        const personal = this.#personal;
        const keyring =
            personal === undefined
                ? undefined
                : {
                      environment: personal.environment,
                      currentKey: personal.currentKey.bind(personal),
                      forget: personal.forget.bind(personal),
                      key,
                  };
        const moved = await Promise.all(
            events.map(async ({ scope, id, time, keys, data }) => {
                const opened = await PersonalSeal.open(kind, keys, data, keyring);
                const text = write(JSON.stringify({ scope, keys, data: opened }));

                return { id, time, ...MovedEvent.parse(JSON.parse(text)) };
            }),
        );

        // seal them for the new person
        const sealed = await this.#prepare(kind, moved, undefined);
        await this.#archive.import(kind, sealed, this.#clock.now());
    }

    /** The stored kinds. */
    get kinds(): readonly EventKind[] {
        return [...this.#kinds.values()];
    }

    /** Report whether the store has a kind. */
    has(kind: EventKind): boolean {
        return this.#kinds.has(kind.key);
    }

    /** Find a stored kind by its key, refusing a key no stored kind has. */
    kind(key: string): EventKind {
        const kind = this.#kinds.get(key);
        if (kind === undefined) {
            throw new TypeError(`this store has no event kind '${key}'`);
        }

        return kind;
    }
}

/** Report whether two catalog reads chose the same segments. */
function sameSegments(
    left: readonly { readonly id: string }[],
    right: readonly { readonly id: string }[],
): boolean {
    return (
        left.length === right.length &&
        left.every((segment, index) => segment.id === right[index]?.id)
    );
}

/** Write an event's time, keys and data without personal values, which each seal writes anew. */
function searchedText(kind: EventKind, event: Event): string {
    const data = kind.mapSensitive(event.data, (value, sensitivity) =>
        sensitivity === "personal" ? undefined : value,
    );

    return canonicalize({ time: event.time, keys: kind.keyValues(event.keys), data });
}
