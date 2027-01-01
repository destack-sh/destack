# @destack/sync

Synchronize database rows to subscribers and local replicas on each commit.

## Overview

`@destack/sync` is Destack's sync engine, like ElectricSQL with local replicas and predicted writes.
You subscribe to queries over logged tables, and each commit updates them.

1. **Queries**: describe the rows a subscriber sees as a `Query` over a logged table.
2. **Feeds**: serve queries from a database's log with a `Feed`, and share rows with other databases with `definePublication`.
3. **Replicas**: copy a scope's rows into a local database with a `Replica`, and read their state with a `ReplicaSet`.
4. **References**: refer to an object anywhere with `ObjectReference`, and to a request with `RequestId`.

For example, this is how you watch the open tasks of a space as commits land.

```ts
import { defineTable, text } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { EVERYONE, Feed } from "@destack/sync/dataflow";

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
    for await (const { value: items } of feed.watch("open", query, EVERYONE, signal)) {
        console.log(items.map((item) => item.row));
    }
}
```

## Reference

### Queries

A subscriber reads rows through a `Query`: a relational read of one table that `defineTable` logs with `{ log: {} }`.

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

A `Query` also takes the `where`, `orderBy`, `limit`, `columns` and `extras` of `FindOptions` from `@destack/db`.

```ts excerpt src/query/query.ts
export interface QuerySelection extends FindOptions {
    /** The related rows each selected row includes, by relation: every row, or a selection. */
    readonly with?: { readonly [Name in string]?: true | QuerySelection };
    /** The aggregates stored instead of rows. */
    readonly aggregate?: Aggregate;
}

export interface Query extends QuerySelection {
    /** The logged table. */
    readonly table: Table;
    /** The scopes whose rows the query selects, or every scope. */
    readonly scopes: readonly string[] | "every";
    /** The relations that `with`, `exists`, lookups and rollups follow. */
    readonly relations?: Relations;
    /** The permission the subscriber also has on each row, which the audience reads. */
    readonly permission?: string;
}
```

Each result is an `Item`: the row, the items of each include, and the measures of each aggregate include.

```ts excerpt src/query/query.ts
export type Item = {
    /** The row's readable columns and computed values. */
    readonly row: Row;
    /** Each include's items, a key include's item as a one-element or empty list. */
    readonly with: Readonly<Record<string, readonly Item[]>>;
    /** Each aggregate include's groups, a whole include's measures as one ungrouped group. */
    readonly measures: Readonly<Record<string, readonly AggregateGroup[]>>;
};
```

### Feeds

#### Feed

A database serves its logged tables through one `Feed`, which reads the log **once per commit** for every subscriber.

```ts
import type { Query } from "@destack/sync";
import { EVERYONE, type Feed } from "@destack/sync/dataflow";

/** Count the items of a query each time they change, until stopped. */
export async function count(feed: Feed, query: Query, signal: AbortSignal) {
    for await (const { value: items } of feed.watch("count", query, EVERYONE, signal)) {
        console.log(items.length);
    }
}
```

A watch yields each value with the log position it reflects, and yields the same value again at a later position after a beat.

```ts excerpt src/feed/feed.ts
export class Feed implements RunCache {
    /** Serve a database's logged tables within the limits. */
    constructor(
        database: DatabaseConnection,
        tables: readonly Table[],
        options: {
            readonly subscribers?: number;
            readonly capacity?: number;
            readonly pageSize?: number;
            readonly changes?: number;
            readonly upstream?: Upstream;
            readonly heartbeat?: number;
        } = {},
    );
    /** Follow one query's items for an audience at each position until the signal aborts. */
    watch(
        name: string,
        query: Query,
        audience: Audience,
        signal: AbortSignal,
    ): AsyncGenerator<{ readonly value: readonly Item[]; readonly position: LogPosition }>;
    /** Follow an aggregate query's groups for an audience at each position until aborted. */
    watchResults(
        name: string,
        query: Query,
        audience: Audience,
        signal: AbortSignal,
    ): AsyncGenerator<{
        readonly value: readonly AggregateGroup[];
        readonly position: LogPosition;
    }>;
    /** Follow queries from a position for an audience. */
    async *subscribe(
        queries: Readonly<Record<string, Query>>,
        after: LogPosition | undefined,
        signal: AbortSignal,
        options: FeedOptions = {},
    ): AsyncGenerator<Page>;
    /** Make every caught-up stream publish its position now, as each heartbeat does. */
    beat(): void;
    /** Feed more logged tables, replacing those of the same names. */
    declare(tables: readonly Table[]): void;
    /** Read the watched changes after a sequence, absent once compacted. */
    async changes(
        watches: readonly Watch[],
        sequence: number,
    ): Promise<{ readonly changes: readonly Change[]; readonly sequence: number } | undefined>;
}
```

#### definePublication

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

A client copies a scope's rows into a local database with a `Replica`, and shows its own pending writes over them.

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

`Replica.follow` resumes where it stopped after a restart, and `Replica.wait` waits until the copy reaches a position of its home.
Its option `isHome` reports the rows that live in the database, which a copy never writes or deletes.

```ts excerpt src/replica/replica.ts
export class Replica {
    /** Record the replica before its first snapshot, with the subscription it follows, if any. */
    async register(database: DatabaseConnection, options: RegisterOptions = {}): Promise<void>;
    /** Apply a source's pages until aborted, resuming each stream ending where the replica is. */
    async follow(
        database: DatabaseConnection,
        source: (
            from: Resumption,
            signal: AbortSignal,
            subscription: Subscription | undefined,
        ) => AsyncIterable<Page>,
        signal: AbortSignal,
        options: ApplyOptions<Subscription> & {
            /** Report the replica caught up, once per follow at its first full page. */
            readonly synced: () => void;
            /** Take each applied page, such as for the events it brings. */
            readonly received?: (page: Page) => Promise<void>;
            /** End a stream silent for twice this lag, in milliseconds, to resume it. */
            readonly lag?: number;
            /** Wait until a dormant source is ready to stream before arming silence. */
            readonly wait?: (
                from: Resumption,
                signal: AbortSignal,
                subscription: Subscription | undefined,
            ) => Promise<void>;
            /** The network whose return ends a wait to resume. */
            readonly network: Pick<Network, "online">;
        },
    ): Promise<void>;
    /** Read a query's rows from the replica, predictions included. */
    async rows(
        database: DatabaseConnection,
        name: string,
        query: Omit<Query, "scopes">,
        prediction?: Prediction,
    ): Promise<readonly Item[]>;
    /** Read an aggregate query's groups from the replica, predictions included. */
    async results(
        database: DatabaseConnection,
        name: string,
        query: Omit<Query, "scopes">,
        prediction?: Prediction,
    ): Promise<AggregateGroup[]>;
    /** Wait until the replica reflects its home up to a position. */
    async wait(
        database: DatabaseConnection,
        position: LogPosition,
        signal: AbortSignal,
    ): Promise<void>;
    /** Drop a replica, and delete the rows no other replica has or record them as orphans. */
    static async drop(
        database: DatabaseConnection,
        { name, scope, tables }: Pick<Replica, "name" | "scope" | "tables">,
        { isHome, orphanClock }: Pick<ApplyOptions, "isHome" | "orphanClock">,
    ): Promise<void>;
}
```

#### ReplicaSet

A `ReplicaSet` reads the state of every replica a database stores, such as whether a copy is a complete snapshot.

```ts
import { ReplicaSet } from "@destack/sync";

/** Report whether a space's copy is a complete snapshot. */
export async function isReady(database: DatabaseConnection, space: string) {
    return await new ReplicaSet(database).isSynced("space", space);
}
```

A device records the rows of a closed query as orphans, so a page opens again offline.
A `ReplicaSet` hides orphans from complete lists, and deletes the oldest when the storage is full.

```ts excerpt src/replica/set.ts
export class ReplicaSet {
    /** Hide the orphans from an audience. */
    hideOrphans(audience: Audience): Audience;
    /** Delete the orphans among some keys of a table, and leave every row a replica includes. */
    async deleteOrphans(table: Table, keys: readonly string[]): Promise<void>;
    /** Delete the earliest orphans, and report whether there was one. */
    async evictOrphans(): Promise<boolean>;
}
```

### References

#### ObjectReference

Rows refer to an object of any package and scope with an `ObjectReference`, and `ObjectReference.key` turns the reference into one string.

```ts
import { ObjectReference } from "@destack/sync";

// key a reference, and read it back
declare const reference: ObjectReference;
export const same = ObjectReference.read(ObjectReference.key(reference));
```

`ObjectReference.composite` stores a reference over four columns of a table.

```ts excerpt src/scope/reference.ts
const objectReference = schema.object({
    /** The package that declares the object type. */
    packageId: schema.identifier("package"),
    /** The declaration-local object type name. */
    type: schema.string().regex(TYPE_NAME),
    /** The scope containing the object, the container for a scope object. */
    scope: schema.string().min(1),
    /** The stable application record identity. */
    id: schema.string().min(1),
});

declare const ObjectReference: {
    /** Key an object without collisions. */
    key(reference: ObjectReference): string;
    /** Read the object a key refers to, refusing a malformed key. */
    read(key: string): ObjectReference;
    /** Store a reference under a name over its package, type, scope and identifier columns. */
    composite<Name extends string>(name: Name): Composite<ObjectReference, ReferenceColumn<Name>>;
};
```

#### Subject

Access rules grant to a `Subject`: an object, or the members of a relation of the object, such as the members of a team.

```ts excerpt src/call/subject.ts
const shape = schema.object({
    /** The package declaring the subject type. */
    packageId: PackageId,
    /** The declaration-local subject type name. */
    type: AccessName,
    /** The scope containing the subject, or `*` for every scope. */
    scope: schema.string().min(1),
    /** The subject identifier, or `*` for every object of the type in the scope. */
    id: schema.string().min(1),
    /** The relation whose members are the subjects, for a subject set. */
    relation: AccessName.exactOptional(),
});

declare const Subject: {
    /** Encode a subject as a collision-free key. */
    key(subject: Subject): string;
    /** Read a subject back from its key. */
    read(key: string): Subject;
    /** Report whether a subject stands for every object of its type, or for every scope. */
    isWildcard(subject: Subject): boolean;
    /** Read the object a subject is, or whose relation's members it is, refusing a wildcard. */
    object(subject: Subject): ObjectReference;
    /** Store a subject under a name over its reference's columns and its relation's. */
    composite<Name extends string>(
        name: Name,
    ): Composite<Subject, ReferenceColumn<Name> | `${Name}Relation`>;
};
```

#### RequestId

A `RequestId` is a UUIDv7 that the retries of one request reuse for a week.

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
import { EVERYONE, Feed } from "@destack/sync/dataflow";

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
    for await (const { value: items } of feed.watch("projects", query, EVERYONE, signal)) {
        console.log(items.map((item) => [item.row["name"], item.with["tasks"]?.length]));
    }
}
```

### Count tasks by state

`aggregate` stores one row per group, and `Feed.watchResults` follows the groups.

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
The scope stays out of the name, because the key of a replica is its name and its scope.

```ts
import { Subscription } from "@destack/sync";

Subscription.replicaName("queries"); // "queries"
Subscription.replicaName("chain", "space-01…"); // "chain/space-01…"
```

The replicas of a store use these names.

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
A `Query` also includes related rows and aggregates, and a subscriber receives only the rows it may read.

| ElectricSQL | `@destack/sync` | Difference                               |
| ----------- | --------------- | ---------------------------------------- |
| shape       | `Query`         | includes, order, limits and aggregates   |
| shape log   | `Feed`          | one pass per commit for every subscriber |
| offset      | `LogPosition`   |                                          |
| client      | `Replica`       | copies into a local database             |
| none        | `Prediction`    | shows a client's writes at once          |
