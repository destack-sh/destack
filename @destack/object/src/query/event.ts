import { ReplicaSet } from "@destack/sync";
import { type Row, TABLE } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { ObjectError } from "../error/error.ts";
import {
    Event,
    EventCursor,
    type EventKeyFields,
    type EventKind,
    type EventOrder,
    type Series,
    type SeriesRequest,
    type EventFilter,
} from "@destack/event";
import type { EventPage, EventStore } from "@destack/event/store";
import { schema, type JsonValue } from "@destack/schema";
import { Caller } from "@destack/access";

import { Page } from "../method/page.ts";
import type { MethodCall } from "../method/call.ts";
import type { Session } from "../method/reader.ts";
import { type EventRequest, SeriesRecord } from "../handler/record.ts";
import type { ListInput } from "./list.ts";

/** The list input fields only the SQL dataflow serves, which the event log refuses. */
const DATAFLOW_FIELDS = [
    "extras",
    "with",
    "aggregate",
    "deleted",
    "archived",
    "at",
    "branch",
] as const;

/** The event log behind an events type: `create` appends to it, `list` and `get` read it. */
export const EventLog = {
    /** Append created rows as events of the scope. */
    async append(context: MethodCall, records: readonly Row[]): Promise<void> {
        // read each record's row as its event
        const kind = context.object.eventKind();
        const table = context.object.table[TABLE];
        const events = records.map((record) => kind.event(table.row(record)));

        // append events recorded exactly once as the call commits
        const { transaction } = context;
        const store = context.execution.store.events;
        if (kind.delivery === "exactly-once") {
            transaction.record((committing) => store.append(kind, events, committing));
        }
        // append events recorded at most once alone, outliving a failed call
        else {
            await store.append(kind, events);
        }
    },

    /** Read a page of the scope's events the caller may read, in time order. */
    async page(
        context: MethodCall,
        input: ListInput,
    ): Promise<{ items: Row[]; cursor: string | null }> {
        // refuse what only the SQL dataflow serves
        const kind = context.object.eventKind();
        const unserved = DATAFLOW_FIELDS.find((name) => input[name] !== undefined);
        if (unserved !== undefined) {
            throw ObjectError.of(
                "EVENTS_INVALID",
                `filter '${unserved}' is invalid: unsupported by the event log of ${context.object.name}`,
            );
        }

        // answer a caller who may read no row of the scope before reading one
        const permission = context.permission();
        const scopes = await EventLog.scopes(context, context.snapshot.database);
        if (
            scopes.length === 1 &&
            !(await context.authorization.permitsAny(context.object, permission))
        ) {
            return { items: [], cursor: null };
        }

        // read one event past the page from the log, the condition pruning segments
        const { where, orderBy, cursor, limit } = input;
        const listing = new Page(
            {
                ...(cursor === undefined ? {} : { cursor }),
                ...(limit === undefined ? {} : { limit }),
            },
            [context.object.name, context.scope],
            EventCursor,
        );
        const read = await context.execution.store.events.query(
            kind,
            {
                scopes,
                ...(where === undefined ? {} : { where }),
            },
            {
                ...(listing.after === undefined ? {} : { after: listing.after }),
                limit: listing.limit + 1,
                order: EventLog.readOrder(context, orderBy),
            },
        );

        // cut the page, then filter the rows the caller may read
        const page = listing.result(
            read.events.map((event) => kind.row(event)),
            (row) => EventCursor.parse({ time: row["time"], id: row["id"] }),
        );
        const { rows } = await context.authorization.filter(
            context.object,
            permission,
            page.items,
            { snapshot: context.authorization.snapshot },
        );

        return { items: rows, cursor: page.cursor };
    },

    /** Read one event of the scope by its identifier, hot or flushed, absent if none. */
    async row(
        context: MethodCall,
        events: EventStore,
        database: DatabaseConnection,
        id: string,
    ): Promise<Row | undefined> {
        const kind = context.object.eventKind();
        const event = await events.get(kind, {
            scopes: await EventLog.scopes(context, database),
            id,
        });

        return event === undefined ? undefined : kind.row(event);
    },

    /** List the scopes a read of a scope's events covers: the scope, and the caller's replicas. */
    async scopes(
        context: MethodCall,
        database: DatabaseConnection,
    ): Promise<readonly [string, ...string[]]> {
        const replicated = await new ReplicaSet(database).scopes(
            context.object.table,
            context.scope,
            Caller.principal(context.caller),
        );

        return [context.scope, ...replicated.filter((scope) => scope !== context.scope)];
    },

    /** Read a list's order as the event log's: by time, newest first unless asked otherwise. */
    readOrder(context: MethodCall, orderBy: ListInput["orderBy"]): EventOrder {
        // read the time's direction, refusing any other field
        const [field, ...others] = Object.entries(orderBy ?? { time: "desc" });
        if (field === undefined || field[0] !== "time" || others.length > 0) {
            throw ObjectError.of(
                "ORDER_INVALID",
                `order of ${context.object.name} is invalid: can only list in time order`,
            );
        }

        return field[1] === "asc" ? "ascending" : "descending";
    },
};

/** An event of an events object type, keyed and shaped as its kind stores it. */
export type EventOf<Type extends { readonly eventKind: () => EventKind }> =
    ReturnType<Type["eventKind"]> extends EventKind<infer Fields, infer Data>
        ? Event<Fields, Data>
        : never;

/** Where a view reads events: the store's event log, or a hook's session. */
export type EventSource = { readonly store: EventStore } | { readonly session: Session };

/** A package's reads of its event kind: pages in time order, single events and series. */
export class EventView<Fields extends EventKeyFields, Data extends JsonValue> {
    /** The event kind read. */
    readonly kind: EventKind<Fields, Data>;
    /** The store's event log, or a hook's session with its store. */
    readonly #source: EventSource;

    /** Read a kind's events through the store's event log or a hook's session. */
    constructor(kind: EventKind<Fields, Data>, source: EventSource) {
        this.kind = kind;
        this.#source = source;
    }

    /** Read a page of some scopes' events in time order. */
    async query(
        filter: EventFilter,
        page: EventPageRequest = {},
    ): Promise<EventPage<Fields, Data>> {
        // read through the event log, else through the session
        const source = this.#source;
        if ("store" in source) {
            return source.store.query(this.kind, filter, page);
        }
        const answered = await source.session.events(this.kind.table, {
            verb: "query",
            filter: EventView.#filter(filter),
            page: {
                ...(page.after === undefined ? {} : { after: page.after }),
                ...(page.limit === undefined ? {} : { limit: page.limit }),
                ...(page.order === undefined ? {} : { order: page.order }),
            },
        });

        // open the answered events with the kind's keys and data
        const { events, cursor } = EVENT_PAGE.parse(answered);

        return { events: events.map((event) => this.#open(event)), cursor };
    }

    /** Read one event of some scopes by its identity, absent if none. */
    async get(
        key: Pick<EventFilter, "scopes"> & { readonly id: string },
    ): Promise<Event<Fields, Data> | undefined> {
        // read through the event log, else through the session
        const source = this.#source;
        if ("store" in source) {
            return source.store.get(this.kind, key);
        }
        const answered = await source.session.events(this.kind.table, {
            verb: "get",
            scopes: [...key.scopes],
            id: key.id,
        });

        return answered === null ? undefined : this.#open(Event.parse(answered));
    }

    /** Read the events some scopes appended after a log sequence, and the last sequence read. */
    async changes(
        filter: EventFilter,
        after: number,
        limit?: number,
    ): Promise<{ readonly events: readonly Event<Fields, Data>[]; readonly sequence: number }> {
        // read through the event log, else through the session
        const source = this.#source;
        if ("store" in source) {
            return source.store.changes(this.kind, filter, after, limit);
        }
        const answered = await source.session.events(this.kind.table, {
            verb: "changes",
            filter: EventView.#filter(filter),
            after,
            ...(limit === undefined ? {} : { limit }),
        });

        // open the answered events with the kind's keys and data
        const { events, sequence } = EVENT_CHANGES.parse(answered);

        return { events: events.map((event) => this.#open(event)), sequence };
    }

    /** Read the events some scopes appended after a log sequence through another, as one page. */
    async range(
        filter: EventFilter,
        after: number,
        through: number,
    ): Promise<readonly Event<Fields, Data>[]> {
        // read through the event log, else through the session
        const source = this.#source;
        if ("store" in source) {
            return source.store.range(this.kind, filter, after, through);
        }
        const answered = await source.session.events(this.kind.table, {
            verb: "range",
            filter: EventView.#filter(filter),
            after,
            through,
        });

        // open the answered events with the kind's keys and data
        return schema
            .array(Event)
            .parse(answered)
            .map((event) => this.#open(event));
    }

    /** Fold some scopes' events into a series per group of key values. */
    async series(filter: EventFilter, request: SeriesRequest<Fields>): Promise<Series[]> {
        // fold through the event log, else through the session
        const source = this.#source;
        if ("store" in source) {
            return source.store.series(this.kind, filter, request);
        }
        const { measure, fold, group, step } = request;
        const answered = await source.session.events(this.kind.table, {
            verb: "series",
            filter: EventView.#filter(filter),
            series: {
                fold,
                ...(measure === undefined ? {} : { measure }),
                ...(group === undefined ? {} : { group: [...group] }),
                ...(step === undefined ? {} : { step }),
            },
        });

        return schema.array(SeriesRecord).parse(answered);
    }

    /** Write a filter in a session request's form. */
    static #filter(filter: EventFilter): Extract<EventRequest, { verb: "query" }>["filter"] {
        return {
            scopes: [...filter.scopes],
            ...(filter.where === undefined ? {} : { where: filter.where }),
        };
    }

    /** Open an answered event with the kind's keys and data. */
    #open(event: Event): Event<Fields, Data> {
        return {
            ...event,
            keys: this.kind.parseKeys(event.keys),
            data: this.kind.parseData(event.data),
        };
    }
}

/** Where a page of events starts and ends, and its order in time. */
export interface EventPageRequest {
    /** The previous page's last event. */
    readonly after?: EventCursor;
    /** The most events read. */
    readonly limit?: number;
    /** The order in time. */
    readonly order?: EventOrder;
}

/** The events appended after a sequence, as a session answers them. */
const EVENT_CHANGES = schema.object({
    /** The events in commit order. */
    events: schema.array(Event),
    /** The log sequence the read arrived at. */
    sequence: schema.number().int().min(0),
});

/** A page of events as a session answers it. */
const EVENT_PAGE = schema.object({
    /** The events. */
    events: schema.array(Event),
    /** Where the next page starts, absent at the end. */
    cursor: schema.object({ time: schema.number(), id: schema.string().min(1) }).exactOptional(),
});
