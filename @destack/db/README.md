# @destack/db

Declare tables, query them on SQLite and PostgreSQL, and log every commit.

## Overview

`@destack/db` is Destack's database layer, like Drizzle with a commit log, controllers and migrations planned from your tables.
You declare tables once, and query them the same way on SQLite and PostgreSQL.

1. **Schema**: declare tables with `defineTable` and a package's database with `defineDatabase`, then connect and migrate it.
2. **Queries**: read and write rows with Drizzle's builders, `Condition`s and `Filter`s, in a `Transaction`.
3. **Reactions**: react to each commit of a logged table with the `Log`, a `Controller` or a `Projection`, run by a `ControlLoop`.
4. **Files and limits**: store files in a `BlobStore`, and limit rates and lease slots with `Bucket` and `Lease`.

For example, this is how you declare a logged table, migrate a SQLite file, write a note, query it by a filter, follow the log, and limit the writes.

```ts
import { Bucket, defineDatabase, defineTable, Filter, identifier, text } from "@destack/db";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { BunEnvironment } from "@destack/environment/bun";
import { Identifier } from "@destack/schema";

// declare a logged table and its database
export const note = defineTable(
    "note",
    {
        id: identifier("id", "note").primaryKey(),
        scope: identifier("scope", "space").notNull(),
        title: text("title").notNull(),
    },
    { log: { retention: "history" } },
);
export const notes = defineDatabase({ name: "notes", tables: [note] });

// connect to a SQLite file and migrate it to the table in its space's scope
const environment = BunEnvironment.system;
const scope = Identifier.create("space", environment);
const database = await connectBunSqlite("notes.db", notes, { environment });
await database.migrate([note], { scope });

// limit the space's writes, then insert a note
const now = environment.clock.now();
const rate = { count: 10, every: 60_000 };
const taken = await Bucket.take(database, { name: "write", key: scope, rate, burst: 10, now });
if (taken.kind === "taken") {
    const id = Identifier.create("note", environment);
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id, scope, title: "Plans" }).execute(),
    );
}

// query notes by a filter, and read the log's position
const where = Filter.parse("title = plan*");
export const found = await database.snapshot().read(note).findMany({ where });
export const position = await database.log.position();
```

## Reference

### Schema

#### Table

`defineTable(name, columns, options)` declares a table with the column functions below.

| Columns                                                   | Value                                                     |
| --------------------------------------------------------- | --------------------------------------------------------- |
| `text`, `integer`, `real`, `boolean`, `bigint`, `numeric` | a scalar                                                  |
| `identifier(name, prefix)`                                | a prefixed identifier, such as `note-…`                   |
| `json(name)`                                              | a JSON value, validated by a schema                       |
| `binary(name)`                                            | bytes                                                     |
| `blob(name)`, `blobs(name)`, `blobMap(name)`              | a reference to one, many or named content-addressed files |

Each column takes `.primaryKey()`, `.notNull()`, `.default(value)`, `.references(() => column, actions)`, `.sensitive()` and `.validate(schema)`.
A table with `log` records every commit to it, which the `Log`, controllers and sync read.

```ts excerpt src/table/table.ts
export interface TableOptions {
    /** The constraints and indexes. */
    readonly constraints?: (columns: Columns) => Constraints;
    /** Log committed changes under the scope column, or the database's scope without one. */
    readonly log?: LogOptions;
    /** The time column past which a row is deleted, like a MongoDB TTL index. */
    readonly expiry?: keyof Columns & string;
    /** The properties of a single-parent tree per scope. */
    readonly tree?: TreeColumns<keyof Columns & string>;
    /** The row conversions by the edition each leads to, converting rows of earlier editions. */
    readonly convert?: Readonly<Record<number, RowConversion<Columns>>>;
    /** The rows of other tables referencing this table's rows. */
    readonly dependents?: readonly Dependent[];
    /** The table's tags. */
    readonly tags?: TableTags;
    /** The tags of the tables its rows depend on. */
    readonly parents?: readonly Parent[];
    /** The predefined rows every database has, identical everywhere and never written. */
    readonly predefined?: readonly PredefinedRow<Columns>[];
    /** The text properties a full-text index covers, in a logged table. */
    readonly fullText?: readonly (keyof Columns & string)[];
    /** The values stored over several columns, by the property records read them under. */
    readonly composites?: Composites;
}
```

#### Records and composites

A `Composite` stores one value over several columns, such as a reference over its package, type, scope and identifier.
A record has each composite under its own name, and `read`, `write`, conditions and `Table.complete` take records.

```ts
import { Composite, defineTable, identifier, text } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { schema } from "@destack/schema";

// store a pin's target as one value over two columns, and find the pins of a task
const pin = defineTable(
    "pin",
    {
        id: identifier("id", "pin").primaryKey(),
        targetType: text("target_type").notNull(),
        targetId: text("target_id").notNull(),
    },
    {
        composites: {
            target: new Composite({
                schema: schema.object({ type: schema.string(), id: schema.string() }),
                parts: { type: "targetType", id: "targetId" },
                key: "id",
            }),
        },
    },
);

/** Read the pins of a task. */
export const pinsOf = (database: DatabaseConnection, id: string) =>
    database
        .snapshot()
        .read(pin)
        .findMany({ where: { target: { type: "task", id } } });
```

A composite may store a part in another `Composite`, or in a `Variant`: a tagged union of several kinds.
The `select`, `insert` and `update` queries take rows, keyed by column.

| Verb                                                       | What it does                                                                      |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `new Composite({ schema, parts, shared, constants, key })` | stores a value's parts in columns, some shared with the row's own                 |
| `new Variant({ schema, tag, column, members })`            | stores the kind in `column`, and only the parts of that kind in the other columns |
| `table[TABLE].row(record)`                                 | writes a record as its row, refusing a composite's column                         |
| `table[TABLE].record(row)`                                 | reads a row as its record                                                         |
| `Table.complete(table, record)`                            | completes an inserted record with its defaults                                    |
| `Table.parse(table, json)`, `Table.json(table, record)`    | read and write a record's JSON form                                               |
| `table[TABLE].compare(column, entry)`                      | writes a condition on a column as one on its record                               |

#### Multikey index

An `index` keyed by `column.element(path, kind)` has one entry per element of a JSON array column, like a MongoDB multikey index.
`table[TABLE].entryTable(name)` reads its entries, and `.sparse()` leaves out elements without any keyed value.

```ts
import { index, json, TABLE } from "@destack/db";
import { Transaction } from "@destack/db/database";

// index each order line by customer and product
const order = defineTable(
    "order",
    {
        id: text("id").primaryKey(),
        customer: text("customer").notNull(),
        lines: json("lines", schema.array(schema.json())).notNull(),
    },
    {
        constraints: (columns) => [
            index("order_line").on(
                columns.customer,
                columns.lines.element("product.id", "text"),
                columns.lines.element("quantity", "integer"),
            ),
        ],
    },
);
const line = order[TABLE].entryTable("order_line"); // row, position, customer, productId, quantity

/** Read the lines of a customer's orders of a product. */
export const ordered = (database: DatabaseConnection, customer: string, productId: string) =>
    database.commit((transaction) =>
        transaction.read(line).findMany({ where: { customer, productId } }),
    );
```

#### Database

A package declares its tables in `defineDatabase`, and a program opens the database with `connectBunSqlite` or `connectPostgres`.

```ts excerpt src/sqlite/host/connection.ts
/** Open a SQLite database file or `:memory:`, in its span. */
export function connectBunSqlite<
    Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
>(
    connection: string | Database,
    tables: declaration.DatabaseSchema<Models> | readonly Table[],
    options: SqliteConnectOptions & SqliteImageOptions<BunClient>,
): Promise<SqliteDatabase<BunClient, Models>>;
```

On PostgreSQL, each database lives in a schema of its own.

```ts excerpt src/postgres/connection.ts
/** Connect to a PostgreSQL URL with a pool of its own, or to a pool its opener closes. */
export async function connectPostgres<
    Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
>(
    connection: string | PostgresPool,
    tables: declaration.DatabaseSchema<Models> | readonly Table[],
    options: PostgresConnectOptions,
): Promise<PostgresDatabase<Models>>;
```

A `DatabaseConnection` also builds Drizzle queries with `select`, `insert`, `update` and `delete`, and reads rows with their relations through `query.<table>`.
`migrate` plans the changes from the declared tables.

```ts excerpt src/database/connection.ts
export class DatabaseConnection {
    /** The log of the database. */
    get log(): Log;
    /** Show the live database with its transaction's writes. */
    snapshot(): Snapshot;
    /** Commit an attempt from the latest position, running it again while it loses a race. */
    commit<Value>(
        attempt: (transaction: Transaction) => Promise<Value>,
        signal?: AbortSignal,
    ): Promise<Value>;
    /** Commit a callback, or roll back on failure or on its rollback, then resolve undefined. */
    async transaction<Value>(
        operation: (transaction: DatabaseConnection<Models>) => Promise<Value>,
        options: TransactionOptions = {},
    ): Promise<Value>;
    /** Plan and apply a manager's tables at once. */
    async migrate(tables: readonly Table[], options: MigrateOptions): Promise<TablePlan>;
}
```

#### Formats

A database states its [format](../schema#format) in its log, and a migration checks it before it plans.

| Format                | Declared as       | What it covers        | What another number does                                                                      |
| --------------------- | ----------------- | --------------------- | --------------------------------------------------------------------------------------------- |
| `destack.db.database` | `DATABASE_FORMAT` | the tables of the log | the migration refuses with `database is not supported`, and asks to create the database again |

A cache key marks each thing a migration derives, and raising it makes the next migration build it again.

| Cache key of                     | What a raise does                                       |
| -------------------------------- | ------------------------------------------------------- |
| the change triggers of a dialect | the next migration installs each table's triggers again |
| the full-text indexes            | the next migration builds every full-text index again   |

### Queries

#### Condition

A `Condition` maps a row's fields to values or comparisons, and its relations to conditions on their rows.
`AND`, `OR` and `NOT` combine conditions, and `SEARCH` matches a full-text query.

| Comparison                           | Matches                                                                                        |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| a value, or `eq`                     | an equal value                                                                                 |
| `ne`                                 | a different value                                                                              |
| `lt`, `lte`, `gt`, `gte`             | a lower or higher value                                                                        |
| `in`, `notIn`                        | one, or none, of some values                                                                   |
| `like`, `ilike`                      | text by a pattern, `%` matching any run and `_` any one character, `ilike` ignoring ASCII case |
| `notLike`, `notIlike`                | text the pattern does not match                                                                |
| `startsWith`, `endsWith`             | text with a prefix or a suffix                                                                 |
| `characters`                         | text of only the given characters: letters, digits, their ranges, and `._+/=:@*-`              |
| `length`                             | text of a length, given as a number or the same comparisons                                    |
| `isNull`, `isNotNull`                | a missing or a present value                                                                   |
| `{ field: "name" }`                  | as the value of a comparison: another field of the row                                         |
| `now`, `now.minus(…)`, `now.plus(…)` | as the value of a comparison: the time the query runs, for controllers                         |
| `AND`, `OR`, `NOT` inside a field    | combine a field's comparisons                                                                  |

#### Filter

`Filter.parse` reads a filter string in AIP-160's language into a condition, with SQL's precedence.
Short forms after a colon write the common filters, and keywords and `aliases` read in any case.

| Filter                                  | Reads as                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------ |
| `status = open`                         | `{ status: "open" }`                                                     |
| `title = "Ship it"`                     | `{ title: "Ship it" }`, a quoted text                                    |
| `title = 'Ship it'`                     | the same text in single quotes                                           |
| `status != done`                        | `{ status: { ne: "done" } }`                                             |
| `priority < 2`, `<=`, `>`, `>=`         | `{ priority: { lt: 2 } }`, and `lte`, `gt`, `gte`                        |
| `title:plan`                            | `{ title: { ilike: "%plan%" } }`, containment ignoring case              |
| `status:open,done`                      | `{ status: { in: ["open", "done"] } }`, a field not in `texts`           |
| `status:(open OR done)`                 | the same                                                                 |
| `estimate:>3`, `estimate:2..5`          | `{ estimate: { gt: 3 } }`, `{ estimate: { gte: 2, lte: 5 } }`            |
| `no:assignee`, `has:assignee`           | `{ assignee: { isNull: true } }`, `{ assignee: { isNotNull: true } }`    |
| `due:this-week`                         | the condition that `comparisons` has for `due` by this name              |
| `ship the book`                         | `{ SEARCH: "ship the book" }`, free words where `isSearched` is set      |
| `title = plan*`                         | `{ title: { startsWith: "plan" } }`, an unescaped `*` matching any run   |
| `deletedAt = null`, `deletedAt != null` | `{ deletedAt: { isNull: true } }`, `{ deletedAt: { isNotNull: true } }`  |
| `isStarred = true`                      | `{ isStarred: true }`                                                    |
| `assignee = @me`                        | `{ assignee: "@me" }`, a word the caller resolves, with `isNamed`        |
| `project.name = "Launch"`               | `{ project: { name: "Launch" } }`, a relation                            |
| `a = 1 b = 2`, `a = 1 AND b = 2`        | `{ AND: [{ a: 1 }, { b: 2 }] }`                                          |
| `a = 1 OR b = 2`                        | `{ OR: [{ a: 1 }, { b: 2 }] }`                                           |
| `NOT a = 1`, `-a = 1`, `!a = 1`         | `{ a: { OR: [{ ne: 1 }, { isNull: true }] } }`, rows without a value too |
| `(a = 1 OR a = 2) AND b = 3`            | parentheses group restrictions                                           |

A filter a person writes should list its `fields`: the columns the view shows.

```ts excerpt src/query/filter.ts
/** How a filter reads its fields and values. */
export interface FilterOptions {
    /** The fields a filter may use, any when absent. */
    readonly fields?: ReadonlySet<string>;
    /** The path of the field each alias reads, in lower case, such as `due-date` for `due`. */
    readonly aliases?: ReadonlyMap<string, readonly string[]>;
    /** Whether the caller resolves names such as `@me`. */
    readonly isNamed?: boolean;
    /** Whether a dotted name walks relations, by default, or is one field like an attribute. */
    readonly isRelational?: boolean;
    /** The fields a dotted name reads one key of, like an AIP-160 map, such as JSON columns. */
    readonly maps?: ReadonlySet<string>;
    /** The relations a value compares by its related object's identifier, as `parent = page-1`. */
    readonly references?: ReadonlySet<string>;
    /** The text fields, whose `:` finds text inside, every field when absent. */
    readonly texts?: ReadonlySet<string>;
    /** Whether free words search the rows' text, refused when absent. */
    readonly isSearched?: boolean;
}
```

`Filter.format` writes a condition back as the filter that reads it, in the short forms where they fit.

`Filter.compile` turns a filter into a function that matches plain rows like SQL.

```ts
import { Filter } from "@destack/db";

// match rows in memory
const isOpen = Filter.compile("status = open");
export const open = [{ status: "open" }, { status: "done" }].filter((row) => isOpen(row));
```

#### Transaction

`DatabaseConnection.commit` runs an attempt in a `Transaction`: it reads one snapshot, and commits its writes at once.
When another commit changed a row the attempt read, `commit` runs the attempt again.

```ts excerpt src/log/commit.ts
export class Transaction {
    /** Start a read-only transaction that derives identifiers from a position. */
    static reading(database: DatabaseConnection, position = 0): Transaction;
    /** Read a table's whole rows with the transaction's writes, recording each read. */
    read<Definition extends Table>(
        table: Definition,
    ): RelationalQueryBuilder<Definition, SelectRecord<Definition>>;
    /** Count the rows meeting a condition with the transaction's writes. */
    async count<Definition extends Table>(
        table: Definition,
        where?: QueryOptions<NoInfer<RecordImage<Definition>>, CompositeName<Definition>>["where"],
    ): Promise<number>;
    /** Write records as their rows, refusing all of them when one duplicates a unique key. */
    async write(...given: readonly RowChange[]): Promise<void>;
}
```

### Reactions

#### Log

The `Log` records every commit to a logged table in order, so a reader resumes where it stopped.

```ts
import type { Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";

/** Print each page of a table's changes until stopped. */
export async function printChanges(database: DatabaseConnection, note: Table, signal: AbortSignal) {
    const after = (await database.log.position()).sequence;
    for await (const page of database.log.follow({ tables: [note], after }, signal)) {
        console.log(page);
    }
}
```

`Log.follow` waits for new commits after its last page, and `Log.at` shows the tables as they were at a position.

```ts excerpt src/log/log.ts
export class Log {
    /** Read the latest commit's position: the watch's while it knows it, else the log's head. */
    async position(): Promise<LogPosition>;
    /** Yield each page of changes past a sequence until aborted. */
    async *follow<Definition extends Table>(
        selection: ChangeSelection<Definition>,
        signal: AbortSignal,
        options: {
            /** Whether to yield each advance as a page without changes, as a keepalive. */
            readonly isAdvancing?: boolean;
        } = {},
    ): AsyncGenerator<ChangePage<Definition>>;
    /** Show the database's logged columns at a position, reading rows through a cache. */
    at(position: LogPosition, images?: Log["images"], rows?: Cache<readonly Row[]>): Snapshot;
}
```

#### Controller

A `Controller` updates rows until they no longer match, and reconciles again when a row it reads changes.

```ts
import { defineTable, eq, text } from "@destack/db";
import type { Controller } from "@destack/db/database";

// define orders and their payments
const order = defineTable(
    "order",
    { id: text("id").primaryKey(), status: text("status").notNull() },
    { log: {} },
);
const payment = defineTable(
    "payment",
    { id: text("id").primaryKey(), orderId: text("order_id").notNull() },
    { log: {} },
);

/** Ship each open order, again whenever one of its payments changes. */
export const ship = (database: DatabaseConnection): Controller<typeof order> => ({
    name: "ship",
    table: order,
    when: { status: "open" },
    reads: [{ table: payment, fields: ["orderId"], on: { id: "orderId" } }],
    concurrency: 4,
    reconcile: async ([row]) => {
        // mark the order shipped
        if (row !== undefined) {
            await database.update(order).set({ status: "shipped" }).where(eq(order.id, row.id));
        }
    },
});
```

A controller works on the rows that match `when`, grouped by `by`, and on each change to the rows in `reads`.

```ts excerpt src/control/control.ts
/** A table's reactive behavior: the rows with work, and what to do with them. */
export type Controller<Definition extends Table = Table> = {
    /** The controller's name in reports and locks. */
    readonly name: string;
    /** The rows with the work. */
    readonly table: Definition;
    /** The condition of the rows with work now, which may compare time fields to `now`. */
    readonly when: Condition<RowImage<Definition>>;
    /** The fields grouping rows worked on together, the primary key's by default. */
    readonly by?: readonly (keyof RowImage<Definition> & string)[];
    /** The other rows the work reads, whose changed fields select keys. */
    readonly reads?: readonly Watch[];
    /** The most keys it works on at once, one by default. */
    readonly concurrency?: number;
};
```

#### Projection

A `Projection` updates rows derived from other tables, one key at a time.

```ts
import { defineRelations } from "@destack/db";
import { type Projection } from "@destack/db/database";

// define spaces and their notes, and relate a note to its space
const space = defineTable(
    "space",
    { id: text("id").primaryKey(), account: text("account").notNull() },
    { log: {} },
);
const note = defineTable(
    "note",
    { id: text("id").primaryKey(), space: text("space").notNull() },
    { log: {} },
);
const relations = defineRelations({ space, note }, (relate) => ({
    note: { space: relate.one.space({ from: relate.note.space, to: relate.space.id }) },
}));

/** Count each account's notes across its spaces. */
export const countNotes = (write: (account: string) => Promise<void>): Projection => ({
    name: "note-usage",
    key: "account",
    all: [{ table: space, column: "account" }],
    reads: [
        { table: space, fields: ["account"] },
        { table: note, fields: [], path: [relations.get(note, "space")] },
    ],
    result: "rows",
    project: (account) => write(account),
});
```

#### ControlLoop

A `ControlLoop` runs sets of controllers, projections and cursors, and starts a set once its `activation` resolves.
After a restart it continues each set from its `position`.

```ts
import { ControlLoop } from "@destack/db/database";

/** Run a projection once the replicas caught up, until stopped. */
export async function project(
    database: DatabaseConnection,
    projection: Projection,
    synced: (signal: AbortSignal) => Promise<void>,
    signal: AbortSignal,
) {
    // run the projection after the replicas sync
    const set = { controllers: [], projections: [projection], cursors: [], activation: synced };
    const loop = new ControlLoop(database, [{ ...set, position: "control" }]);
    void loop.run(signal);

    // wait until nothing is due among the active sets
    await loop.idle();
}
```

### Files and limits

#### BlobStore

A `BlobStore` stores content-addressed files; a file stays while a `blob` column or a lease references it.

```ts excerpt src/blob/store.ts
export class BlobStore {
    /** Lease the stored blobs for a row to reference, and store the missing ones in one pack. */
    put(
        uploads: readonly BlobUpload[],
        lease: BlobLease = { until: this.#leaseEnd(), isLocked: false },
    ): Promise<void>;
    /** Stream bytes into a blob before a row refers to it, refusing an unexpected digest. */
    write(body: AsyncIterable<Uint8Array>, expected?: Digest): Promise<Digest>;
    /** Put a JSON value's canonical form as a blob before a row refers to it. */
    async writeJson(value: JsonValue): Promise<Digest>;
    /** Read a blob's bytes. */
    read(digest: Digest): AsyncIterable<Uint8Array>;
    /** Read a blob's whole bytes. */
    bytes(digest: Digest): Promise<Uint8Array<ArrayBuffer>>;
    /** Read a JSON blob's value, parsed once by the schema its writer wrote it with. */
    async readJson<Value>(digest: Digest, written: schema.Schema<Value>): Promise<Value>;
    /** List the digests the store lacks, in the given order. */
    async missing(digests: readonly Digest[]): Promise<Digest[]>;
    /** Lease some blobs, those this store lacks stored from another store. */
    fetch(digests: readonly Digest[], source: Pick<ContentStore, "batch">): Promise<void>;
    /** Lease stored blobs until a moment, rescuing retired ones, and return which are stored. */
    async lease(digests: readonly Digest[], until: number = this.#leaseEnd()): Promise<Set<Digest>>;
}
```

#### Bucket and Lease

`Bucket.take` takes tokens of a rate limit, and `Lease.acquire` takes one of a key's slots for a while.
Both store their state in the database, so every process that shares it shares the limit.

```ts excerpt src/limit/bucket.ts
declare const Bucket: {
    /** Take tokens of a key when its rate and burst allow. */
    async take(database: DatabaseConnection, request: BucketRequest): Promise<BucketOutcome>;
};
```

A lease lapses after its duration, so a crashed holder frees its slot.

```ts excerpt src/limit/lease.ts
declare const Lease: {
    /** Take a free or lapsed slot of a key, or reuse the holder's slot with time left. */
    async acquire(database: DatabaseConnection, request: LeaseRequest): Promise<LeaseOutcome>;
    /** Release a holder's slots, of one key or of every key it has. */
    async release(
        database: DatabaseConnection,
        release: { readonly holder: string; readonly name?: string; readonly key?: string },
    ): Promise<void>;
};
```

## Examples

### Connect

The same database connects to a SQLite file in Bun or to a schema of PostgreSQL.
Browsers connect through their own entry point.

```ts
import { defineDatabase, defineTable, text } from "@destack/db";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { connectPostgres } from "@destack/db/postgres";
import { BunEnvironment } from "@destack/environment/bun";

// define the database
const note = defineTable("note", { id: text("id").primaryKey() });
const notes = defineDatabase({ name: "notes", tables: [note] });
const environment = BunEnvironment.system;

// connect to a SQLite file, or to PostgreSQL
const local = await connectBunSqlite("notes.db", notes, { environment });
const cloud = await connectPostgres("postgres://localhost/notes", [note], {
    schema: "notes",
    environment,
});
```

### Relate tables

Relations load a row with the rows it refers to.

```ts
import { defineDatabase, defineRelations, defineTable, text } from "@destack/db";

// define projects and their tasks
const project = defineTable("project", { id: text("id").primaryKey() });
const task = defineTable("task", {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
});

// relate a project to its tasks and a task to its project
const relations = defineRelations({ project, task }, (relate) => ({
    project: { tasks: relate.many.task({ from: relate.project.id, to: relate.task.projectId }) },
    task: { project: relate.one.project({ from: relate.task.projectId, to: relate.project.id }) },
}));

// define the database with the tables and their relations
export const work = defineDatabase({ name: "work", tables: [project, task], relations });
```

### Replace a column by a converted one

`convert` reads each row as the previous edition stored it, so an edition can derive a column from one it drops.
The migration adds the new columns, converts the rows, then drops the old ones.

```ts
import { defineTable, Expression, text } from "@destack/db";

// derive the priority from the urgent flag the second edition drops
export const task = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        title: text("title").notNull(),
        priority: text("priority").notNull(),
    },
    {
        convert: {
            2: {
                priority: Expression.case(
                    Expression.column("urgent"),
                    [{ when: 1, then: Expression.literal("high") }],
                    Expression.literal("normal"),
                ),
            },
        },
    },
);
```

### Rename a note in a transaction

`DatabaseConnection.commit` reads a snapshot and writes each row against the value it read.
`commit` runs the attempt again when another commit changed that row first.

```ts
import { defineTable, text } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";

// define the table
const note = defineTable("note", { id: text("id").primaryKey(), title: text("title").notNull() });

/** Rename a note, running again when another commit renamed it first. */
export async function renameNote(database: DatabaseConnection, id: string, title: string) {
    await database.commit(async (transaction) => {
        // read the note as it is
        const before = await transaction.read(note).findFirst({ where: { id } });

        // write it with the new title, against the row it read
        await transaction.write({ table: note, before: before ?? null, after: { id, title } });
    });
}
```

### Filter rows

`Filter.parse` reads a filter string into a condition, and `Condition.render` turns the condition into SQL for a table.
The [reference](#reference) has the whole filter language and every condition.

```ts
import { Condition, defineTable, Filter, integer, text } from "@destack/db";
import { type DatabaseConnection } from "@destack/db/database";

// define the table
const note = defineTable("note", {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    stars: integer("stars").notNull(),
});

/** List the notes about plans with at least three stars. */
export async function getStarredPlans(database: DatabaseConnection) {
    // read the filter into a condition, then into SQL for the table
    const condition = Filter.parse("title = plans* AND stars >= 3");
    const where = Condition.render(condition, note);

    // query the rows
    return await database.select().from(note).where(where);
}
```

### Search text

A logged table lists the properties a full-text index covers, and a `SEARCH` condition matches rows with every word of a query.
`Expression.relevance` scores the best of some columns, the first one highest.

```ts
import { Condition, defineTable, Expression, sql, text } from "@destack/db";
import { type DatabaseConnection } from "@destack/db/database";

// define a logged table whose title and body are searched
const note = defineTable(
    "note",
    { id: text("id").primaryKey(), title: text("title").notNull(), body: text("body").notNull() },
    { log: {}, fullText: ["title", "body"] },
);

/** List the notes with every word of a query. */
export async function searchNotes(database: DatabaseConnection, query: string) {
    return await database
        .select()
        .from(note)
        .where(Condition.render({ SEARCH: query }, note))
        .orderBy(
            sql`${Expression.render(Expression.relevance(["title", "body"], query), note)} DESC`,
        );
}
```

### Search in memory

`Search` ranks what is in memory, marks where it matches, and cuts an `excerpt` of a long text.
`Search` ignores case, accents and width, and Chinese, Japanese and Thai match anywhere in a word.

```ts
import { Search } from "@destack/db";

/** List the titles a person searches for, the best first, with the first match's place. */
export function findTitles(titles: readonly string[], typed: string) {
    const search = Search.of(typed);

    return search
        .rank(titles, (title) => [title])
        .map((title) => ({ title, place: search.ranges(title)[0] }));
}
```

### Keep a tree

A table with a parent column per scope is a tree, and the database indexes each node's ancestors.

```ts
import { defineTable, text } from "@destack/db";

// define folders as a tree within their scope
export const folder = defineTable(
    "folder",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        parentId: text("parent_id"),
    },
    { tree: { id: "id", scope: "scope", parent: "parentId" } },
);
```

### Count related rows

A rollup measures a relation's rows at query time: a count, sum, average, minimum or maximum.

```ts
import { defineDatabase, defineRelations, defineTable, Expression, text } from "@destack/db";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { BunEnvironment } from "@destack/environment/bun";

// define projects and their tasks, each project relating its tasks
const project = defineTable("project", { id: text("id").primaryKey() });
const task = defineTable("task", {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
});
const relations = defineRelations({ project, task }, (relate) => ({
    project: { tasks: relate.many.task({ from: relate.project.id, to: relate.task.projectId }) },
}));
const work = defineDatabase({ name: "work", tables: [project, task], relations });

// read each project with its count of tasks
const environment = BunEnvironment.system;
const database = await connectBunSqlite("work.db", work, { environment });
const counted = await database.query.project.findMany({
    extras: { tasks: Expression.rollup("count", "tasks") },
});
```

### Limit a rate and lease a slot

`Bucket.take` takes tokens of a rate limit in one statement, and `Lease.acquire` takes one of a key's slots for a while.

```ts
import { Bucket, Lease } from "@destack/db";
import { type DatabaseConnection } from "@destack/db/database";

/** Take a mail token and the sending slot of a space, at most ten mails a minute. */
export async function reserveMailSlot(database: DatabaseConnection, space: string, sender: string) {
    // take a token of the space's rate
    const now = Date.now();
    const rate = { count: 10, every: 60_000 };
    const taken = await Bucket.take(database, { name: "mail", key: space, rate, burst: 10, now });

    // lease the space's one sending slot for a minute
    const leased = await Lease.acquire(database, {
        name: "mail",
        key: space,
        holder: sender,
        duration: 60_000,
        now,
    });

    return taken.kind === "taken" && leased.kind === "acquired";
}
```

### Follow the log

`log.follow` reads pages of changes after a position and waits for new commits.

```ts
import { defineTable, text } from "@destack/db";
import { type DatabaseConnection } from "@destack/db/database";

// define a logged table
const note = defineTable("note", { id: text("id").primaryKey() }, { log: {} });

/** Print every change to the notes from now on, until stopped. */
export async function printChanges(database: DatabaseConnection, signal: AbortSignal) {
    // start after the latest commit
    const { sequence } = await database.log.position();

    // print each page of changes as commits arrive
    for await (const page of database.log.follow({ tables: [note], after: sequence }, signal)) {
        console.log(page.changes);
    }
}
```

### Run a controller

The loop runs a controller when a commit makes a row pending.

```ts
import { defineTable, eq, text } from "@destack/db";
import { ControlLoop, type Controller, type DatabaseConnection } from "@destack/db/database";

// define a logged table of jobs
const job = defineTable(
    "job",
    { id: text("id").primaryKey(), status: text("status").notNull() },
    { log: {} },
);

/** Close every open job as it appears, until stopped. */
export function closeJobs(database: DatabaseConnection, signal: AbortSignal) {
    // select the open jobs, and close each one
    const close: Controller<typeof job> = {
        name: "close",
        table: job,
        when: { status: "open" },
        reconcile: async (rows) => {
            for (const row of rows) {
                await database.update(job).set({ status: "done" }).where(eq(job.id, row.id));
            }
        },
    };

    // run the controller in a loop
    const loop = new ControlLoop(database, [
        { controllers: [close], projections: [], cursors: [] },
    ]);
    void loop.run(signal);
}
```

### Encrypt a column

A `sensitive` column is encrypted at rest under its database's key, randomized by default or `"deterministic"` for lookups by value.
The file of a space lacks the values, unless the column has `restore: "all"`.

```ts
import { defineTable, text } from "@destack/db";

// define credentials with three encrypted columns
export const credential = defineTable("credential", {
    id: text("id").primaryKey(),
    secret: text("secret").notNull().sensitive(),
    token: text("token").notNull().sensitive("deterministic"),
    code: text("code").sensitive("randomized", { restore: "all" }),
});
```

### Test with a database

`TestDatabase.create` opens an isolated database in a test's simulation, migrated to the given tables.

```ts
import { defineTable, text } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { testSimulation } from "@destack/test/world";

// define the table and open a migrated database for the test
const note = defineTable("note", { id: text("id").primaryKey() });
await using simulation = testSimulation();
const environment = simulation.environment("test");
const storage = await TestDatabase.create([note], { environment, isMigrated: true });

// write a note, then close the database
await storage.database.insert(note).values({ id: "note-1" });
await storage.close();
```

## Conventions

### Controller names

A controller's name joins the package's account, the table and the verb, like a signal's name.
`ControlLoop.controllerName` builds it, and locks and reports use it.

```ts
import { defineTable, text } from "@destack/db";
import { ControlLoop } from "@destack/db/database";

const segment = defineTable("segment", { id: text("id").primaryKey() });
ControlLoop.controllerName(segment, "expire"); // "destack.segment.expire"
```

A controller of a process or a role takes its scope in place of the account and the table.

| Controller          | Name                       |
| ------------------- | -------------------------- |
| a table's rows      | `<account>.<table>.<verb>` |
| a process or a role | `<scope>.<noun>.<verb>`    |

## Comparison

### Drizzle

Tables, columns, queries and relations follow Drizzle v2.
A transaction runs again when a row it read changes, and `migrate` plans from the declared tables instead of generated files.

| Drizzle                                   | `@destack/db`                                   | Difference                                   |
| ----------------------------------------- | ----------------------------------------------- | -------------------------------------------- |
| `pgTable`, `sqliteTable`                  | `defineTable`                                   | one declaration for SQLite and PostgreSQL    |
| `text`, `integer`, …                      | `text`, `integer`, …                            | adds `identifier`, `blob` and `.sensitive()` |
| `defineRelations`, `db.query`             | `defineRelations`, `database.query`             |                                              |
| `db.select`, `insert`, `update`, `delete` | `database.select`, `insert`, `update`, `delete` |                                              |
| `db.transaction(fn)`                      | `database.commit(fn)`                           | runs again on a conflict                     |
| `drizzle-kit generate`, `migrate`         | `database.migrate(tables)`                      | without migration files                      |
| none                                      | `Log`                                           |                                              |

### SQLAlchemy

Records and composites follow SQLAlchemy's split into Core and ORM: `select` works on columns, and a record reads a composite as one value.

| SQLAlchemy                  | `@destack/db`                      | Difference             |
| --------------------------- | ---------------------------------- | ---------------------- |
| Core `Table`, `select`      | `defineTable`, `select`, `insert`  |                        |
| ORM `composite()`           | `composites` with `Composite`      | declared on the table  |
| ORM queries over attributes | `read(table)`, `write`, conditions | without mapped classes |

### Kubernetes controllers

A `Controller` is level-triggered like a Kubernetes controller: it works on every row that matches `when`, not on events.
A controller declares its reads, so after a restart the `ControlLoop` finds the work again from the log.

| Kubernetes                                       | `@destack/db`              | Difference                        |
| ------------------------------------------------ | -------------------------- | --------------------------------- |
| watched resource                                 | `table` and `when`         | a condition on rows               |
| `Watches(...)` with `EnqueueRequestsFromMapFunc` | `reads`                    | declared, so the log replays them |
| `Reconcile(request)`                             | `reconcile(rows)`          | the rows of one key               |
| `RequeueAfter`                                   | a `when` compared to `now` |                                   |
| work queue                                       | `ControlLoop`              |                                   |
| `MaxConcurrentReconciles`                        | `concurrency`              |                                   |
