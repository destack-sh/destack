# @destack/event

Store the append-only events of scopes, hot in their database and sealed into their blobs, and query, fold and follow them.

## Overview

`@destack/event` is an event log after OpenTelemetry's log records: recent events in the database, older ones in Parquet segments, and folded series.

1. **Kinds**: declare a kind of event over a table of `eventColumns()` with `EventKind`.
2. **Events**: append `Event`s to an `EventStore`, which keeps recent ones in the database and older ones in Parquet segments.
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

| Field                   | Object storage option | What it declares                                                                            |
| ----------------------- | --------------------- | ------------------------------------------------------------------------------------------- |
| `package`, `name`       | the object's          | the declaring package, and the kind's name, such as `call`                                  |
| `table`, `keys`, `data` | the object's fields   | the table of hot events, the query keys' schemas, and the data's schema                     |
| `table` storage         | `buffer`              | where events wait before they flush: `"table"` by default, or `"log"`, its change entries   |
| `policy.flush`          | `flush`               | when a scope's hot events flush into a segment: `maxAge` of the oldest, or `maxRows`        |
| `policy.retention`      | `retention`           | how long segments stay: milliseconds, or `{ setting }`, a package setting of days per scope |
| `delivery`              | `delivery`            | `"exactly-once"`, appended in the caller's transaction, or `"at-most-once"` outside it      |
| `isLocked`              | `isLocked`            | that segments are locked and chained for the retention                                      |
| `subject`               | `subject`             | the keys naming the person whose key encrypts personal values, such as an actor             |
| `distribution`          | `distribution`        | the data entry with a `Histogram` of values, which quantile folds merge                     |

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

| Field   | What it is                             |
| ------- | -------------------------------------- |
| `scope` | the space it happened in               |
| `id`    | its identity within the scope and kind |
| `time`  | when it happened, in Unix microseconds |
| `keys`  | the query keys of its kind             |
| `data`  | the rest, by its kind's data schema    |

#### EventStore

An `EventStore` keeps recent events in the database, and older ones in segments stored as blobs.

```ts
import type { EventStore } from "@destack/event/store";

/** Erase a person's personal values from every event. */
export async function forgetPerson(store: EventStore, person: string) {
    await store.forget([person]);
}
```

`EventStore.controllers` flush, compact and expire the segments; the blob store's collection deletes their blobs.
`EventStore.cursors` flush the latest images of `"log"` kinds' events once the oldest reaches `maxAge`, their checkpoint retaining the log's entries until then.

| Verb                                                      | What it does                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `EventStore.append(kind, events, transaction)`            | appends events, in a transaction for an exactly-once kind                             |
| `EventStore.update(kind, changes, transaction)`           | replaces events of a `"log"` kind by later images, which reads take over earlier ones |
| `EventStore.query(kind, filter, { after, limit, order })` | reads a page in time order, `"ascending"` or `"descending"`, hot and flushed alike    |
| `EventStore.get(kind, { scopes, id })`                    | reads one event by its identity                                                       |
| `EventStore.export(kind, filter)`                         | yields every selected event in time order, page by page                               |
| `EventStore.series(kind, filter, request)`                | folds the selected events into series                                                 |
| `EventStore.changes(kind, filter, after, limit)`          | reads a page of events in commit order after a log sequence                           |
| `EventStore.range(kind, filter, after, through)`          | reads the events appended between two log sequences                                   |
| `EventStore.forget(subject)`                              | erases a person's key, so their personal values read no more                          |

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

| Field     | What it is                                                                                |
| --------- | ----------------------------------------------------------------------------------------- |
| `measure` | the key folded, numeric for arithmetic folds, needed by all but `count` and the quantiles |
| `fold`    | `sum`, `count`, `min`, `max`, `average`, `last`, `unique`, `p50`, `p90` or `p99`          |
| `group`   | the keys or map entries whose values each get a series of their own, or `scope`           |
| `step`    | the width of each step in milliseconds, one step over the whole range when absent         |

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

/** Read the next events a scope appended, answering where to continue. */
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

| OpenTelemetry            | `@destack/event`                   | Difference                                                              |
| ------------------------ | ---------------------------------- | ----------------------------------------------------------------------- |
| `LogRecord`              | `Event`                            | Keyed by its declared query keys, in one scope.                         |
| attributes               | a map key, read as `<key>.<entry>` | The same.                                                               |
| `ExponentialHistogram`   | `Histogram`                        | The same, merged by the `p50`, `p90` and `p99` folds.                   |
| an exporter to a backend | `EventStore`                       | Stored in the scope's database, then in Parquet segments in its blobs.  |
| none                     | `delivery`, `forget`               | Exactly once in the caller's transaction, and erasable personal values. |
