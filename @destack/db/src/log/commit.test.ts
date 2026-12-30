import { type JsonValue, nth, present, schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { asc, eq, sql } from "../sql/index.ts";
import { TestDatabase, type TestDatabaseOptions } from "../test/database.ts";
import { defineTable, TABLE } from "../table/table.ts";
import { bigint, binary, boolean, integer, json, real, text } from "../table/column.ts";
import { unique, uniqueIndex } from "../table/constraint.ts";
import { ChangeSet, Transaction, ReadSet } from "./commit.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import { LOG } from "./schema.ts";
import { DatabaseError } from "../error/error.ts";
import type { Watermark } from "./position.ts";
import { STATE } from "./format.ts";
import { testSimulation } from "@destack/test/world";
import { TEST_SCOPE } from "../test/database.ts";

/** The writers and readers the stress test interleaves: 500 each, about 75 ms on SQLite. */
const STRESS_TRANSACTIONS = 500;

/** The members the cached-read stress test commits while readers read: 200, tens of ms. */
const STRESS_MEMBERS = 200;

/** Tasks in folders, with a priority. */
const task = defineTable(
    "commit_task",
    {
        /** The task's key. */
        id: text("id").primaryKey(),
        /** The folder the task lives in. */
        scope: text("scope").notNull(),
        /** The priority, highest first. */
        priority: integer("priority").notNull(),
    },
    { log: {} },
);

/** Labels unique by name among the live ones of a folder, a missing folder being one folder. */
const label = defineTable(
    "commit_label",
    {
        /** The label's key. */
        id: text("id").primaryKey(),
        /** The board the label lives in. */
        scope: text("scope").notNull(),
        /** The folder, absent for the top. */
        folder: text("folder"),
        /** The name. */
        name: text("name").notNull(),
        /** When the label was archived, absent while live. */
        archivedAt: integer("archived_at"),
    },
    {
        log: {},
        constraints: (entry) => [
            uniqueIndex("commit_label_name")
                .on(entry.folder, entry.name)
                .where({ archivedAt: { isNull: true } })
                .nullsNotDistinct(),
        ],
    },
);

/** Tokens in folders, with a sensitive secret. */
const token = defineTable(
    "commit_token",
    {
        /** The token's key. */
        id: text("id").primaryKey(),
        /** The folder the token lives in. */
        scope: text("scope").notNull(),
        /** The secret, left out of the log. */
        secret: text("secret").notNull().sensitive(),
    },
    { log: {} },
);

/** A person's bookmarks, unique by the person and the place. */
const bookmark = defineTable(
    "commit_pin",
    {
        /** The bookmark's key. */
        id: text("id").primaryKey(),
        /** The board the bookmark lives in. */
        scope: text("scope").notNull(),
        /** The person pinning. */
        person: text("person").notNull(),
        /** The bookmarked place. */
        place: json("place", schema.object({ x: schema.number(), y: schema.number() })).notNull(),
    },
    { log: {}, constraints: (entry) => [unique("commit_pin_place").on(entry.person, entry.place)] },
);

/** Members of folders, in the log's window. */
const member = defineTable(
    "commit_member",
    {
        /** The member's key. */
        id: text("id").primaryKey(),
        /** The folder the member belongs to. */
        scope: text("scope").notNull(),
        /** The member's role in the folder. */
        role: text("role").notNull(),
    },
    { log: {} },
);

/** Folder visits the log alone keeps. */
const visit = defineTable(
    "commit_visit",
    {
        /** The visit's key. */
        id: text("id").primaryKey(),
        /** The folder visited. */
        scope: text("scope").notNull(),
        /** The visits so far. */
        count: bigint("count").notNull(),
        /** Whether the visit is the first. */
        isNew: boolean("is_new").notNull(),
        /** What the visit saw. */
        data: json("data", schema.json()).notNull(),
        /** The visit's raw bytes. */
        bytes: binary("bytes").notNull(),
        /** The visit's weight. */
        weight: real("weight").notNull(),
    },
    { log: { retention: "checkpoint" } },
);

/** The visits' twin table. */
const visitTwin = defineTable(
    "commit_visit_twin",
    {
        /** The visit's key. */
        id: text("id").primaryKey(),
        /** The folder visited. */
        scope: text("scope").notNull(),
        /** The visits so far. */
        count: bigint("count").notNull(),
        /** Whether the visit is the first. */
        isNew: boolean("is_new").notNull(),
        /** What the visit saw. */
        data: json("data", schema.json()).notNull(),
        /** The visit's raw bytes. */
        bytes: binary("bytes").notNull(),
        /** The visit's weight. */
        weight: real("weight").notNull(),
    },
    { log: {} },
);

/** Roles of folders, in the log's history. */
const role = defineTable(
    "commit_role",
    {
        /** The role's key. */
        id: text("id").primaryKey(),
        /** The folder the role belongs to. */
        scope: text("scope").notNull(),
    },
    { log: { retention: "history" } },
);

/** Declare units with one predefined row of a name. */
function unitTable(name: string) {
    return defineTable(
        "commit_unit",
        {
            /** The unit's key. */
            id: text("id").primaryKey(),
            /** The system the unit belongs to. */
            scope: text("scope").notNull(),
            /** The unit's name. */
            name: text("name").notNull(),
        },
        { log: {}, predefined: [{ id: "metre", scope: "si", name }] },
    );
}

/** Open a database with three tasks, two in the inbox and one archived. */
async function open(options: Pick<TestDatabaseOptions, "dialect"> = {}) {
    const simulation = testSimulation();
    const storage = await TestDatabase.create([task], {
        environment: simulation.environment("test"),
        ...options,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await database.transaction((transaction) =>
        transaction
            .insert(task)
            .values([
                { id: "a", scope: "inbox", priority: 1 },
                { id: "b", scope: "inbox", priority: 2 },
                { id: "c", scope: "archive", priority: 3 },
            ])
            .execute(),
    );

    return { database, simulation, base: await database.log.position() };
}

/** Read every task in key order. */
async function tasks(database: Awaited<ReturnType<typeof open>>["database"]) {
    return database.select().from(task).orderBy(asc(task.id));
}

/** Build a record that inserts a task into the records scope. */
function insertRecord(id: string) {
    return async (recording: DatabaseConnection) => {
        await recording.insert(task).values({ id, scope: "records", priority: 0 });
    };
}

/** Write the board's label named urgent, archived at a moment or live. */
function urgent(id: string, archivedAt: number | null) {
    return { id, scope: "board", folder: null, name: "urgent", archivedAt };
}

test("commit with overlay images", async () => {
    const { database, base } = await open();

    // read and write through the transaction's view
    const reads = new ReadSet();
    const changes = new ChangeSet();
    const view = database.log.at(base).recording(reads);
    const first = present(await view.read(task).findFirst({ where: { id: "a" } }), "task a");
    changes.write({
        table: task,
        before: first,
        after: { id: "a", scope: "inbox", priority: 5 },
    });
    changes.write({
        table: task,
        before: { id: "a", scope: "inbox", priority: 5 },
        after: { id: "a", scope: "inbox", priority: 6 },
    });
    changes.write({
        table: task,
        before: null,
        after: { id: "d", scope: "inbox", priority: 4 },
    });
    const second = present(await view.read(task).findFirst({ where: { id: "b" } }), "task b");
    changes.write({
        table: task,
        before: second,
        after: { id: "b", scope: "inbox", priority: 9 },
    });
    changes.write({
        table: task,
        before: { id: "b", scope: "inbox", priority: 9 },
        after: second,
    });
    const seen = await view
        .layer(changes.overlay())
        .read(task)
        .findMany({ where: { scope: "inbox" } });

    // commit, writing only the changed rows
    await changes.commit(database, base, reads, async () => {});
    expect({
        seen: seen
            .map((row) => [row.id, row.priority])
            .toSorted((left, right) => String(left[0]).localeCompare(String(right[0]))),
        changes: changes.changes.map((change) => [
            change.before?.["priority"] ?? null,
            change.after?.["priority"] ?? null,
        ]),
        committed: (await tasks(database)).map((row) => [row.id, row.priority]),
    }).toEqual({
        seen: [
            ["a", 6],
            ["b", 2],
            ["d", 4],
        ],
        changes: [
            [1, 6],
            [null, 4],
        ],
        committed: [
            ["a", 6],
            ["b", 2],
            ["c", 3],
            ["d", 4],
        ],
    });
});

test("group same-column updates", async () => {
    const { database, base } = await open();

    // change the priority of two rows in one transaction
    const reads = new ReadSet();
    const changes = new ChangeSet();
    const view = database.log.at(base).recording(reads);
    for (const [id, priority] of [
        ["a", 7],
        ["b", 8],
    ] as const) {
        const before = present(await view.read(task).findFirst({ where: { id } }), `task ${id}`);
        changes.write({ table: task, before, after: { ...before, priority } });
    }

    // commit, both rows changed in the database
    await changes.commit(database, base, reads, async () => {});
    expect((await tasks(database)).map((row) => [row.id, row.priority])).toEqual([
        ["a", 7],
        ["b", 8],
        ["c", 3],
    ]);
});

/** Setting values: JSON null among them, and an optional note absent apart from null. */
const placed = defineTable("commit_placed", {
    /** The setting's name. */
    id: text("id").primaryKey(),
    /** The value, any JSON. */
    value: json("value", schema.json()).notNull(),
    /** A note, any JSON, absent when unset. */
    note: json("note", schema.json()),
});

test("update a NOT NULL json column to JSON null", async () => {
    // place two values with notes
    const storage = await TestDatabase.create([placed], {
        environment: testSimulation().environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.transaction((transaction) =>
        transaction
            .insert(placed)
            .values([
                { id: "accent", value: "purple", note: "kept" },
                { id: "theme", value: { name: "io" }, note: "kept" },
            ])
            .execute(),
    );
    const base = await database.log.position();

    // set a value to null, another to a nested null with its note cleared, in one change set
    const reads = new ReadSet();
    const changes = new ChangeSet();
    const view = database.log.at(base).recording(reads);
    const changed = [
        ["accent", { value: null }],
        ["theme", { value: { name: null }, note: null }],
    ] as const;
    for (const [id, values] of changed) {
        const before = present(await view.read(placed).findFirst({ where: { id } }), id);
        changes.write({ table: placed, before, after: { ...before, ...values } });
    }
    await changes.commit(database, base, reads, async () => {});

    // read JSON null as the value, and the cleared note as absent
    expect(await database.select().from(placed).orderBy(asc(placed.id))).toEqual([
        { id: "accent", value: null, note: "kept" },
        { id: "theme", value: { name: null }, note: null },
    ]);
});

test("touch merged read sets", async () => {
    const { database, base } = await open();

    // read one task by key and scan the archive into two sets, then merge the second into the first
    const merged = new ReadSet();
    await database.log
        .at(base)
        .recording(merged)
        .read(task)
        .findFirst({ where: { id: "a" } });
    const archived = new ReadSet();
    await database.log
        .at(base)
        .recording(archived)
        .read(task)
        .findMany({ where: { scope: "archive" } });
    merged.add(archived);

    // change the read task and add to the archive and the inbox, reading the changes
    await database.transaction((transaction) =>
        transaction.update(task).set({ priority: 9 }).where(eq(task.id, "a")).execute(),
    );
    await database.transaction((transaction) =>
        transaction.insert(task).values({ id: "f", scope: "archive", priority: 1 }).execute(),
    );
    await database.transaction((transaction) =>
        transaction.insert(task).values({ id: "g", scope: "inbox", priority: 1 }).execute(),
    );
    const { changes } = await database.log.read({ tables: [task], after: base.sequence });

    // touch the merged set with the first two changes alone
    expect(changes.map((change) => merged.touches(change))).toEqual([true, true, false]);
});

test("touch reads with the overlay's written rows", async () => {
    const { database, base } = await open();

    // read one task by key and scan the archive
    const reads = new ReadSet();
    const view = database.log.at(base).recording(reads);
    const read = present(await view.read(task).findFirst({ where: { id: "a" } }), "task a");
    const [archived] = await view.read(task).findMany({ where: { scope: "archive" } });

    // write each change alone in its own set: an unread inbox task, a move out of the archive, the read task
    const archivedTask = present(archived, "task c");
    const written = [
        { table: task, before: null, after: { id: "g", scope: "inbox", priority: 1 } },
        { table: task, before: archivedTask, after: { ...archivedTask, scope: "inbox" } },
        { table: task, before: read, after: { ...read, priority: 9 } },
    ];
    const touched = await Promise.all(
        written.map(async (change) => {
            const changes = new ChangeSet();
            changes.write(change);

            return (await view.layer(changes.overlay()).touched(reads)) !== undefined;
        }),
    );

    // pass the new inbox task, and touch the scan with the moved task and the key with the read one
    expect(touched).toEqual([false, true, true]);
});

test("count writes per table", () => {
    // write a row twice and another once
    const writes = new ChangeSet();
    const row = { id: "h", scope: "inbox", priority: 1 };
    writes.write({ table: task, before: null, after: row });
    writes.write({ table: task, before: row, after: { ...row, priority: 2 } });
    writes.write({ table: task, before: null, after: { ...row, id: "i" } });

    // count three writes of the tasks and none of the labels
    expect({ tasks: writes.writes([task]), labels: writes.writes([label]) }).toEqual({
        tasks: 3,
        labels: 0,
    });
});

test("refuse raced reads", async () => {
    const { database, base } = await open();

    // read one row by key, scan the inbox, and read the archive apart
    const byKey = new ReadSet();
    await database.log
        .at(base)
        .recording(byKey)
        .read(task)
        .findFirst({ where: { id: "a" } });
    const byScan = new ReadSet();
    await database.log
        .at(base)
        .recording(byScan)
        .read(task)
        .findMany({ where: { scope: "inbox" } });
    const apart = new ReadSet();
    await database.log
        .at(base)
        .recording(apart)
        .read(task)
        .findMany({ where: { scope: "archive" } });

    // change a task and add one to the inbox after the base, as other commits do
    await database.transaction((transaction) =>
        transaction.update(task).set({ priority: 7 }).where(eq(task.id, "a")).execute(),
    );
    await database.transaction((transaction) =>
        transaction.insert(task).values({ id: "e", scope: "inbox", priority: 1 }).execute(),
    );
    const write = () => {
        const changes = new ChangeSet();
        changes.write({
            table: task,
            before: null,
            after: { id: "z", scope: "archive", priority: 0 },
        });

        return changes;
    };

    // refuse the two mutations whose reads those commits touched, and commit the third
    expect([
        await refusal(write().commit(database, base, byKey, async () => {})),
        await refusal(write().commit(database, base, byScan, async () => {})),
        await write()
            .commit(database, base, apart, async () => {})
            .then(() => "committed"),
    ]).toEqual([
        [
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot commit the transaction: another commit changed what it read in 'commit_task'",
        ],
        [
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot commit the transaction: another commit changed what it read in 'commit_task'",
        ],
        "committed",
    ]);
});

test("run a failure again once a commit changed what it read", async () => {
    const { database } = await open();

    // fail on a task another commit deleted after the scan
    let attempts = 0;
    const read = await database.commit(async (transaction) => {
        attempts += 1;
        const inbox = await transaction
            .view()
            .read(task)
            .findMany({ where: { scope: "inbox" } });
        if (attempts === 1) {
            await database.transaction((other) =>
                other.delete(task).where(eq(task.id, "a")).execute(),
            );
        }
        for (const found of inbox) {
            if ((await transaction.row(task, { id: found.id })) === null) {
                throw new TypeError(`task '${found.id}' not found`);
            }
        }

        return inbox.map((found) => found.id);
    });

    // fail on current reads
    let refusals = 0;
    const refused = await refusal(
        database.commit(async (transaction) => {
            refusals += 1;
            await transaction
                .view()
                .read(task)
                .findMany({ where: { scope: "inbox" } });
            throw DatabaseError.of("CHANGES_NOT_FOUND", "changes of task 'b' not found");
        }),
    );

    // retry the failure on stale reads, and rethrow the failure on current reads
    expect({ read, attempts, refused, refusals }).toEqual({
        read: ["b"],
        attempts: 2,
        refused: ["NOT_FOUND", "CHANGES_NOT_FOUND", "changes of task 'b' not found"],
        refusals: 1,
    });
});

test("write no records once a commit loses its reads", async () => {
    const { database, base } = await open();

    // read a task, then change it after the base, as another commit does
    const reads = new ReadSet();
    await database.log
        .at(base)
        .recording(reads)
        .read(task)
        .findFirst({ where: { id: "a" } });
    await database.transaction((transaction) =>
        transaction.update(task).set({ priority: 7 }).where(eq(task.id, "a")).execute(),
    );

    // commit a change with a record counting its writes, as a migration at the commit does
    let written = 0;
    const changes = new ChangeSet();
    changes.write({ table: task, before: null, after: { id: "z", scope: "inbox", priority: 0 } });
    const refused = await refusal(
        changes.commit(database, base, reads, async () => {
            written += 1;
        }),
    );

    // refuse the lost race before the record runs
    expect({ refused, written }).toEqual({
        refused: [
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot commit the transaction: another commit changed what it read in 'commit_task'",
        ],
        written: 0,
    });
});

test("commit over changed reads once the transaction ignores them", async () => {
    const { database } = await open();

    // read a task in two transactions, then change it, as another commit does
    const ignoring = await Transaction.open(database);
    const checking = await Transaction.open(database);
    for (const transaction of [ignoring, checking]) {
        await transaction.read(task).findFirst({ where: { id: "a" } });
        await transaction.write({
            table: task,
            before: null,
            after: { id: transaction === ignoring ? "y" : "z", scope: "inbox", priority: 0 },
        });
    }
    await database.transaction((transaction) =>
        transaction.update(task).set({ priority: 7 }).where(eq(task.id, "a")).execute(),
    );

    // commit the one ignoring its reads, and refuse the one checking them
    ignoring.ignoreReads();
    expect({
        ignoring: await refusal(ignoring.commit()),
        checking: await refusal(checking.commit()),
    }).toEqual({
        ignoring: "done",
        checking: [
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot commit the transaction: another commit changed what it read in 'commit_task'",
        ],
    });
});

test("record the change a commit lost its reads to", async () => {
    const { database, simulation, base } = await open();

    // read a task, then change its priority after the base, as another commit does
    const reads = new ReadSet();
    await database.log
        .at(base)
        .recording(reads)
        .read(task)
        .findFirst({ where: { id: "a" } });
    await database.transaction((transaction) =>
        transaction.update(task).set({ priority: 7 }).where(eq(task.id, "a")).execute(),
    );

    // commit a change over the stale read
    const changes = new ChangeSet();
    changes.write({ table: task, before: null, after: { id: "z", scope: "inbox", priority: 0 } });
    await refusal(changes.commit(database, base, reads, async () => {}));

    // record the task's key, the update and its changed column on the refused transaction's span
    const span = simulation.telemetry.spans.findLast(
        (each) =>
            each.name === "destack.transaction.run" && each.attributes["error.type"] === "CONFLICT",
    );
    expect({
        table: span?.attributes["destack.conflict.table"],
        key: span?.attributes["destack.conflict.key"],
        operation: span?.attributes["destack.conflict.operation"],
        columns: span?.attributes["destack.conflict.columns"],
    }).toEqual({ table: "commit_task", key: ["a"], operation: "update", columns: ["priority"] });
});

test("read and count own writes", async () => {
    const { database } = await open();

    // write through the transaction and read the inbox with its writes
    const transaction = await Transaction.open(database);
    const first = present(await transaction.read(task).findFirst({ where: { id: "a" } }), "task a");
    await transaction.write({
        table: task,
        before: first,
        after: { id: "a", scope: "archive", priority: 1 },
    });
    await transaction.write({
        table: task,
        before: null,
        after: { id: "d", scope: "inbox", priority: 9 },
    });
    const inbox = await transaction
        .read(task)
        .findMany({ where: { scope: "inbox" }, orderBy: { priority: "desc" }, limit: 2 });
    const archived = await transaction.count(task, { scope: "archive" });

    // commit with a record written once beside the changes
    transaction.record(async (recording) => {
        await recording.insert(task).values({ id: "r", scope: "records", priority: 0 });
    });
    await transaction.commit();
    expect({
        inbox: inbox.map((row) => row.id),
        archived,
        committed: (await tasks(database)).map((row) => [row.id, row.scope]),
    }).toEqual({
        inbox: ["d", "b"],
        archived: 2,
        committed: [
            ["a", "archive"],
            ["b", "inbox"],
            ["c", "archive"],
            ["d", "inbox"],
            ["r", "records"],
        ],
    });
});

test("show logged columns only", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const storage = await TestDatabase.create([token], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await storage.database.transaction((transaction) =>
        transaction.insert(token).values({ id: "a", scope: "inbox", secret: "first" }).execute(),
    );

    // write a second token, then read both as images and through the view
    const transaction = await Transaction.open(storage.database);
    await transaction.write({
        table: token,
        before: null,
        after: { id: "b", scope: "inbox", secret: "second" },
    });
    const seen = {
        image: await transaction
            .view()
            .read(token)
            .findFirst({ where: { id: "a" } }),
        images: await transaction
            .view()
            .read(token)
            .findMany({ where: { scope: "inbox" }, orderBy: { id: "asc" } }),
        view: await transaction
            .view()
            .read(token)
            .findMany({ where: { scope: "inbox" } }),
    };

    expect(seen).toEqual({
        image: { id: "a", scope: "inbox" },
        images: [
            { id: "a", scope: "inbox" },
            { id: "b", scope: "inbox" },
        ],
        view: [
            { id: "a", scope: "inbox" },
            { id: "b", scope: "inbox" },
        ],
    });
});

test("drop a failed step's writes", async () => {
    const { database } = await open();

    // write once, then fail a step that writes and records
    const transaction = await Transaction.open(database);
    await transaction.write({
        table: task,
        before: null,
        after: { id: "d", scope: "inbox", priority: 4 },
    });
    const failed = await transaction
        .savepoint(async () => {
            await transaction.write({
                table: task,
                before: null,
                after: { id: "e", scope: "inbox", priority: 5 },
            });
            transaction.record(async (recording) => {
                await recording.insert(task).values({ id: "r", scope: "records", priority: 0 });
            });
            throw new Error("refused");
        })
        .catch((error: unknown) => (error instanceof Error ? error.message : "unknown"));
    await transaction.commit();

    expect({ failed, committed: (await tasks(database)).map((row) => row.id) }).toEqual({
        failed: "refused",
        committed: ["a", "b", "c", "d"],
    });
});

test("commit the last record per key", async () => {
    const { database } = await open();

    // record a key twice, then a third time in a failed step
    const transaction = await Transaction.open(database);
    transaction.record(insertRecord("first"), "key");
    transaction.record(insertRecord("second"), "key");
    transaction.record(insertRecord("other"));
    await transaction
        .savepoint(async () => {
            transaction.record(insertRecord("dropped"), "key");
            throw new Error("refused");
        })
        .catch(() => undefined);
    await transaction.commit();

    // keep the second record of the key and the record without one
    const recorded = (await tasks(database)).filter((row) => row.scope === "records");
    expect(recorded.map((row) => row.id).toSorted()).toEqual(["other", "second"]);
});

test("prepare and confirm participants", async () => {
    const { database } = await open();
    const calls: string[] = [];

    // enlist a participant writing a row, and another under the same key
    const transaction = await Transaction.open(database);
    await transaction.write({
        table: task,
        before: null,
        after: { id: "d", scope: "steps", priority: 1 },
    });
    transaction.enlist("names", {
        prepare: async () => {
            calls.push(`prepare ${transaction.changes.writes([task])}`);
            await transaction.write({
                table: task,
                before: null,
                after: { id: "e", scope: "steps", priority: 2 },
            });
        },
        confirm: async () => void calls.push("confirm"),
        cancel: async () => void calls.push("cancel"),
    });
    transaction.enlist("names", {
        prepare: async () => void calls.push("second"),
        confirm: async () => void calls.push("second"),
        cancel: async () => void calls.push("second"),
    });
    await transaction.commit();

    // prepare the first participant alone after the transaction's write, and commit both rows
    const written = (await tasks(database)).filter((row) => row.scope === "steps");
    expect({ calls, written: written.map((row) => row.id).toSorted() }).toEqual({
        calls: ["prepare 1", "confirm"],
        written: ["d", "e"],
    });
});

test("cancel prepared participants", async () => {
    const { database } = await open();
    const calls: string[] = [];

    // enlist a participant, then one refusing the commit
    const transaction = await Transaction.open(database);
    await transaction.write({
        table: task,
        before: null,
        after: { id: "d", scope: "steps", priority: 1 },
    });
    transaction.enlist("names", {
        prepare: async () => void calls.push("prepare"),
        confirm: async () => void calls.push("confirm"),
        cancel: async () => void calls.push("cancel"),
    });
    transaction.enlist("refusal", {
        prepare: async () => {
            throw new TypeError("name taken");
        },
        confirm: async () => void calls.push("refusal"),
        cancel: async () => void calls.push("refusal"),
    });
    const committing: unknown = await transaction.commit().catch((error: unknown) => error);

    // pass the refusal on, cancel the first participant alone, and write no row
    const written = (await tasks(database)).filter((row) => row.scope === "steps");
    expect({ committing, calls, written }).toEqual({
        committing: new TypeError("name taken"),
        calls: ["prepare", "cancel"],
        written: [],
    });
});

test("refuse duplicate unique keys", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const storage = await TestDatabase.create([label], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await database.transaction((transaction) =>
        transaction
            .insert(label)
            .values([
                { id: "a", scope: "board", folder: null, name: "red", archivedAt: null },
                { id: "b", scope: "board", folder: null, name: "blue", archivedAt: 1 },
            ])
            .execute(),
    );

    // write labels clashing with committed, written and key values, and ones outside the key
    const transaction = await Transaction.open(database);
    const write = (row: { id: string; folder: string | null; name: string }) =>
        transaction
            .write({
                table: label,
                before: null,
                after: { ...row, scope: "board", archivedAt: null },
            })
            .then(() => "written");
    const written = [
        await refusal(write({ id: "c", folder: null, name: "red" })),
        await write({ id: "d", folder: null, name: "blue" }),
        await refusal(write({ id: "e", folder: null, name: "blue" })),
        await refusal(write({ id: "d", folder: "inbox", name: "green" })),
        await write({ id: "f", folder: "inbox", name: "red" }),
    ];

    // write a batch whose rows clash, then one moving a key from one row to another
    const row = (id: string, name: string) => ({
        table: label,
        before: null,
        after: { id, scope: "board", folder: "done", name, archivedAt: null },
    });
    const batches = [
        await refusal(transaction.write(row("g", "pink"), row("h", "pink")).then(() => "written")),
        await transaction
            .write(
                {
                    table: label,
                    before: {
                        id: "d",
                        scope: "board",
                        folder: null,
                        name: "blue",
                        archivedAt: null,
                    },
                    after: {
                        id: "d",
                        scope: "board",
                        folder: null,
                        name: "teal",
                        archivedAt: null,
                    },
                },
                { ...row("i", "blue"), after: { ...row("i", "blue").after, folder: null } },
            )
            .then(() => "written"),
    ];
    await transaction.commit();

    // refuse a primary key already committed at commit
    const committedDuplicate = await refusal(
        database.commit((next) =>
            next.write({
                table: label,
                before: null,
                after: {
                    id: "a",
                    scope: "board",
                    folder: "inbox",
                    name: "green",
                    archivedAt: null,
                },
            }),
        ),
    );

    // write outside every key
    expect({
        written,
        batches,
        committedDuplicate,
        committed: (await database.select().from(label).orderBy(asc(label.id))).map((each) => [
            each.id,
            each.name,
        ]),
    }).toEqual({
        batches: [
            ["CONFLICT", "ROW_EXISTS", "a record with the same unique key already exists"],
            "written",
        ],
        written: [
            ["CONFLICT", "ROW_EXISTS", "a record with the same unique key already exists"],
            "written",
            ["CONFLICT", "ROW_EXISTS", "a record with the same unique key already exists"],
            ["CONFLICT", "ROW_EXISTS", "a record with the same unique key already exists"],
            "written",
        ],
        committedDuplicate: [
            "CONFLICT",
            "ROW_EXISTS",
            "a record with the same unique key already exists",
        ],
        committed: [
            ["a", "red"],
            ["b", "blue"],
            ["d", "teal"],
            ["f", "red"],
            ["i", "blue"],
        ],
    });
});

/** Open a database with a label for each letter, by it and of its name. */
async function openLabels(letters: readonly string[]) {
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([label], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const stored = letters.map((letter) => labelOf(letter, letter));
    await database.transaction((transaction) => transaction.insert(label).values(stored).execute());

    return { database };
}

/** Rename the label of a letter. */
function renameLabel(id: string, name: string) {
    return { table: label, before: labelOf(id, id), after: labelOf(id, name) };
}

/** Write a label on a board by its key and name. */
function labelOf(id: string, name: string) {
    return { id, scope: "board", folder: null, name, archivedAt: null };
}

test("swap unique keys", async () => {
    // store a label for each letter
    const { database } = await openLabels(["a", "b", "c", "d", "e"]);

    // swap a and b, give c the name of d which leaves the key, and e's name to a new label
    await database.commit((next) =>
        next.write(
            renameLabel("a", "b"),
            renameLabel("b", "a"),
            renameLabel("c", "d"),
            {
                table: label,
                before: labelOf("d", "d"),
                after: { ...labelOf("d", "d"), archivedAt: 1 },
            },
            { table: label, before: null, after: labelOf("f", "e") },
            { table: label, before: labelOf("e", "e"), after: null },
        ),
    );

    expect(await database.select().from(label).orderBy(asc(label.id))).toEqual([
        labelOf("a", "b"),
        labelOf("b", "a"),
        labelOf("c", "d"),
        { ...labelOf("d", "d"), archivedAt: 1 },
        labelOf("f", "e"),
    ]);
});

test("skip writes of used unique keys", async () => {
    // store a label for each letter
    const { database } = await openLabels(["a", "b", "c", "d", "e"]);

    // rename a to the name b frees, swap c and d, and create one of a used name, id and neither
    const transaction = await Transaction.open(database);
    const changes = [
        renameLabel("a", "b"),
        renameLabel("b", "free"),
        renameLabel("c", "d"),
        renameLabel("d", "c"),
        { table: label, before: null, after: labelOf("f", "e") },
        { table: label, before: null, after: labelOf("e", "new") },
        { table: label, before: null, after: labelOf("g", "a") },
    ];
    const conflicts = new Set(await transaction.conflicts(label, changes));
    await transaction.write(...changes.filter((change) => !conflicts.has(change)));
    await transaction.commit();

    // write those without a conflict
    expect(await database.select().from(label).orderBy(asc(label.id))).toEqual([
        labelOf("a", "b"),
        labelOf("b", "free"),
        labelOf("c", "d"),
        labelOf("d", "c"),
        labelOf("e", "e"),
        labelOf("g", "a"),
    ]);
});

test("rehearse writes", async () => {
    const { database } = await open();

    // write once, then rehearse a change of that row and of another
    const transaction = await Transaction.open(database);
    await transaction.write({
        table: task,
        before: null,
        after: { id: "d", scope: "inbox", priority: 4 },
    });
    const first = present(await transaction.read(task).findFirst({ where: { id: "a" } }), "task a");
    const rehearsed = await transaction.rehearse(async () => {
        await transaction.write({
            table: task,
            before: first,
            after: { id: "a", scope: "inbox", priority: 7 },
        });
        await transaction.write({
            table: task,
            before: { id: "d", scope: "inbox", priority: 4 },
            after: { id: "d", scope: "inbox", priority: 8 },
        });

        return (await transaction.read(task).findMany({ where: { scope: "inbox" } })).length;
    });
    await transaction.commit();

    // see the rehearsal's rows inside it, and commit only the writes before it
    expect({
        value: rehearsed.value,
        changes: rehearsed.changes.map((change) => [
            change.before?.["id"] ?? null,
            change.after?.["priority"] ?? null,
        ]),
        committed: (await tasks(database)).map((row) => [row.id, row.priority]),
    }).toEqual({
        value: 3,
        changes: [
            [null, 8],
            ["a", 7],
        ],
        committed: [
            ["a", 1],
            ["b", 2],
            ["c", 3],
            ["d", 4],
        ],
    });
});

test("compare unique JSON keys", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const storage = await TestDatabase.create([bookmark], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const transaction = await Transaction.open(storage.database);

    // bookmark a place, then the same place again and another
    const write = (id: string, place: { x: number; y: number }) =>
        transaction
            .write({
                table: bookmark,
                before: null,
                after: { id, scope: "board", person: "ada", place },
            })
            .then(() => "written");
    expect([
        await write("a", { x: 1, y: 2 }),
        await refusal(write("b", { x: 1, y: 2 })),
        await write("c", { x: 2, y: 1 }),
    ]).toEqual([
        "written",
        ["CONFLICT", "ROW_EXISTS", "a record with the same unique key already exists"],
        "written",
    ]);
});

test("compare JSON in any key order", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    // store a bookmarked place as the database stores its JSON
    const storage = await TestDatabase.create([bookmark], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await storage.database.transaction((transaction) =>
        transaction
            .insert(bookmark)
            .values({
                id: "a",
                scope: "board",
                person: "ada",
                place: { x: 1, y: 2 },
            })
            .execute(),
    );

    // bookmark the same place with its keys in the other order
    const transaction = await Transaction.open(storage.database);
    const written = transaction.write({
        table: bookmark,
        before: null,
        after: { id: "b", scope: "board", person: "ada", place: { y: 2, x: 1 } },
    });

    expect(await refusal(written)).toEqual([
        "CONFLICT",
        "ROW_EXISTS",
        "a record with the same unique key already exists",
    ]);
});

test("refuse keys taken after base", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const storage = await TestDatabase.create([label], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;

    // start a transaction, then let another commit take the label's name
    const late = await Transaction.open(database);
    await database.commit(async (transaction) => {
        await transaction.write({
            table: label,
            before: null,
            after: { id: "a", scope: "board", folder: null, name: "urgent", archivedAt: null },
        });
    });

    // refuse the late transaction's name as a lost race, then plainly in a run after the commit
    const write = (transaction: Transaction) =>
        transaction.write({
            table: label,
            before: null,
            after: { id: "b", scope: "board", folder: null, name: "urgent", archivedAt: null },
        });
    expect([
        await refusal(write(late)),
        await refusal(database.commit((transaction) => write(transaction))),
    ]).toEqual([
        [
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot commit the transaction: another commit changed what it read in 'commit_label'",
        ],
        ["CONFLICT", "ROW_EXISTS", "a record with the same unique key already exists"],
    ]);
});

test("refuse keys taken at commit", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const storage = await TestDatabase.create([label], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;

    // check the name free in a transaction, then let another commit take it
    const name = (id: string) => ({
        table: label,
        before: null,
        after: { id, scope: "board", folder: null, name: "urgent", archivedAt: null },
    });
    const late = await Transaction.open(database);
    await late.write(name("b"));
    await database.commit((transaction) => transaction.write(name("a")));

    // refuse the commit's failed insert as a lost race, a run repeating it
    expect(await refusal(late.commit())).toEqual([
        "CONFLICT",
        "UPDATE_CONFLICT",
        "cannot commit the transaction: another commit changed what it read in 'commit_label'",
    ]);
});

test("refuse keys taken by updates", async () => {
    // archive a label holding the name, so the name is free
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create([label], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.commit((transaction) =>
        transaction.write({ table: label, before: null, after: urgent("a", 1) }),
    );

    // check the name free in a transaction, then let another commit restore the archived label
    const late = await Transaction.open(database);
    await late.write({ table: label, before: null, after: urgent("b", null) });
    await database.commit((transaction) =>
        transaction.write({ table: label, before: urgent("a", 1), after: urgent("a", null) }),
    );

    // refuse the commit's failed insert as a lost race, as the restore moved a row into the key
    expect(await refusal(late.commit())).toEqual([
        "CONFLICT",
        "UPDATE_CONFLICT",
        "cannot commit the transaction: another commit changed what it read in 'commit_label'",
    ]);
});

test("commit unrelated rewrites", async () => {
    const { database } = await open();

    // read and rewrite one task, then let another commit add a task in another folder
    const transaction = await Transaction.open(database);
    const first = present(await transaction.read(task).findFirst({ where: { id: "a" } }), "task a");
    await transaction.write({ table: task, before: first, after: { ...first, priority: 7 } });
    await database.commit((other) =>
        other.write({
            table: task,
            before: null,
            after: { id: "d", scope: "archive", priority: 4 },
        }),
    );

    // commit the rewrite, its own log entries past the commit's position touching no read
    await transaction.commit();
    expect(await tasks(database)).toEqual([
        { id: "a", scope: "inbox", priority: 7 },
        { id: "b", scope: "inbox", priority: 2 },
        { id: "c", scope: "archive", priority: 3 },
        { id: "d", scope: "archive", priority: 4 },
    ]);
});

/** Entries with slugs unique across them, optional details and a count. */
const entry = defineTable(
    "commit_entry",
    {
        /** The entry's key. */
        id: text("id").primaryKey(),
        /** The board the entry lives in. */
        scope: text("scope").notNull(),
        /** The slug, unique among entries. */
        slug: text("slug").notNull(),
        /** The details, absent for none. */
        details: json("details", schema.object({ note: schema.string() })),
        /** How often the entry was seen. */
        seen: integer("seen").notNull(),
    },
    { log: {}, constraints: (row) => [unique("commit_entry_slug").on(row.slug)] },
);

/** Build an entry's row on the board, with a note in its details when given. */
function entryRow(id: string, slug: string, seen: number, note?: string) {
    return { id, scope: "board", slug, details: note === undefined ? null : { note }, seen };
}

test("batch inserts updates and deletes", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const storage = await TestDatabase.create([entry], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const commit = async (write: (changes: ChangeSet) => void) => {
        const changes = new ChangeSet();
        write(changes);
        const before = await Recording.read(simulation.telemetry);
        await changes.commit(
            database,
            await database.log.position(),
            new ReadSet(),
            async () => {},
        );

        return (await Recording.read(simulation.telemetry)).since(before).queries();
    };

    // listen, then commit once, as each database's first logged commit also looks at the log's compaction
    await database.log.listening();
    await database.transaction((transaction) =>
        transaction
            .insert(entry)
            .values(entryRow("warm", "warm", 0))
            .execute(),
    );
    await database.transaction((transaction) =>
        transaction.delete(entry).where(eq(entry.id, "warm")).execute(),
    );

    // insert four entries, then update them, one clearing its details beside the count
    const written = [
        entryRow("a", "x", 0, "first"),
        entryRow("b", "y", 0),
        entryRow("c", "z", 0),
        entryRow("d", "q", 0),
    ];
    const inserting = await commit((changes) => {
        for (const after of written) {
            changes.write({ table: entry, before: null, after });
        }
    });
    const updating = await commit((changes) => {
        for (const before of written) {
            changes.write({
                table: entry,
                before,
                after: { ...before, seen: 1, details: null },
            });
        }
    });

    // shift the slugs along a chain in write order, then delete two entries
    const seen = (id: string, slug: string) => entryRow(id, slug, 1);
    await commit((changes) => {
        changes.write({ table: entry, before: seen("c", "z"), after: seen("c", "w") });
        changes.write({ table: entry, before: seen("b", "y"), after: seen("b", "z") });
        changes.write({ table: entry, before: seen("a", "x"), after: seen("a", "y") });
    });
    const deleting = await commit((changes) => {
        changes.write({ table: entry, before: seen("a", "y"), after: null });
        changes.write({ table: entry, before: seen("d", "q"), after: null });
    });

    // write the slugs and nulls, one statement per group of rows
    const statements = {
        inserting: {
            "queries{INSERT:destack__db__commit_entry}": 1,
            "queries{SELECT:__destack_log_epoch}": 1,
            "queries{TRANSACTION}": 1,
        },
        updating: {
            "queries{TRANSACTION}": 1,
            "queries{UPDATE:destack__db__commit_entry}": 2,
        },
        deleting: {
            "queries{DELETE:destack__db__commit_entry}": 1,
            "queries{TRANSACTION}": 1,
        },
    };
    const rows = await database.select().from(entry).orderBy(asc(entry.id));
    const cleared = await database.all(
        sql`SELECT count(*) AS count FROM ${entry} WHERE ${entry.details} IS NULL`,
    );
    expect({
        rows: rows.map((each) => [each.id, each.slug, each.seen, each.details]),
        cleared: Number(cleared[0]?.["count"]),
        statements: { inserting, updating, deleting },
    }).toEqual({
        rows: [
            ["b", "z", 1, null],
            ["c", "w", 1, null],
        ],
        cleared: 2,
        statements,
    });
});

test("commit more rows than one statement binds", async () => {
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create([task], { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;

    // insert a row more than PostgreSQL's 65,535 values fill, three values a row
    const inserts = Array.from({ length: 21_846 }, (_, index) => ({
        table: task,
        before: null,
        after: { id: `task-${index}`, scope: TEST_SCOPE, priority: index },
    }));
    await database.commit((transaction) => transaction.write(...inserts));

    const counted = await database.values(sql`SELECT CAST(count(*) AS text) FROM ${task}`);
    expect(counted).toEqual([["21846"]]);
});

test("read committed rows once", async () => {
    const { database, simulation } = await open();

    // read one task twice, write it, then read it again
    const transaction = await Transaction.open(database);
    const before = await Recording.read(simulation.telemetry);
    const first = present(await transaction.read(task).findFirst({ where: { id: "a" } }), "task a");
    const second = await transaction.read(task).findFirst({ where: { id: "a" } });
    const reads = (await Recording.read(simulation.telemetry))
        .since(before)
        .count(TestDatabase.statements(database));
    const written = { id: "a", scope: "inbox", priority: 7 };
    await transaction.write({ table: task, before: first, after: written });
    const third = await transaction.read(task).findFirst({ where: { id: "a" } });

    // spend one statement on the first read alone, the write showing over it
    expect({ reads, first, second, third }).toEqual({
        reads: 1,
        first: { id: "a", scope: "inbox", priority: 1 },
        second: { id: "a", scope: "inbox", priority: 1 },
        third: written,
    });
});

test("answer keyed reads from writes", async () => {
    const { database, simulation } = await open();

    // write one task and rewrite another, then read them by key, and with a committed one
    const transaction = await Transaction.open(database);
    const created = { id: "d", scope: "inbox", priority: 4 };
    const rewritten = { id: "a", scope: "inbox", priority: 7 };
    await transaction.write(
        { table: task, before: null, after: created },
        { table: task, before: { id: "a", scope: "inbox", priority: 1 }, after: rewritten },
    );
    const view = transaction.view();
    const before = await Recording.read(simulation.telemetry);
    const written = await view.select(task, ["id"], [["d"], ["a"]]);
    const single = await view.read(task).findFirst({ where: { id: "d" } });
    const scanned = await view.read(task).findMany({ where: { id: { in: ["d", "a"] } } });
    const answered = (await Recording.read(simulation.telemetry))
        .since(before)
        .count(TestDatabase.statements(database));
    const mixed = await view.select(task, ["id"], [["d"], ["b"]]);

    // spend no statement on the written keys alone, one on a key the writes lack
    expect({
        answered,
        written: written.toSorted((left, right) => left.id.localeCompare(right.id)),
        single,
        scanned: scanned.toSorted((left, right) => left.id.localeCompare(right.id)),
        mixed: mixed.toSorted((left, right) => left.id.localeCompare(right.id)),
        read: (await Recording.read(simulation.telemetry))
            .since(before)
            .count(TestDatabase.statements(database)),
    }).toEqual({
        answered: 0,
        written: [rewritten, created],
        single: created,
        scanned: [rewritten, created],
        mixed: [{ id: "b", scope: "inbox", priority: 2 }, created],
        read: 1,
    });
});

test("read a transaction's committed rows once", async () => {
    const { database, simulation } = await open();

    // read a task by key, then two tasks by keys, through the views and the reads of a committing transaction
    const transaction = await Transaction.open(database);
    const before = await Recording.read(simulation.telemetry);
    const single = await transaction
        .view()
        .read(task)
        .findFirst({ where: { id: "a" } });
    const scanned = await transaction
        .view()
        .read(task)
        .findMany({ where: { id: { in: ["a", "b"] } } });
    const read = await transaction.read(task).findFirst({ where: { id: "b" } });
    const reads = (await Recording.read(simulation.telemetry))
        .since(before)
        .count(TestDatabase.statements(database));

    // read the first task in a reading transaction, change it in another commit, then read it again in both
    const reading = Transaction.reading(database);
    const first = await reading.read(task).findFirst({ where: { id: "a" } });
    await database.transaction((connection) =>
        connection.update(task).set({ priority: 7 }).where(eq(task.id, "a")).execute(),
    );
    const again = await transaction
        .view()
        .read(task)
        .findFirst({ where: { id: "a" } });
    const fresh = await reading.read(task).findFirst({ where: { id: "a" } });

    // write a task, and refuse the commit, which read the changed task
    await transaction.write({
        table: task,
        before: null,
        after: { id: "z", scope: "archive", priority: 0 },
    });

    // spend one statement per committed row, keep the first read, check it at commit, and read afresh when reading
    expect({
        reads,
        single,
        scanned: scanned.toSorted((left, right) => left.id.localeCompare(right.id)),
        read,
        again,
        first,
        fresh,
        commit: await refusal(transaction.commit()),
    }).toEqual({
        reads: 2,
        single: { id: "a", scope: "inbox", priority: 1 },
        scanned: [
            { id: "a", scope: "inbox", priority: 1 },
            { id: "b", scope: "inbox", priority: 2 },
        ],
        read: { id: "b", scope: "inbox", priority: 2 },
        again: { id: "a", scope: "inbox", priority: 1 },
        first: { id: "a", scope: "inbox", priority: 1 },
        fresh: { id: "a", scope: "inbox", priority: 7 },
        commit: [
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot commit the transaction: another commit changed what it read in 'commit_task'",
        ],
    });
});

test("read writer identities", async () => {
    const { database, base } = await open();

    // write in two transactions with one rollback between
    const write = (id: string) =>
        database.transaction(async (writing) => {
            await writing.insert(task).values({ id, scope: "inbox", priority: 4 });
        });
    await write("d");
    const refused = await database
        .transaction(async (writing) => {
            await writing.insert(task).values({ id: "e", scope: "inbox", priority: 5 });
            throw new TypeError("roll back");
        })
        .catch((error: unknown) => error);
    await write("f");

    // give each change the id of its own transaction's begin entry
    expect({ refused, entries: await identities(database, base.sequence) }).toEqual({
        refused: new TypeError("roll back"),
        entries: [
            { begin: base.sequence + 1, transaction: String(base.sequence + 1) },
            { begin: base.sequence + 4, transaction: String(base.sequence + 4) },
        ],
    });
});

test("stamp only writers", async () => {
    const { database, base } = await open();
    const changes = async () =>
        (await database.all(sql`SELECT total_changes() AS changes`))[0]?.["changes"];

    // read in a transaction, with SQLite's change count around it and PostgreSQL's id in it
    const before = TestDatabase.target() === "sqlite" ? await changes() : undefined;
    const assigned = await database.transaction(async (transaction) => {
        await transaction.select().from(task);
        const [row] =
            TestDatabase.target() === "postgresql"
                ? await transaction.all(sql`SELECT pg_current_xact_id_if_assigned() AS id`)
                : [{ id: null }];

        return row?.["id"];
    });
    const after = TestDatabase.target() === "sqlite" ? await changes() : undefined;

    // write in another
    await database.transaction(async (transaction) => {
        await transaction.insert(task).values({ id: "g", scope: "inbox", priority: 6 });
    });

    // number only the writer's entry by its begin
    expect({
        assigned,
        isUnchanged: after === before,
        entries: await identities(database, base.sequence),
    }).toEqual({
        assigned: null,
        isUnchanged: true,
        entries: [{ begin: base.sequence + 1, transaction: String(base.sequence + 1) }],
    });
});

test("restamp after rollback", async () => {
    const { database, base } = await open();

    // write in a savepoint that rolls back, then write again in the same transaction
    await database.transaction(async (transaction) => {
        await transaction
            .transaction(async (savepoint) => {
                await savepoint.insert(task).values({ id: "h", scope: "inbox", priority: 7 });
                throw new TypeError("roll back");
            })
            .catch(() => undefined);
        await transaction.insert(task).values({ id: "i", scope: "inbox", priority: 8 });
    });

    // log the second write under the transaction's begin entry
    expect(await identities(database, base.sequence)).toEqual([
        { begin: base.sequence + 1, transaction: String(base.sequence + 1) },
    ]);
});

test("stamp interleaved writers", async () => {
    // count SQLite's changes per statement, which only SQLite reports
    const { database } = await open({ dialect: "sqlite" });
    const changes = async () =>
        Number((await database.all(sql`SELECT total_changes() AS changes`))[0]?.["changes"]);

    // interleave writing transactions of two rows with reading ones
    const before = await changes();
    const base = (await database.log.position()).sequence;
    await Promise.all(
        Array.from({ length: STRESS_TRANSACTIONS }, async (_, index) => {
            await database.transaction(async (transaction) => {
                await transaction.select().from(task).where(eq(task.id, "a"));
            });
            await database.transaction(async (transaction) => {
                await transaction.insert(task).values([
                    { id: `stress-${index}-1`, scope: "stress", priority: index },
                    { id: `stress-${index}-2`, scope: "stress", priority: index },
                ]);
            });
        }),
    );
    const written = (await changes()) - before;

    // group the log's new entries by their transaction
    const entries = await database.all(
        sql`SELECT "transaction" AS id FROM ${sql.relation(LOG)} WHERE sequence > ${base} AND kind = 'change'`,
    );
    const sizes = new Map<unknown, number>();
    for (const row of entries) {
        sizes.set(row["id"], (sizes.get(row["id"]) ?? 0) + 1);
    }

    // change six rows per writer and none per reader
    expect({ written, writers: sizes.size, sizes: new Set(sizes.values()) }).toEqual({
        written: STRESS_TRANSACTIONS * 6,
        writers: STRESS_TRANSACTIONS,
        sizes: new Set([2]),
    });
});

/** Units with one predefined row. */
const unit = defineTable(
    "unit",
    { id: text("id").primaryKey(), name: text("name").notNull() },
    { predefined: [{ id: "metre", name: "Metre" }] },
);

test("refuse predefined rows", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const storage = await TestDatabase.create([unit], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;

    // refuse changing the predefined row, and insert another
    const write = (after: { readonly id: string; readonly name: string }) =>
        database.commit((transaction) => transaction.write({ table: unit, before: null, after }));
    const refused = await refusal(write({ id: "metre", name: "Meter" }));
    await write({ id: "foot", name: "Foot" });
    expect({
        refused,
        rows: await database.select().from(unit).orderBy(asc(unit.id)),
    }).toEqual({
        refused: [
            "BAD_REQUEST",
            "RECORD_INVALID",
            `predefined row '["${unit[TABLE].sqlName}","metre"]' of 'unit' is invalid: cannot be written`,
        ],
        rows: [
            { id: "foot", name: "Foot" },
            { id: "metre", name: "Metre" },
        ],
    });
});

test("reread after compaction", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    // store a compacted member and a role in history
    const storage = await TestDatabase.create([member, role], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const compact = () => database.log.compact(world.clock.now() + 1000, world.clock.now());
    const members = async () =>
        (await Transaction.reading(database).view().read(member).findMany({}))
            .map((row) => row.id)
            .toSorted();
    await database.transaction((transaction) =>
        transaction.insert(member).values({ id: "ada", scope: "s", role: "owner" }).execute(),
    );
    await compact();
    await database.transaction((transaction) =>
        transaction.insert(role).values({ id: "owner", scope: "s" }).execute(),
    );
    const before = await members();

    // add a member and compact its entry away
    await database.transaction((transaction) =>
        transaction.insert(member).values({ id: "bob", scope: "s", role: "reader" }).execute(),
    );
    await compact();

    // see the added member past the compaction
    expect({ before, after: await members() }).toEqual({
        before: ["ada"],
        after: ["ada", "bob"],
    });
});

test("reread migrated predefined rows", async () => {
    // cache a read of the predefined unit, migrating at one frozen millisecond
    const before = unitTable("Metre");
    const environment = testSimulation().environment("store");
    const storage = await TestDatabase.create([before], { environment });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate([before], { scope: TEST_SCOPE });
    const names = async () =>
        (await Transaction.reading(database).view().read(before).findMany({})).map(
            (row) => row.name,
        );
    const cached = await names();

    // rename the predefined unit through two migrations in one millisecond, reading after each
    const applied = async () =>
        (await database.all(sql`SELECT applied_at FROM ${sql.relation(STATE)}`)).map((row) =>
            Number(row["applied_at"]),
        );
    const versions = [await applied()];
    await database.migrate([unitTable("Meter")], { scope: TEST_SCOPE });
    const renamed = await names();
    versions.push(await applied());
    await database.migrate([unitTable("Metre")], { scope: TEST_SCOPE });
    versions.push(await applied());

    // see each rename past the cached read, as every apply moves the table's version
    expect({
        cached,
        renamed,
        restored: await names(),
        moves: versions
            .slice(1)
            .map((version, index) => nth(version, 0) - nth(nth(versions, index), 0)),
    }).toEqual({ cached: ["Metre"], renamed: ["Meter"], restored: ["Metre"], moves: [1, 1] });
});

test("see members before cached reads", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    // commit members one at a time into four scopes, counting each scope's commits finished
    const storage = await TestDatabase.create([member], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const finished = [0, 0, 0, 0];
    const scopeOf = (index: number) => index % finished.length;
    const write = async (index: number) => {
        const scope = scopeOf(index);
        await database.transaction((transaction) =>
            transaction
                .insert(member)
                .values({
                    id: `m${String(index)}`,
                    scope: `s${String(scope)}`,
                    role: "reader",
                })
                .execute(),
        );
        finished[scope] = nth(finished, scope) + 1;
    };

    // read the scope each commit writes beside the commit
    const read = async (scope: number) => {
        const before = nth(finished, scope);
        const rows = await Transaction.reading(database)
            .view()
            .read(member)
            .findMany({ where: { scope: `s${String(scope)}` } });

        return rows.length >= before;
    };
    const reads: boolean[] = [];
    for (let index = 0; index < STRESS_MEMBERS; index++) {
        const [isCurrent] = await Promise.all([read(scopeOf(index)), write(index)]);
        reads.push(isCurrent);
    }

    // see at least every finished commit in every read, and every member at the end
    expect({
        stale: reads.filter((isCurrent) => !isCurrent).length,
        members: (await database.select().from(member)).length,
    }).toEqual({ stale: 0, members: STRESS_MEMBERS });
});

test("reread after a failed read", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    // fail a read before the tables and the log exist
    const storage = await TestDatabase.create([member], { environment: world });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const transaction = Transaction.reading(database);
    const members = () => transaction.view().read(member).findMany({});
    const failed = await members().then(
        () => "read",
        () => "failed",
    );

    // read through the same transaction once migrated
    await database.migrate([member], { scope: TEST_SCOPE });
    await database.transaction(
        async (writing) =>
            await writing.insert(member).values({ id: "ada", scope: "s", role: "owner" }),
    );
    expect({ failed, read: (await members()).map((row) => row.id) }).toEqual({
        failed: "failed",
        read: ["ada"],
    });
});

test("attribute to the actor", async () => {
    // write a member as ada through an agent
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([member], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const actor = { subject: "ada", actors: ["agent"] };
    await database.transaction(async (transaction) => {
        await transaction.insert(member).values({ id: "ada", scope: "s", role: "owner" }).execute();
        transaction.log.attribute(actor, []);
    });
    const written = await lastTransaction(database);

    // read the actor back, then compact the change away with it
    const before = await database.log.actors([written]);
    await database.log.compact(world.clock.now() + 1000, world.clock.now());
    const after = await database.log.actors([written]);
    expect([before.get(written), after.size]).toEqual([actor, 0]);
});

test("record each transaction's watermarks", async () => {
    // write two members, one by a replica
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([member], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const shared = { scope: "u", log: "l", epoch: "e", sequence: 3 };
    const other = { scope: "v", log: "m", epoch: "e", sequence: 7 };
    const write = (id: string, actor: JsonValue | null, after: readonly Watermark[]) =>
        database.transaction(async (transaction) => {
            await transaction.insert(member).values({ id, scope: "s", role: "owner" }).execute();
            transaction.log.attribute(actor, after);
        });
    await write("ada", { subject: "ada" }, [shared]);
    const first = await lastTransaction(database);
    await write("bob", null, [shared, other]);
    const second = await lastTransaction(database);

    // read each watermark once, each transaction entry, and one actor
    const after = await database.log.after([first, second]);
    const transactions = await database.log.transactions([first, second]);
    const actors = await database.log.actors([first, second]);
    expect({
        after,
        transactions: [...transactions.entries()].map(([id, recorded]) => [id, recorded.after]),
        actors: [...actors.keys()],
    }).toEqual({
        after: [shared, other],
        transactions: [
            [first, [shared]],
            [second, [shared, other]],
        ],
        actors: [first],
    });
});

test("record and read a request's results and steps", async () => {
    // record two requests' results
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([member], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.transaction(async (transaction) => {
        await transaction.insert(member).values({ id: "ada", scope: "s", role: "owner" }).execute();
        transaction.log.record({
            caller: "ada",
            request: "first",
            results: [{ id: "ada" }],
            steps: [{ name: "join" }],
        });
    });
    const written = (await database.log.position()).sequence;
    await database.transaction(async (transaction) => {
        transaction.log.record({ caller: "ada", request: "second", results: [], steps: [] });
    });
    await database.transaction(async (transaction) => {
        transaction.log.record({
            caller: "ada",
            request: "secret",
            results: [{ token: "hunter2" }],
            steps: [{ token: "hunter2" }],
            isSecret: true,
        });
    });

    // read each request's results
    expect({
        isCommitted: (await database.log.position()).sequence > written,
        first: await database.log.request("ada", "first"),
        second: await database.log.request("ada", "second"),
        secret: await database.log.request("ada", "secret"),
        other: await database.log.request("bob", "first"),
    }).toEqual({
        isCommitted: true,
        first: { results: [{ id: "ada" }], steps: [{ name: "join" }] },
        second: { results: [], steps: [] },
        secret: { results: [{ token: "hunter2" }], steps: [{ token: "hunter2" }] },
        other: undefined,
    });

    // store the secret ones encrypted
    const stored = await database.all(
        sql`SELECT results, steps FROM ${sql.relation(LOG)} WHERE request = 'secret'`,
    );
    expect([stored.length, JSON.stringify(stored).includes("hunter2")]).toEqual([1, false]);
});

test("refuse a request recorded twice", async () => {
    // record the same request twice
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([member], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const record = () =>
        database.transaction(async (transaction) => {
            transaction.log.record({ caller: "ada", request: "first", results: [], steps: [] });
        });
    await record();

    // refuse the second as a duplicate key
    expect(await refusal(record())).toEqual([
        "CONFLICT",
        "ROW_EXISTS",
        "a record with the same unique key already exists",
    ]);
});

test("forget recorded results past the window", async () => {
    // record a request's results and let the window pass
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([member], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.transaction(async (transaction) => {
        await transaction.insert(member).values({ id: "ada", scope: "s", role: "owner" }).execute();
        transaction.log.record({
            caller: "ada",
            request: "first",
            results: [{ id: "ada" }],
            steps: [{ name: "join" }],
        });
    });
    await database.log.compact(world.clock.now() + 1000, world.clock.now());

    // record the request again
    const forgotten = await database.log.request("ada", "first");
    await database.transaction(async (transaction) => {
        transaction.log.record({
            caller: "ada",
            request: "first",
            results: [{ id: "bob" }],
            steps: [],
        });
    });
    expect({ forgotten, again: await database.log.request("ada", "first") }).toEqual({
        forgotten: undefined,
        again: { results: [{ id: "bob" }], steps: [] },
    });
});

test("append log-only changes as the triggers do", async () => {
    // insert and update a visit and its twin
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([visit, visitTwin], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const first = {
        id: "ada",
        scope: "s",
        count: 1n,
        isNew: true,
        data: { at: [1, "a"] },
        bytes: new Uint8Array([1, 255]),
        weight: 0.5,
    };
    const second = { ...first, count: 2n, isNew: false, data: { at: [2] } };
    await database.transaction(async (transaction) => {
        await transaction.log.append(visit, [{ operation: "insert", after: first }]);
        await transaction.insert(visitTwin).values(first).execute();
    });
    await database.transaction(async (transaction) => {
        await transaction.log.append(visit, [
            { operation: "update", before: first, after: second },
        ]);
        await transaction.update(visitTwin).set(second).where(eq(visitTwin.id, "ada")).execute();
    });

    // read the same changes of both
    const page = await database.log.read({ tables: [visit, visitTwin], after: 0 });
    const changes = page.changes.map(({ table, sequence, transaction, changedAt, ...change }) => ({
        table: table[TABLE].name,
        ...change,
    }));
    expect(changes).toEqual([
        {
            table: "commit_visit",
            key: { id: "ada" },
            scope: "s",
            operation: "insert",
            after: first,
        },
        {
            table: "commit_visit_twin",
            key: { id: "ada" },
            scope: "s",
            operation: "insert",
            after: first,
        },
        {
            table: "commit_visit",
            key: { id: "ada" },
            scope: "s",
            operation: "update",
            before: first,
            after: second,
        },
        {
            table: "commit_visit_twin",
            key: { id: "ada" },
            scope: "s",
            operation: "update",
            before: first,
            after: second,
        },
    ]);
});

test("keep log-only changes until checkpoints pass", async () => {
    // compact past a visit without a checkpoint
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([visit], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const { clock } = world;
    const row = {
        id: "ada",
        scope: "s",
        count: 1n,
        isNew: true,
        data: {},
        bytes: new Uint8Array([1]),
        weight: 1,
    };
    await database.transaction(async (transaction) => {
        await transaction.log.append(visit, [{ operation: "insert", after: row }]);
    });
    const visits = async () =>
        (await database.log.read({ tables: [visit], after: 0 })).changes.map(
            (change) => change.key,
        );
    await database.log.compact(clock.now() + 1, clock.now());
    const unheld = await visits();

    // move an expired checkpoint past the visit
    const cursor = { name: "visits", tables: [visit] };
    await database.log.place(cursor, clock.now());
    await database.log.compact(clock.now() + 1, clock.now() + 1);
    const expired = await visits();
    const head = (await database.log.position()).sequence;
    await database.log.move(cursor, 0, head, clock.now());
    await database.log.compact(clock.now() + 1, clock.now() + 1);

    // retain the visit until the checkpoint passes it
    expect({ unheld, expired, passed: await refusal(visits()) }).toEqual({
        unheld: [{ id: "ada" }],
        expired: [{ id: "ada" }],
        passed: [
            "NOT_FOUND",
            "CHANGES_NOT_FOUND",
            "changes after '0' not found: they were compacted, so list the tables again",
        ],
    });
});

test("refuse queries and references of log-only tables", async () => {
    // query the visits and reference them
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([visit], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const referencing = defineTable("commit_visit_reference", {
        id: text("id").primaryKey(),
        visit: text("visit")
            .notNull()
            .references(() => visit.id),
    });

    // refuse both
    expect({
        query: await refusal(storage.database.select().from(visit)),
        reference: await refusal(
            storage.database.migrate([visit, referencing], { scope: TEST_SCOPE }),
        ),
    }).toEqual({
        query: [
            "BAD_REQUEST",
            "QUERY_INVALID",
            "query is invalid: table 'destack__db__commit_visit' lives only in the log",
        ],
        reference: [
            "INTERNAL_SERVER_ERROR",
            "MIGRATION_BROKEN",
            "table 'destack__db__commit_visit_reference' is invalid: references 'destack__db__commit_visit', which lives only in the log",
        ],
    });
});

test("pass concurrent updates that keep an exists predicate true or false", async () => {
    const { database, base } = await open();

    // check an existing match, a missing match and a keyed match through a recording view
    const presentReads = new ReadSet();
    const presentView = database.log.at(base).recording(presentReads);
    const hasInbox = await presentView.read(task).exists({ where: { scope: "inbox" } });
    const hasKey = await presentView.read(task).exists({ where: { id: "a" } });
    const absentReads = new ReadSet();
    const absentView = database.log.at(base).recording(absentReads);
    const hasMissing = await absentView.read(task).exists({ where: { scope: "missing" } });

    // update a matching row without changing the predicated column
    const concurrent = new ChangeSet();
    const before = present(
        await database.log
            .at(base)
            .read(task)
            .findFirst({ where: { id: "a" } }),
        "task a",
    );
    concurrent.write({ table: task, before, after: { ...before, priority: 99 } });
    await concurrent.commit(database, base, new ReadSet(), async () => {});

    // commit both transactions without conflict because neither predicate crossed
    const first = new ChangeSet();
    first.write({ table: task, before: null, after: { id: "d", scope: "other", priority: 1 } });
    await first.commit(database, base, presentReads, async () => {});
    const second = new ChangeSet();
    second.write({ table: task, before: null, after: { id: "e", scope: "other", priority: 2 } });
    await second.commit(database, base, absentReads, async () => {});

    // check Transaction.read().exists sees own writes and keys without conflicting on unrelated updates
    const transaction = await Transaction.open(database);
    const hasOwnBefore = await transaction.read(task).exists({ where: { id: "z" } });
    await transaction.write({
        table: task,
        before: null,
        after: { id: "z", scope: "own", priority: 1 },
    });
    const hasOwnAfter = await transaction.read(task).exists({ where: { id: "z" } });
    const hasOwnScope = await transaction.read(task).exists({ where: { scope: "own" } });

    // refuse a commit once another commit adds a row entering the predicate
    const entered = new ChangeSet();
    entered.write({ table: task, before: null, after: { id: "f", scope: "missing", priority: 3 } });
    await entered.commit(database, base, new ReadSet(), async () => {});
    const staleAbsent = new ChangeSet();
    staleAbsent.write({
        table: task,
        before: null,
        after: { id: "g", scope: "other", priority: 4 },
    });

    // refuse a commit once another commit updates a row out of the predicate
    const moved = new ChangeSet();
    moved.write({
        table: task,
        before: { ...before, priority: 99 },
        after: { ...before, scope: "moved", priority: 99 },
    });
    await moved.commit(database, await database.log.position(), new ReadSet(), async () => {});
    const stalePresent = new ChangeSet();
    stalePresent.write({
        table: task,
        before: null,
        after: { id: "h", scope: "other", priority: 5 },
    });

    expect({
        hasInbox,
        hasKey,
        hasMissing,
        hasOwnBefore,
        hasOwnAfter,
        hasOwnScope,
        entered: await refusal(staleAbsent.commit(database, base, absentReads, async () => {})),
        moved: await refusal(stalePresent.commit(database, base, presentReads, async () => {})),
    }).toEqual({
        hasInbox: true,
        hasKey: true,
        hasMissing: false,
        hasOwnBefore: false,
        hasOwnAfter: true,
        hasOwnScope: true,
        entered: [
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot commit the transaction: another commit changed what it read in 'commit_task'",
        ],
        moved: [
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot commit the transaction: another commit changed what it read in 'commit_task'",
        ],
    });
});

test("flush deletes before inserts claiming the same unique key", async () => {
    // open a migrated database with a unique constraint on (person, place)
    const simulation = testSimulation();
    const storage = await TestDatabase.create([bookmark], {
        environment: simulation.environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;

    // insert a bookmark holding a unique (person, place) key
    const first = { id: "a", scope: "s", person: "alice", place: { x: 1, y: 2 } };
    await database.transaction(async (transaction) => {
        await transaction.insert(bookmark).values(first);
    });

    // delete the old bookmark and insert a replacement with the same unique key in one commit
    const base = await database.log.position();
    const changes = new ChangeSet();
    changes.write({ table: bookmark, before: first, after: null });
    changes.write({
        table: bookmark,
        before: null,
        after: { id: "b", scope: "s", person: "alice", place: { x: 1, y: 2 } },
    });
    await changes.commit(database, base, new ReadSet(), async () => {});

    expect(await database.select().from(bookmark)).toEqual([
        { id: "b", scope: "s", person: "alice", place: { x: 1, y: 2 } },
    ]);
});

test("flush partial-unique updates before inserts claiming the same key", async () => {
    // open a migrated database with a partial unique index on live labels
    const simulation = testSimulation();
    const storage = await TestDatabase.create([label], {
        environment: simulation.environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;

    // insert a live label
    const first = { id: "a", scope: "s", folder: "work", name: "urgent", archivedAt: null };
    await database.transaction(async (transaction) => {
        await transaction.insert(label).values(first);
    });

    // archive the old label and insert a new live label with the same key in one commit
    const base = await database.log.position();
    const changes = new ChangeSet();
    changes.write({ table: label, before: first, after: { ...first, archivedAt: 1000 } });
    changes.write({
        table: label,
        before: null,
        after: { id: "b", scope: "s", folder: "work", name: "urgent", archivedAt: null },
    });
    await changes.commit(database, base, new ReadSet(), async () => {});

    expect(await database.select().from(label).orderBy(asc(label.id))).toEqual([
        { id: "a", scope: "s", folder: "work", name: "urgent", archivedAt: 1000 },
        { id: "b", scope: "s", folder: "work", name: "urgent", archivedAt: null },
    ]);
});

/** Read each change after a sequence with the begin entry before it. */
async function identities(database: DatabaseConnection, after: number) {
    const log = sql.relation(LOG);

    return await database.execute(
        sql`SELECT CAST((SELECT max(started.sequence) FROM ${log} AS started WHERE started.kind = 'begin' AND started.sequence < entry.sequence) AS INTEGER) AS begin, entry."transaction" AS "transaction"
            FROM ${log} AS entry WHERE entry.sequence > ${after} AND entry.kind = 'change' ORDER BY entry.sequence`,
        schema.object({ begin: schema.number(), transaction: schema.string() }),
    );
}

/** Read the transaction of the log's newest change. */
async function lastTransaction(database: DatabaseConnection): Promise<string> {
    const [row] = await database.execute(
        sql`SELECT "transaction" FROM ${sql.relation(LOG)} WHERE kind = 'change' ORDER BY sequence DESC LIMIT 1`,
        schema.object({ transaction: schema.string() }),
    );

    return present(row, "the newest change").transaction;
}
