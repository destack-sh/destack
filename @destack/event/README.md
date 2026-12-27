# @destack/event

Store the append-only events of scopes, hot in their database and sealed into their blobs, and query, fold and follow them.

## Overview

`@destack/event` is a scope's event log, like OpenTelemetry's log records with recent events in the database and older ones in Parquet segments.
You append events, and read them as pages or folded series.

1. **Kinds**: declare a kind of event over a table of `eventColumns()` with `EventKind`.
2. **Events**: append `Event`s to an `EventStore`, which stores recent ones in the database and older ones in Parquet segments.
3. **Reads**: query, follow and fold a kind's events with an `EventFilter` and a `SeriesRequest`.

For example, this is how you declare a kind of sensor readings, then append and read them through a store.

```ts
import { defineTable, text } from "@destack/db";
import type { BlobStore } from "@destack/db/database";
import { BunEnvironment } from "@destack/environment/bun";
import { EventKind, eventColumns } from "@destack/event";
import { EventStore } from "@destack/event/store";
import { schema } from "@destack/schema";

// declare readings by sensor, flushed hourly and kept a day
const table = defineTable(
    "event_reading",
    { ...eventColumns(), sensor: text("sensor").notNull() },
    { log: { appendOnly: true } },
);
export const reading = new EventKind({
    package: import.meta.destack.package,
    name: "reading",
    table,
    keys: schema.object({ sensor: schema.string() }),
    data: schema.object({ value: schema.number() }),
    delivery: "exactly-once",
    policy: { flush: { maxAge: 3_600_000, maxRows: 1000 }, retention: 86_400_000 },
});

/** Append a reading of a scope, and read back the newest fifty. */
export async function record(blobs: BlobStore, scope: string) {
    // open the store over the blobs and their database
    const environment = BunEnvironment.system;
    const store = new EventStore({ blobs, kinds: [reading], environment });

    // append the reading, then read the newest first
    const event = { scope, id: "reading-1", time: environment.clock.now() * 1000 };
    await store.append(reading, [{ ...event, keys: { sensor: "a" }, data: { value: 21.5 } }]);

    return await store.query(reading, { scopes: [scope] }, { limit: 50, order: "descending" });
}
```

## Reference

### Kinds

`new EventKind(description)` registers a kind over a table of `eventColumns()` and query keys.
Packages declare kinds as object types with `storage: { kind: "events" }`, whose options match its fields.

| Field                   | Object storage option | What it declares                                                                                 |
| ----------------------- | --------------------- | ------------------------------------------------------------------------------------------------ |
| `package`, `name`       | the object's          | the declaring package, and the kind's name, such as `call`                                       |
| `table`, `keys`, `data` | the object's fields   | the table of hot events, the query keys' schemas, and the data's schema                          |
| `table` storage         | `buffer`              | where events wait before they flush: `"table"` by default, or `"log"`, its change entries        |
| `policy.flush`          | `flush`               | when a scope's hot events flush into a segment: `maxAge` of the oldest, in segments of `maxRows` |
| `policy.retention`      | `retention`           | how long segments stay: milliseconds, or `{ setting }`, a package setting of days per scope      |
| `delivery`              | `delivery`            | `"exactly-once"`, appended in the caller's transaction, or `"at-most-once"` outside it           |
| `isLocked`              | `isLocked`            | that segments are locked and chained for the retention                                           |
| `subject`               | `subject`             | the keys that identify the person whose key encrypts personal values, such as an actor           |
| `distribution`          | `distribution`        | the data entry with a `Histogram` of values, which quantile folds merge                          |

### Events

#### Event

An `Event` is one thing that happened in a scope, with `time` in Unix microseconds.

```ts
// a reading of sensor a
export const event = {
    scope: "space-0199…",
    id: "reading-1",
    time: 1_764_720_000_000_000,
    keys: { sensor: "a" },
    data: { value: 21.5 },
};
```

Events may arrive up to five minutes late, and a changed one is refused.

```ts excerpt src/kind/kind.ts
/** One append-only event of a scope: its identity, time, query keys and data. */
export interface Event<
    Fields extends EventKeyFields = EventKeyFields,
    Data extends JsonValue = JsonValue,
> {
    /** The scope the event happened in, its home. */
    readonly scope: string;
    /** The event's identity, which makes appending it again while it is hot change nothing. */
    readonly id: string;
    /** When the event happened, in Unix microseconds. */
    readonly time: number;
    /** The values of the kind's query keys. */
    readonly keys: EventKeyValues<Fields>;
    /** The data. */
    readonly data: Data;
}
```

#### EventStore

An `EventStore` stores recent events in the database, and older ones in segments stored as blobs.

```ts
import type { EventStore } from "@destack/event/store";

/** Erase a person's personal values from every event. */
export async function forgetPerson(store: EventStore, person: string) {
    await store.forget([person]);
}
```

`EventStore.controllers` flush, compact and expire the segments; the blob store's collection deletes their blobs.
`EventStore.cursors` flush the latest images of `"log"` kinds' events once the oldest reaches `maxAge`, and their checkpoint retains the log's entries until then.

```ts excerpt src/store/store.ts
export class EventStore {
    /** Append events of a kind once each, sealing personal values. */
    append<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        events: readonly Event<Fields, Data>[],
        transaction?: DatabaseConnection,
    ): Promise<void>;
    /** Replace the latest image of hot events in the log. */
    async update<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        changes: readonly {
            readonly before: Event<Fields, Data>;
            readonly after: Event<Fields, Data>;
        }[],
        transaction: DatabaseConnection,
    ): Promise<void>;
    /** Read a page of some scopes' events in time order, hot and flushed alike. */
    query<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        page: {
            readonly after?: EventCursor;
            readonly limit?: number;
            readonly order?: EventOrder;
        } = {},
    ): Promise<EventPage<Fields, Data>>;
    /** Read one event of some scopes by its identity, hot or flushed. */
    async get<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        key: Pick<EventFilter, "scopes"> & Pick<Event, "id">,
    ): Promise<Event<Fields, Data> | undefined>;
    /** Read every event of a scope a filter selects in time order, page by page. */
    async *export<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
    ): AsyncGenerator<Event<Fields, Data>>;
    /** Fold a scope's events into a series per group of key values. */
    series<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        request: SeriesRequest<Fields>,
    ): Promise<Series[]>;
    /** Read a page of some scopes' events in commit order after a log sequence. */
    changes<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        after: number,
        limit?: number,
    ): Promise<{ readonly events: readonly Event<Fields, Data>[]; readonly sequence: number }>;
    /** Read the events some scopes appended after a log sequence through another, as one page. */
    range<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
        filter: EventFilter,
        after: number,
        through: number,
    ): Promise<readonly Event<Fields, Data>[]>;
    /** Forget a person by their subject keys' values, erasing their sealed personal values. */
    forget(subject: readonly string[]): Promise<void>;
}
```

### Reads

#### EventFilter

An `EventFilter` is the scopes a read covers, and a `@destack/db` condition over `id`, `time` and query keys.
`FilterText.condition` reads one from a person's filter text.

```ts
import type { EventFilter } from "@destack/event";

// the readings of sensor a in one space
export const filter: EventFilter = {
    scopes: ["space-0199…"],
    where: { sensor: "a" },
};
```

#### Series

`EventStore.series` folds a `SeriesRequest` into one series per group, each step `{ start, value, events }`.
The quantile folds `p50`, `p90` and `p99` merge the histograms of a kind's `distribution`.

```ts excerpt src/query/series.ts
/** How a series folds a kind's events: measured key, fold, grouping keys and step. */
export interface SeriesRequest<Fields extends EventKeyFields> {
    /** The key folded, numeric for arithmetic folds, needed by all but count and quantiles. */
    readonly measure?: SeriesField<Fields>;
    /** The fold. */
    readonly fold: Fold;
    /** The keys whose values each get a separate series. */
    readonly group?: readonly SeriesField<Fields>[];
    /** The width of each step, in milliseconds, one step over the whole range when absent. */
    readonly step?: number;
}
```

## Examples

### Count calls per hour

`series` counts a day's calls per hour and method.

```ts
import type { EventKind } from "@destack/event";
import type { EventStore } from "@destack/event/store";

/** Count a scope's calls of the last day, per hour and method. */
export async function callsPerHour(store: EventStore, kind: EventKind, scope: string, now: number) {
    // select the last day's calls, in microseconds
    const since = (now - 86_400_000) * 1000;
    const filter = { scopes: [scope] as const, where: { time: { gte: since } } };

    return await store.series(kind, filter, { fold: "count", group: ["method"], step: 3_600_000 });
}
```

### Follow events in commit order

`changes` reads the events after a log sequence.

```ts
import type { Event, EventKind } from "@destack/event";
import type { EventStore } from "@destack/event/store";

/** Read the next events a scope appended, returning where to continue. */
export async function readNext(
    store: EventStore,
    kind: EventKind,
    scope: string,
    after: number,
): Promise<{ readonly events: readonly Event[]; readonly sequence: number }> {
    return await store.changes(kind, { scopes: [scope] }, after, 100);
}
```

### Test with an event store

`TestEventStore` runs a store in a simulation.

```ts
import { TestEventStore, testKind } from "@destack/event/test";
import { schema } from "@destack/schema";

// declare a kind of sensor readings, kept a day
const reading = testKind({
    package: import.meta.destack.package,
    name: "reading",
    keys: schema.object({ sensor: schema.string() }),
    data: schema.object({ value: schema.number() }),
    delivery: "exactly-once",
    policy: { flush: { maxAge: 3_600_000, maxRows: 1000 }, retention: 86_400_000 },
});

// append a reading, and run the controllers until they idle
await using fixture = await TestEventStore.open([reading]);
const event = { scope: "space-1", id: "reading-1", time: Date.UTC(2026, 9, 1) * 1000 };
await fixture.store.append(reading, [{ ...event, keys: { sensor: "a" }, data: { value: 1 } }]);
await fixture.simulation.idle();
```

## Comparison

### OpenTelemetry logs

Events follow OpenTelemetry's log records, and distributions its exponential histograms.
Events live in the database of their scope, then in Parquet segments among its blobs, instead of an exporter's backend.

| OpenTelemetry            | `@destack/event`                   | Difference                                 |
| ------------------------ | ---------------------------------- | ------------------------------------------ |
| `LogRecord`              | `Event`                            | keyed by declared query keys               |
| attributes               | a map key, read as `<key>.<entry>` |                                            |
| `ExponentialHistogram`   | `Histogram`                        | merged by the quantile folds               |
| an exporter to a backend | `EventStore`                       | the scope's database, then its blobs       |
| none                     | `delivery`, `forget`               | exactly once, and erasable personal values |
