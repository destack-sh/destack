# @destack/sync

Synchronize database rows to subscribers and local replicas on each commit.

## Overview

`@destack/sync` is a sync engine after ElectricSQL: queries over logged tables, a feed that updates them per commit, and local replicas with predicted writes.

1. **Queries**: describe the rows a subscriber sees as a `Query` over a logged table.
2. **Feeds**: serve queries from a database's log with a `Feed`, and share rows with other databases with `definePublication`.
3. **Replicas**: keep a local copy of a scope's rows with a `Replica`, and read its state with a `ReplicaSet`.
4. **References**: name an object anywhere with `ObjectReference`, and a request with `RequestId`.

For example, this is how you watch the open tasks of a space as commits land.

```ts
import { defineTable, text } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Feed } from "@destack/sync/dataflow";

// define a logged table of tasks
const task = defineTable(
    "task",
    { id: text("id").primaryKey(), scope: text("scope").notNull(), state: text("state").notNull() },
    { log: {} },
);

/** Print the open tasks of a space each time they change, until stopped. */
export async function printOpenTasks(
    database: DatabaseConnection,
    space: string,
    signal: AbortSignal,
) {
    // watch the query
    const feed = new Feed(database, [task]);
    const query = { table: task, scopes: [space], where: { state: "open" } };
    for await (const { value: items } of feed.watch("open", query, signal)) {
        console.log(items.map((item) => item.row));
    }
}
```

## Reference

### Queries

A `Query` is a relational read of one logged table.

```ts
import { defineTable, integer, text } from "@destack/db";
import type { Query } from "@destack/sync";

// a logged table of tasks
const task = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        state: text("state").notNull(),
        createdAt: integer("created_at").notNull(),
    },
    { log: {} },
);

// the ten newest open tasks of a space
export const recent: Query = {
    table: task,
    scopes: ["space-0199…"],
    where: { state: "open" },
    orderBy: { createdAt: "desc" },
    limit: 10,
};
```

Each result is an `Item`: the row, its included rows, and its measures.

| Field               | What it is                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `table`             | the logged table                                                                                 |
| `scopes`            | the scopes whose rows it reads, or `"every"`                                                     |
| `where`             | a `Condition` on the rows, their extras and relations                                            |
| `orderBy`, `limit`  | the order, completed by the key, and the most rows                                               |
| `columns`, `extras` | the fields each row has, and values computed from them                                           |
| `with`              | the related rows each row includes, by relation                                                  |
| `aggregate`         | `{ groupBy, values }` stored instead of rows, each value a `count`, `sum`, `avg`, `min` or `max` |
| `relations`         | the relations `with` and `where` follow                                                          |
| `permission`        | a permission the subscriber also needs on each row                                               |

### Feeds

#### Feed

A `Feed` serves a database's logged tables, reading the log once per commit for every subscriber.

```ts
import type { Query } from "@destack/sync";
import type { Feed } from "@destack/sync/dataflow";

/** Count the items of a query each time they change, until stopped. */
export async function count(feed: Feed, query: Query, signal: AbortSignal) {
    for await (const { value: items } of feed.watch("count", query, signal)) {
        console.log(items.length);
    }
}
```

`Feed.subscribe` serves the pages a replica follows.
A watch yields its value with the log position it reflects, and the same value again at a later position after a beat.

| Verb                                     | What it does                                                        |
| ---------------------------------------- | ------------------------------------------------------------------- |
| `Feed.watch(name, query, signal)`        | follows one query's items at each decided position until stopped    |
| `Feed.watchResults(name, query, signal)` | follows one aggregate query's groups                                |
| `Feed.subscribe(queries, after, signal)` | follows queries from a position for an audience in pages of changes |
| `Feed.beat()`                            | makes every watch and caught-up stream publish its position now     |
| `Feed.declare(tables)`                   | serves more logged tables                                           |
| `Feed.changes(watches, sequence)`        | reads the changes after a sequence, absent once compacted           |

#### Publications

`definePublication` declares rows other databases subscribe to, for a `"contained"`, `"reader"` or `"caller"` audience.

```ts
import { defineTable, text } from "@destack/db";
import { schema } from "@destack/schema";
import { definePublication } from "@destack/sync";
import { Replica } from "@destack/sync/dataflow";

// a logged table of tasks
const task = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        project: text("project").notNull(),
    },
    { log: {} },
);

// let readers of a project follow its tasks
export const projectTasks = definePublication({
    name: "project-tasks",
    parameters: schema.object({ project: schema.string() }),
    audience: "reader",
    replica: ({ name, scope }) => new Replica({ name, scope, tables: [task] }),
});
```

### Replicas

#### Replica

A `Replica` copies one scope's rows into a local database, with the client's pending writes shown over them.

```ts
import type { Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import type { Replica } from "@destack/sync/dataflow";

/** Read the open tasks from a replica, the client's own changes included. */
export async function openTasks(database: DatabaseConnection, replica: Replica, task: Table) {
    return await replica.rows(database, "open", {
        table: task,
        where: { state: "open" },
    });
}
```

`Replica.follow` resumes where it stopped after a restart.

| Verb                                                | What it does                                                      |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| `Replica.register(database, options)`               | records the replica before its first snapshot                     |
| `Replica.follow(database, source, signal, options)` | applies a source's pages until stopped, resuming where it stopped |
| `Replica.rows(database, name, query)`               | reads a query's rows from the replica, predictions included       |
| `Replica.results(database, name, query)`            | reads an aggregate query's groups from the replica                |
| `Replica.wait(database, position, signal)`          | waits until the replica reflects its home up to a position        |
| `Replica.drop(database, replica)`                   | deletes the replica's rows and forgets it                         |

#### ReplicaSet

A `ReplicaSet` reads every replica a database stores.

```ts
import type { DatabaseConnection } from "@destack/db/database";
import { ReplicaSet } from "@destack/sync";

/** Report whether a space's copy is a complete snapshot. */
export async function isReady(database: DatabaseConnection, space: string) {
    return await new ReplicaSet(database).isSynced("space", space);
}
```

### References

#### ObjectReference and Subject

An `ObjectReference` names an object anywhere, and a `Subject` adds a relation, such as a team's members.

```ts
import { ObjectReference } from "@destack/sync";

// key a reference, and read it back
declare const reference: ObjectReference;
export const same = ObjectReference.read(ObjectReference.key(reference));
```

Both store over their columns as one composite.

| Verb                              | What it does                                                   |
| --------------------------------- | -------------------------------------------------------------- |
| `ObjectReference.key(reference)`  | keys a reference without collisions                            |
| `ObjectReference.read(key)`       | reads the reference a key names                                |
| `ObjectReference.composite(name)` | stores a reference over `nameId`, `nameScope` and the rest     |
| `Subject.composite(name)`         | stores a subject over a reference's columns and `nameRelation` |
| `Subject.object(subject)`         | reads the object a subject is, without its relation            |

#### RequestId

A `RequestId` is a UUIDv7 that retries of one request reuse for a week.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { RequestId } from "@destack/sync";

// create a request's identifier, and derive a nightly one
const { system } = BunEnvironment;
export const id = RequestId.create(system);
export const nightly = await RequestId.derive(
    Date.UTC(2026, 11, 3),
    "nightly-digest",
    system.crypto,
);
```

## Examples

### Watch projects with their tasks

`with` includes related rows through relations, each list in its own order.

```ts
import { defineRelations, defineTable, integer, text } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import type { Query } from "@destack/sync";
import { Feed } from "@destack/sync/dataflow";

// define logged projects and their ranked tasks
const project = defineTable(
    "project",
    { id: text("id").primaryKey(), scope: text("scope").notNull(), name: text("name").notNull() },
    { log: {} },
);
const task = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        projectId: text("project_id"),
        title: text("title"),
        rank: integer("rank").notNull(),
    },
    { log: {} },
);
const relations = defineRelations({ project, task }, (relate) => ({
    project: { tasks: relate.many.task({ from: relate.project.id, to: relate.task.projectId }) },
}));

/** Print each project's tasks in rank order as they change, until stopped. */
export async function printProjects(
    database: DatabaseConnection,
    space: string,
    signal: AbortSignal,
) {
    // watch the projects by name, each with its tasks by rank
    const feed = new Feed(database, [project, task]);
    const query = {
        table: project,
        scopes: [space],
        relations,
        orderBy: { name: "asc" },
        with: { tasks: { orderBy: { rank: "asc" } } },
    } satisfies Query;
    for await (const { value: items } of feed.watch("projects", query, signal)) {
        console.log(items.map((item) => [item.row["name"], item.with["tasks"]?.length]));
    }
}
```

### Count tasks by state

An aggregate query groups rows and measures each group.

```ts
import { defineTable, text } from "@destack/db";
import type { Query } from "@destack/sync";

// define a logged table of tasks
const task = defineTable(
    "task",
    { id: text("id").primaryKey(), scope: text("scope").notNull(), state: text("state").notNull() },
    { log: {} },
);

// count the tasks of a space by state
export const tasksByState: Query = {
    table: task,
    scopes: ["space-1"],
    aggregate: { groupBy: ["state"], values: { tasks: { function: "count" } } },
};
```

## Conventions

### Replica names

A replica's name is its publication, then the follower it is for, if it has one.
The scope stays out of the name, as a replica is keyed by its name and scope.

```ts
import { Subscription } from "@destack/sync";

Subscription.replicaName("queries"); // "queries"
Subscription.replicaName("chain", "space-01…"); // "chain/space-01…"
```

Each replica of a store takes one of these names.

| Replica               | Name                 |
| --------------------- | -------------------- |
| a store's own queries | `queries`            |
| queries for a subject | `queries/<subject>`  |
| a target's chain      | `chain/<target>`     |
| its outside chains    | `chain/<target>/via` |
| access rows           | `access`             |

## Comparison

### ElectricSQL

Queries streamed from the log follow ElectricSQL's shapes.
Queries also have includes and aggregates, and each subscriber only gets rows it may read.

| ElectricSQL      | `@destack/sync` | Difference                                                        |
| ---------------- | --------------- | ----------------------------------------------------------------- |
| a shape          | `Query`         | Adds includes, order, limits and aggregates over relations.       |
| the shape log    | `Feed`          | Evaluates every subscriber's queries once per commit.             |
| a shape's offset | a log position  | A replica resumes from it after a restart or a lapsed credential. |
| none             | `Prediction`    | Shows a client's writes at once.                                  |
