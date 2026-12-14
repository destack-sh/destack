# @destack/db

Declare tables, query them on SQLite and PostgreSQL, and log every commit.

## Overview

`@destack/db` is Destack's database layer: a SQL query builder with Drizzle's API on SQLite and PostgreSQL, plus a commit log, controllers, and migrations planned from your tables.

1. **Schema**: declare tables with `defineTable` and a package's database with `defineDatabase`, then connect and migrate it.
2. **Queries**: read and write rows with Drizzle's builders, `Condition`s and `Filter`s, in a `Transaction`.
3. **Reactions**: react to each commit of a logged table with the `Log`, a `Controller` or a `Projection`, run by a `ControlLoop`.
4. **Files and limits**: keep files in a `BlobStore`, and limit rates and hold slots with `Bucket` and `Lease`.

For example, this is how you declare a logged table, migrate a SQLite file, write a note, query it by a filter, follow the log, and limit the writes.

```ts
import { Bucket, defineDatabase, defineTable, Filter, identifier, text } from "@destack/db";
import { connectBunSqlite } from "@destack/db/bun";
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

| Option             | What it declares                                              |
| ------------------ | ------------------------------------------------------------- |
| `constraints`      | `index`, `uniqueIndex`, `unique`, `check` and `foreignKey`    |
| `log`              | that commits are logged, with their `retention`               |
| `fullText`         | the text properties a full-text index covers                  |
| `tree`             | the `id`, `scope` and `parent` properties of a tree per scope |
| `dependents`       | rows of other tables that cascade or restrict deletion        |
| `convert`, `moved` | how an edition converts stored rows, and the previous names   |
| `predefined`       | rows every database has                                       |
| `composites`       | values stored over several columns, such as a reference       |

#### Records and composites

A `Composite` stores one value over several columns, such as a reference over its package, type, scope and identifier.
A record names each composite by its own name, and `read`, `write`, conditions and `Table.complete` take records.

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

A composite may store a part in another `Composite`, or in a `Variant`, which stores one of several kinds as a tagged union.
A variant stores its kind in one column and each kind's parts in their own.
A check refuses a row with another kind's columns.

The queries `select`, `insert` and `update` build take rows, which name columns instead.

| Verb                                                       | What it does                                                      |
| ---------------------------------------------------------- | ----------------------------------------------------------------- |
| `new Composite({ schema, parts, shared, constants, key })` | stores a value's parts in columns, some shared with the row's own |
| `new Variant({ schema, tag, column, members })`            | stores a value's kind in a column, and its kind's parts in others |
| `table[TABLE].row(record)`                                 | writes a record as its row, refusing a composite's column         |
| `table[TABLE].record(row)`                                 | reads a row as its record                                         |
| `Table.complete(table, record)`                            | completes an inserted record with its defaults                    |
| `Table.parse(table, json)`, `Table.json(table, record)`    | read and write a record's JSON form                               |
| `table[TABLE].compare(column, entry)`                      | writes a condition on a column as one on its record               |

#### Multikey index

An `index` keyed by `column.element(path, kind)` is a MongoDB multikey index, with one entry per element of a JSON array column.
`table[TABLE].entryTable(name)` reads its entries, and `.sparse()` leaves out elements without any keyed value.

```ts
import { defineTable, index, json, TABLE, text } from "@destack/db";
import { type DatabaseConnection, Transaction } from "@destack/db/database";
import { schema } from "@destack/schema";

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

`defineDatabase` declares a package's database, and a `DatabaseConnection` runs it.

| Verb                                                     | What it does                                |
| -------------------------------------------------------- | ------------------------------------------- |
| `connectBunSqlite(path, database, options)`              | connects to a SQLite file in Bun            |
| `connectPostgres(url, tables, { schema, environment })`  | connects to a schema of PostgreSQL          |
| `DatabaseConnection.migrate(tables)`                     | updates the database to the declared tables |
| `select`, `selectDistinct`, `insert`, `update`, `delete` | build queries                               |
| `query.<table>.findMany`, `findFirst`                    | read rows with their relations              |
| `DatabaseConnection.transaction(write)`                  | commits writes at once                      |
| `DatabaseConnection.log`                                 | the database's `Log`                        |

#### Formats

A database states its [format](../schema#format) in its log, and a migration checks it before it plans.

| Format                | Declared as       | What it covers        | What another number does                                                                      |
| --------------------- | ----------------- | --------------------- | --------------------------------------------------------------------------------------------- |
| `destack.db.database` | `DATABASE_FORMAT` | the tables of the log | the migration refuses with `database is not supported`, and asks to create the database again |

Two cache keys mark what a migration derives, so raising one makes the next migration build it again.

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

| Filter                                  | Reads as                                                                |
| --------------------------------------- | ----------------------------------------------------------------------- |
| `status = open`                         | `{ status: "open" }`                                                    |
| `title = "Ship it"`                     | `{ title: "Ship it" }`, a quoted text                                   |
| `title = 'Ship it'`                     | the same text in single quotes                                          |
| `status != done`                        | `{ status: { ne: "done" } }`                                            |
| `priority < 2`, `<=`, `>`, `>=`         | `{ priority: { lt: 2 } }`, and `lte`, `gt`, `gte`                       |
| `title:plan`                            | `{ title: { ilike: "%plan%" } }`, containment ignoring case             |
| `title = plan*`                         | `{ title: { like: "plan%" } }`, an unquoted `*` matching any run        |
| `deletedAt = null`, `deletedAt != null` | `{ deletedAt: { isNull: true } }`, `{ deletedAt: { isNotNull: true } }` |
| `isStarred = true`                      | `{ isStarred: true }`                                                   |
| `assignee = @me`                        | `{ assignee: "user-1" }`, a value the caller names in `values`          |
| `project.name = "Launch"`               | `{ project: { name: "Launch" } }`, a relation                           |
| `a = 1 b = 2`, `a = 1 AND b = 2`        | `{ AND: [{ a: 1 }, { b: 2 }] }`                                         |
| `a = 1 OR b = 2`                        | `{ OR: [{ a: 1 }, { b: 2 }] }`                                          |
| `NOT a = 1`, `-a = 1`                   | `{ NOT: { a: 1 } }`                                                     |
| `(a = 1 OR a = 2) AND b = 3`            | parentheses group restrictions                                          |

`Filter.parse` takes options:

| Option         | What it does                                                                |
| -------------- | --------------------------------------------------------------------------- |
| `fields`       | refuses a field outside the set, for filters a caller writes.               |
| `values`       | gives the values `@name` stands for.                                        |
| `convert`      | converts a field's literal, such as a date for a time field.                |
| `isRelational` | reads a dotted name as one field instead of a relation, for attribute keys. |

`Filter.compile` turns a filter into a function that matches plain rows the way SQL does.

```ts
import { Filter } from "@destack/db";

// match rows in memory
const isOpen = Filter.compile("status = open");
export const open = [{ status: "open" }, { status: "done" }].filter((row) => isOpen(row));
```

#### Transaction

A `Transaction` reads one snapshot and commits its writes at once, again while a row it read changed.

| Verb                                             | What it does                                                         |
| ------------------------------------------------ | -------------------------------------------------------------------- |
| `database.commit(attempt)`                       | commits an attempt, again while another commit changed a row it read |
| `Transaction.reading(database)`                  | starts a transaction that only reads                                 |
| `Transaction.read(table).findMany`, `.findFirst` | reads rows with the transaction's writes, recording each read        |
| `Transaction.count(table, condition)`            | counts rows with the transaction's writes                            |
| `Transaction.write(...changes)`                  | writes rows, each as `{ table, before, after }`                      |

### Reactions

#### Log

The `Log` has every commit to a logged table in order, so a reader resumes where it stopped.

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

`Log.follow` waits for new commits after its last page.

| Verb                                    | What it does                                                  |
| --------------------------------------- | ------------------------------------------------------------- |
| `Log.position()`                        | reads the latest commit's position                            |
| `Log.follow({ tables, after }, signal)` | reads pages of changes after a position, waiting for new ones |
| `Log.at(position)`                      | reads the tables as of a position                             |

#### Controller

A `Controller` updates rows until they no longer match, and reconciles again when a row it reads changes.

```ts
import { defineTable, eq, text } from "@destack/db";
import { type Controller, type DatabaseConnection } from "@destack/db/database";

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

#### Projection

A `Projection` keeps rows derived from other tables up to date, one key at a time.

```ts
import { defineRelations, defineTable, text } from "@destack/db";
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
const relations = defineRelations({ space, note }, (r) => ({
    note: { space: r.one.space({ from: r.note.space, to: r.space.id }) },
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
import { ControlLoop, type DatabaseConnection, type Projection } from "@destack/db/database";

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

A `BlobStore` keeps content-addressed files, each alive while a `blob` column or a lease references it.

| Verb                                                                    | What it does                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------- |
| `BlobStore.put(uploads)`                                                | stores the missing files of a write in one pack, leased |
| `BlobStore.write(body)`, `BlobStore.writeJson(value)`                   | stores one file and answers its digest                  |
| `BlobStore.read(digest)`, `.bytes(digest)`, `.readJson(digest, schema)` | reads a file                                            |
| `BlobStore.missing(digests)`                                            | lists the files the store lacks                         |
| `BlobStore.fetch(digests, source)`                                      | copies the files the store lacks from another store     |
| `BlobStore.lease(digests, until)`                                       | keeps files until a time, before a row references them  |

#### Bucket and Lease

`Bucket.take` takes tokens of a rate limit, and `Lease.acquire` takes one of a key's slots for a while.

| Verb                                                            | What it does                                          |
| --------------------------------------------------------------- | ----------------------------------------------------- |
| `Bucket.take(database, { name, key, rate, burst, now })`        | takes tokens, or answers how long until it would      |
| `Lease.acquire(database, { name, key, holder, duration, now })` | takes a slot, or answers when the earliest one lapses |
| `Lease.release(database, …)`                                    | gives a slot back                                     |

## Examples

### Connect

The same database connects to a SQLite file in Bun or to a schema of PostgreSQL.
Browsers and Durable Objects connect through their own entry points.

```ts
import { defineDatabase, defineTable, text } from "@destack/db";
import { connectBunSqlite } from "@destack/db/bun";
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
const relations = defineRelations({ project, task }, (r) => ({
    project: { tasks: r.many.task({ from: r.project.id, to: r.task.projectId }) },
    task: { project: r.one.project({ from: r.task.projectId, to: r.project.id }) },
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

`Transaction.run` reads a snapshot and writes each row against the value it read.
It runs again when another commit changed that row first.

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
Case, accents and width never matter, and Chinese, Japanese and Thai match anywhere in a word.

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
import { connectBunSqlite } from "@destack/db/bun";
import { BunEnvironment } from "@destack/environment/bun";

// define projects and their tasks, each project relating its tasks
const project = defineTable("project", { id: text("id").primaryKey() });
const task = defineTable("task", {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
});
const relations = defineRelations({ project, task }, (r) => ({
    project: { tasks: r.many.task({ from: r.project.id, to: r.task.projectId }) },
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

The loop runs a controller when a commit makes a row pending, so nothing polls.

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

A `sensitive` column is encrypted at rest under its database's key, randomized by default.
A `"deterministic"` one encrypts equal values alike, so lookups by value still work.

```ts
import { defineTable, text } from "@destack/db";

// define credentials with an encrypted secret and an encrypted, searchable token
export const credential = defineTable("credential", {
    id: text("id").primaryKey(),
    secret: text("secret").notNull().sensitive(),
    token: text("token").notNull().sensitive("deterministic"),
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

A controller's name joins the package's account, the table and the verb, as a signal's name does.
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
Transactions rerun on conflicts, migrations are planned from your tables instead of generated files, and logged tables keep a commit log.

| Drizzle                                   | `@destack/db`                                   | Difference                                                                         |
| ----------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| `pgTable`, `sqliteTable`                  | `defineTable`                                   | One declaration for SQLite and PostgreSQL.                                         |
| `text`, `integer`, …                      | `text`, `integer`, …                            | The same, plus `identifier`, `blob` and `.sensitive()`.                            |
| `defineRelations`, `db.query`             | `defineRelations`, `database.query`             | The same.                                                                          |
| `db.select`, `insert`, `update`, `delete` | `database.select`, `insert`, `update`, `delete` | The same.                                                                          |
| `db.transaction(fn)`                      | `database.commit(fn)`                           | Reads one snapshot, and runs again when a row it read changed.                     |
| `drizzle-kit generate`, `migrate`         | `database.migrate(tables)`                      | Plans the steps from the declared tables alone, with `convert` for column changes. |
| none                                      | `Log`, `log.follow`                             | Every commit to a logged table, in order.                                          |

### SQLAlchemy

Records and composites follow SQLAlchemy's split of Core and ORM: queries built by `select` work on columns, and records fold a composite into one value.

| SQLAlchemy                  | `@destack/db`                      | Difference                                                 |
| --------------------------- | ---------------------------------- | ---------------------------------------------------------- |
| Core `Table`, `select`      | `defineTable`, `select`, `insert`  | The same: rows of columns.                                 |
| ORM `composite()`           | `composites` with `Composite`      | Declared on the table, with constant and shared parts.     |
| ORM queries over attributes | `read(table)`, `write`, conditions | Records come from the table alone, with no mapped classes. |

### Kubernetes controllers

Controllers follow Kubernetes: they're level-triggered and converge rows to a condition.

| Kubernetes                                       | `@destack/db`                      | Difference                                                                      |
| ------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------------- |
| A watched resource                               | `table` and `pending`              | The rows with work are a query.                                                 |
| `Watches(...)` with `EnqueueRequestsFromMapFunc` | `watches` with `on` or a `path`    | The mapping is declared as references, so a restart replays it from the log.    |
| `resourceVersion`                                | a set's `position`                 | One position covers a set's projections whose result is rows.                   |
| `Reconcile(request)`                             | `reconcile(rows)`                  | Takes the rows of one key.                                                      |
| `RequeueAfter`                                   | a `pending` time compared to `now` | The loop wakes at the earliest due row.                                         |
| The work queue                                   | `ControlLoop`                      | Keys are deduplicated, and commits to an unlogged table wake a controller once. |
| `MaxConcurrentReconciles`                        | `concurrency`                      | The same.                                                                       |
