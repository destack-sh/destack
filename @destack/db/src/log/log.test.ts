import { Simulation } from "@destack/environment/simulation";
import { schema } from "@destack/schema";
import { sql } from "../sql/index.ts";
import { LOG_EPOCH } from "./schema.ts";
import { expect, onTestFinished, refusal, test, testOn } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { TestDatabase } from "../test/database.ts";
import { DatabaseError, defineTable, eq, TABLE, text } from "../index.ts";
import type { LogCursor } from "../database.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import { Change } from "./change.ts";
import { Log } from "./log.ts";
import { LogPosition } from "./position.ts";
import { changeTables, first, lease, note, reading, revision } from "./test/fixture.ts";
import { setting } from "../sqlite/host/test/setting.ts";
import { testSimulation } from "@destack/test/world";
import { TEST_SCOPE } from "../test/database.ts";

/** Test against SQLite alone, as its files have data versions. */
const onSqlite = testOn("sqlite");

/** The value columns of the wide table, past the 63 pairs one SQLite JSON call takes. */
const WIDE_COLUMNS = Array.from({ length: 71 }, (_, index) => `column${index}`);

/** A logged table with more columns than one JSON call takes. */
const wide = defineTable(
    "wide",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        ...Object.fromEntries(WIDE_COLUMNS.map((name) => [name, text(name)])),
    },
    { log: {} },
);

/** The row image the SQLite log records for the first note under another key and titles. */
function loggedNote(id: string, title: string, subtitle: string | null): string {
    return JSON.stringify({
        id,
        title,
        scope: "inbox",
        subtitle,
        views: "9007199254740993",
        labels: '["draft"]',
        edited_at: 1790244000123,
        attachment: "010203",
    });
}

/** A reader of the notes. */
function reader(name: string): LogCursor {
    return { name, tables: [note] };
}

/** Open a migrated test database in a world, its own by default, with the world's clock. */
async function open(kind?: "memory" | "file", simulation: Simulation = testSimulation()) {
    const environment = simulation.environment("test");
    const storage = await TestDatabase.create(
        changeTables,
        kind === undefined ? { environment } : { storage: kind, environment },
    );
    onTestFinished(() => storage.close());
    await storage.database.migrate(changeTables, { scope: TEST_SCOPE });

    return { storage, database: storage.database, clock: environment.clock, simulation };
}

test("log the nulls of a table wider than one JSON call takes", async () => {
    const { database } = await open();
    await database.migrate([...changeTables, wide], { scope: TEST_SCOPE });

    // insert a row with every column past the first 63 null but the last
    const row = Object.fromEntries(
        WIDE_COLUMNS.map((name, index) => [
            name,
            index === 70 ? "last" : index < 61 ? `${index}` : null,
        ]),
    );
    await database.transaction((transaction) =>
        transaction
            .insert(wide)
            .values({ id: "a", scope: "inbox", ...row })
            .execute(),
    );

    // log the whole row image, nulls included
    const { changes } = await database.log.read({ tables: [wide], after: 0 });
    expect(changes.map((change) => Change.after(change))).toEqual([
        { id: "a", scope: "inbox", ...row },
    ]);
});

test("log in commit order", async () => {
    const { database, clock } = await open();
    const tables = [note, revision, lease];
    expect((await database.log.position()).sequence).toBe(0);

    // record an insert with exact and binary values
    await database.transaction(async (transaction) => {
        await transaction.insert(note).values(first);
        await transaction
            .insert(revision)
            .values({ scope: "inbox", noteId: "a", number: 1, title: "First" });
        await transaction.insert(lease).values({ name: "a", expiresAt: 1 });
    });
    const created = await database.log.read({ tables, after: 0 });
    expect(
        created.changes.map(
            ({
                table,
                sequence: _sequence,
                transaction: _transaction,
                changedAt: _changedAt,
                ...change
            }) => ({
                ...change,
                table: table === note,
            }),
        ),
    ).toEqual([
        {
            table: true,
            key: { id: "a" },
            operation: "insert",
            after: first,
            scope: "inbox",
        },
        {
            table: false,
            key: { noteId: "a", number: 1 },
            operation: "insert",
            after: { scope: "inbox", noteId: "a", number: 1, title: "First" },
            scope: "inbox",
        },
    ]);

    // share one transaction across both changes
    expect(new Set(created.changes.map((change) => change.transaction)).size).toBe(1);

    // skip empty updates and record binary-only ones with the bytes before and after
    await database.transaction((transaction) =>
        transaction.update(note).set({ title: "First" }).where(eq(note.id, "a")).execute(),
    );
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(note)
                .set({ attachment: new Uint8Array([4]) })
                .where(eq(note.id, "a")),
    );
    await database.transaction((transaction) =>
        transaction.update(note).set({ title: "Renamed" }).where(eq(note.id, "a")).execute(),
    );
    const updated = await database.log.read({ tables: [note], after: created.sequence });
    expect(
        updated.changes.map((change) => [
            change.operation,
            Change.after(change)?.title,
            Change.before(change)?.attachment,
            Change.after(change)?.attachment,
        ]),
    ).toEqual([
        ["update", "First", new Uint8Array([1, 2, 3]), new Uint8Array([4])],
        ["update", "Renamed", new Uint8Array([4]), new Uint8Array([4])],
    ]);

    // record a key change as a deletion and an insertion, then a deletion
    await database.transaction((transaction) =>
        transaction.update(note).set({ id: "b" }).where(eq(note.id, "a")).execute(),
    );
    await database.transaction((transaction) =>
        transaction.delete(note).where(eq(note.id, "b")).execute(),
    );
    const moved = await database.log.read({ tables: [note], after: updated.sequence });
    expect(
        moved.changes.map((change) => [change.operation, change.key, Change.image(change).title]),
    ).toEqual([
        ["delete", { id: "a" }, "Renamed"],
        ["insert", { id: "b" }, "Renamed"],
        ["delete", { id: "b" }, "Renamed"],
    ]);

    // advance a filtered cursor past other tables' changes
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(revision)
                .values({ scope: "inbox", noteId: "b", number: 2, title: "Second" }),
    );
    const filtered = await database.log.read({ tables: [note], after: moved.sequence });
    expect(filtered.changes).toEqual([]);
    expect(filtered.sequence).toBe((await database.log.position()).sequence);

    // compact windowed changes, thin unmarked history, and fail stale readers
    const now = clock.now();
    await database.log.compact(now + 1, now);
    expect(await refusal(database.log.read({ tables, after: 0 }))).toEqual([
        "NOT_FOUND",
        "CHANGES_NOT_FOUND",
        "changes after '0' not found: they were compacted, so list the tables again",
    ]);
    const history = await database.execute(
        sql`SELECT "table" FROM ${sql.relation("__destack_log")} WHERE kind = 'change' ORDER BY sequence`,
        schema.object({ table: schema.string() }),
    );
    expect(history.map((entry) => entry.table)).toEqual([]);

    // follow from the latest sequence
    const controller = new AbortController();
    const following = database.log.follow(
        { tables: [note], after: (await database.log.position()).sequence },
        controller.signal,
    );
    const next = following.next();
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "c" })
            .execute(),
    );
    const received = await next;
    expect(
        received.done === true ? [] : received.value.changes.map((change) => change.key),
    ).toEqual([{ id: "c" }]);

    // yield another table's commit to an advancing follow alone
    const advancing = database.log.follow(
        { tables: [note], after: (await database.log.position()).sequence },
        controller.signal,
        { isAdvancing: true },
    );
    const [skipped, advanced] = [following.next(), advancing.next()];
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(revision)
                .values({ scope: "inbox", noteId: "c", number: 1, title: "First" }),
    );
    const other = (await database.log.position()).sequence;
    const keepalive = await advanced;

    // yield the next note to the follow that skipped the other table's commit
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "d" })
            .execute(),
    );
    const noted = await skipped;
    expect(
        [keepalive, noted].map((page) =>
            page.done === true
                ? undefined
                : [page.value.changes.map((change) => change.key), page.value.sequence],
        ),
    ).toEqual([
        [[], other],
        [[{ id: "d" }], (await database.log.position()).sequence],
    ]);

    // fail both follows with the abort
    controller.abort();
    await expect(following.next()).rejects.toBe(controller.signal.reason);
    await expect(advancing.next()).rejects.toBe(controller.signal.reason);
});

test("share log reads", async () => {
    const { database, simulation } = await open();

    // wait until a shared log listens, whose first delivery wakes every reader once more
    if (database.state.commits.isShared) {
        await database.log.listening();
    }

    // follow the notes three times from the head, then commit a note
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const before = await Recording.read(simulation.telemetry);
    const { sequence } = await database.log.position();
    const follows = [1, 2, 3].map(() =>
        database.log.follow({ tables: [note], after: sequence }, controller.signal),
    );
    const pages = Promise.all(follows.map((follow) => follow.next()));
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());

    // expect every follower to receive the note once, through one read for the first page and one for the commit
    const received = await pages;
    const reads = (await Recording.read(simulation.telemetry))
        .since(before)
        .count({ name: "destack.log.read.duration" });
    expect({
        keys: received.map((page) =>
            page.done === true ? [] : page.value.changes.map((change) => change.key),
        ),
        reads,
    }).toEqual({ keys: [[{ id: "a" }], [{ id: "a" }], [{ id: "a" }]], reads: 2 });
});

test("skip the shared tail's read after a commit that logs nothing", async () => {
    const { database, simulation } = await open();

    // follow the notes until a first note, then commit an unlogged lease
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const started = await database.log.position();
    const following = database.log
        .follow({ tables: [note], after: started.sequence }, controller.signal)
        .next();
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    await following;
    await database.transaction((transaction) =>
        transaction.insert(lease).values({ name: "a", expiresAt: 1 }).execute(),
    );

    // follow the notes from the head again, and commit a second note to wake it
    const before = await Recording.read(simulation.telemetry);
    const { sequence } = await database.log.position();
    const follow = database.log.follow({ tables: [note], after: sequence }, controller.signal);
    const page = follow.next();
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "b" })
            .execute(),
    );
    const received = await page;
    const reads = (await Recording.read(simulation.telemetry))
        .since(before)
        .count({ name: "destack.log.read.duration" });

    // read the tail once, for the note
    expect({
        keys: received.done === true ? [] : received.value.changes.map((change) => change.key),
        reads,
    }).toEqual({ keys: [{ id: "b" }], reads: 1 });
});

test("read own changes before the first write of a connection", async () => {
    // migrate again on the connection, which then looks for its log anew
    const { database } = await open();
    await database.migrate([...changeTables, wide], { scope: TEST_SCOPE });

    // read before and after the first write
    const reads = await database.transaction(async (transaction) => {
        const before = await transaction.log.readTransaction({ tables: [note] });
        await transaction.insert(note).values(first);

        return [
            before,
            await transaction.log.readTransaction({ tables: [note], after: before.after }),
        ];
    });
    expect(reads.map((read) => read.changes.map(({ operation, key }) => [operation, key]))).toEqual(
        [[], [["insert", { id: "a" }]]],
    );
});

test("read uncommitted own changes", async () => {
    const { database } = await open();
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());

    // read the transaction's changes in write order, then those after the first read
    const reads = await database.transaction(async (transaction) => {
        await transaction.update(note).set({ title: "Renamed" }).where(eq(note.id, "a"));
        const renamed = await transaction.log.readTransaction({ tables: [note] });
        await transaction
            .insert(revision)
            .values({ scope: "inbox", noteId: "a", number: 1, title: "First" });
        await transaction.delete(note).where(eq(note.id, "a"));
        const deleted = await transaction.log.readTransaction({
            tables: [note],
            after: renamed.after,
        });

        return [renamed, deleted];
    });
    expect(
        reads.map((read) =>
            read.changes.map((change) => [
                change.operation,
                change.key,
                Change.after(change)?.["title"],
            ]),
        ),
    ).toEqual([[["update", { id: "a" }, "Renamed"]], [["delete", { id: "a" }, undefined]]]);
});

onSqlite("derive the head past the connection's own commit", async () => {
    // commit a note after a head read
    const { database, simulation } = await open();
    await database.log.position();
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());

    // read the position, revisions and notes
    const before = await Recording.read(simulation.telemetry);
    const { sequence } = await database.log.position();
    const revisions = await database.log.read({ tables: [revision], after: 0 });
    const notes = await database.log.read({ tables: [note], after: 0 });
    const statements = (await Recording.read(simulation.telemetry))
        .since(before)
        .count(TestDatabase.statements(database));
    expect({
        sequence,
        revisions: [revisions.changes.length, revisions.sequence],
        notes: [notes.changes.length, notes.sequence],
        statements,
    }).toEqual({ sequence: 3, revisions: [0, 3], notes: [1, 3], statements: 1 });
});

test("keep the log id across restores", async () => {
    // renew the epoch as a restore does, beside another database's log
    const world = testSimulation();
    const { database } = await open(undefined, world);
    const { database: other } = await open(undefined, world);
    const before = await database.log.position();
    const renewed = await database.log.renew();
    const after = await database.log.position();
    const foreign = await other.log.position();

    // preserve the identifier as the first epoch, and order the epochs of one log
    expect([after.log, after.epoch, LogPosition.isAfter(after, before)]).toEqual([
        before.epoch,
        renewed,
        true,
    ]);
    expect(() => LogPosition.isAfter(after, foreign)).toThrow(
        new TypeError(`cannot compare positions of logs '${after.log}' and '${foreign.log}'`),
    );
});

test("keep the sequence past compaction", async () => {
    const { database, clock } = await open();
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    await database.transaction((transaction) =>
        transaction.update(note).set({ title: "Renamed" }).where(eq(note.id, "a")).execute(),
    );
    const latest = (await database.log.position()).sequence;

    // compact every windowed change
    const now = clock.now();
    await database.log.compact(now + 1, now);
    expect([
        (await database.log.position()).sequence,
        (await database.log.position()).sequence,
        (await database.log.read({ tables: [note], after: latest })).sequence,
    ]).toEqual([latest, latest, latest]);
});

onSqlite("truncate the tables a transaction wrote", async () => {
    const { database } = await open();
    await database.transaction((transaction) =>
        transaction.insert(reading).values({ id: "r", scope: "inbox", value: 1 }).execute(),
    );
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());

    // write a second note, and a third after truncating the log
    await database.transaction(async (transaction) => {
        const write = (id: string) =>
            transaction
                .insert(note)
                .values({ ...first, id })
                .execute();
        await write("b");
        await transaction.log.truncate();
        await write("c");
    });
    const refused = await refusal(database.log.read({ tables: [note], after: 0 }));
    const readings = await database.log.read({ tables: [reading], after: 0 });

    // follow the log from its new start
    const start = await database.all(
        sql`SELECT max(sequence) AS sequence FROM __destack_log_start`,
    );
    const after = Number(start[0]?.["sequence"]);
    const notes = await database.log.read({ tables: [note], after });
    const { sequence } = await database.log.position();

    // write a fourth note in the next transaction
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "d" })
            .execute(),
    );
    const later = await database.log.read({ tables: [note], after: sequence });

    // read the other table's change and the later notes alone, each at a sequence of its own
    expect({
        refused,
        readings: readings.changes.map((change) => change.key),
        notes: notes.changes.map((change) => [change.key, change.sequence - after]),
        commit: sequence - after,
        later: later.changes.map((change) => [change.key, change.sequence - after]),
    }).toEqual({
        refused: [
            "NOT_FOUND",
            "CHANGES_NOT_FOUND",
            "changes after '0' not found: they were compacted, so list the tables again",
        ],
        readings: [{ id: "r" }],
        notes: [[{ id: "c" }, 1]],
        commit: 2,
        later: [[{ id: "d" }, 4]],
    });
});

test("compact past the window", async () => {
    const { database, clock, simulation } = await open();
    const window = 60_000;
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    const logged = clock.now();

    // compact at once, wait without statements until the change is an interval past the window, then remove it
    const counted = async (due: number, now: number) => {
        const before = await Recording.read(simulation.telemetry);
        const next = await database.log.compactIfDue(window, due, now);

        return {
            next,
            statements: (await Recording.read(simulation.telemetry))
                .since(before)
                .count(TestDatabase.statements(database)),
        };
    };
    const compacted = await counted(0, logged);
    const waiting = await counted(compacted.next, logged + window + 60_000);
    const due = await counted(compacted.next, logged + window + 60_001);
    expect({ compacted, waiting, due }).toEqual({
        compacted: { next: logged + window + 60_000, statements: 2 },
        waiting: { next: logged + window + 60_000, statements: 0 },
        due: { next: logged + 2 * window + 60_001, statements: 9 },
    });
});

/** Insert a reading in a transaction. */
async function insertReading(transaction: DatabaseConnection, id: string): Promise<void> {
    await transaction.insert(reading).values({ id, scope: "inbox", value: 1 });
}

/** Record a request without a change in a transaction. */
function recordRequest(transaction: DatabaseConnection, request: string): void {
    transaction.log.record({ caller: "alice", request, results: ["ok"], steps: [] });
}

test("remove transactions once empty", async () => {
    const { database, clock, simulation } = await open();
    const start = clock.now();

    // write a transaction at a time past the start, and list the ones left by their names
    const names = new Map<string, string>();
    const entries = async () =>
        await database.all(
            sql`SELECT kind, "transaction" FROM ${sql.relation("__destack_log")} ORDER BY sequence`,
        );
    const write = async (
        name: string,
        seconds: number,
        run: (transaction: DatabaseConnection) => Promise<unknown>,
    ) => {
        await simulation.jump(start + seconds * 1000);
        await database.transaction(async (transaction) => {
            await run(transaction);
        });
        names.set(String((await entries()).at(-1)?.["transaction"]), name);
    };
    const compact = async (seconds: number) => {
        const now = start + seconds * 1000;
        await database.log.compact(now - 60_000, now);

        return (await entries()).map(
            (entry) => `${names.get(String(entry["transaction"]))} ${String(entry["kind"])}`,
        );
    };
    // write a reading, one with a request, a request alone, then a note and a reading later
    await write("plain", 1, async (transaction) => await insertReading(transaction, "a"));
    await write("requested", 1, async (transaction) => {
        recordRequest(transaction, "1");
        await insertReading(transaction, "b");
    });
    await write("bare", 1, async (transaction) => recordRequest(transaction, "2"));
    await write("noted", 30, async (transaction) => {
        await transaction.insert(note).values(first).execute();
    });
    await write("last", 45, async (transaction) => await insertReading(transaction, "c"));

    // remove the readings first, the requests once past the window, and the last commit after another
    const readings = await compact(40);
    const requests = await compact(70);
    await write("next", 71, async (transaction) => await insertReading(transaction, "d"));
    await write("newest", 72, async (transaction) => await insertReading(transaction, "e"));
    expect({ readings, requests, last: await compact(85) }).toEqual({
        readings: [
            "requested begin",
            "requested commit",
            "bare begin",
            "bare commit",
            "noted begin",
            "noted change",
            "noted commit",
            "last begin",
            "last change",
            "last commit",
        ],
        requests: ["noted begin", "noted change", "noted commit", "last commit"],
        last: ["noted begin", "noted change", "noted commit", "newest commit"],
    });
});

onSqlite("find empty transactions by key", async () => {
    const { database } = await open();
    const plan = await database.all(
        sql`EXPLAIN QUERY PLAN ${Log.empty(sql`${JSON.stringify([1])}`)}`,
    );
    const steps = plan.map((step) => String(step["detail"]));
    expect(steps.filter((step) => step.startsWith("SCAN"))).toEqual([
        "SCAN begin VIRTUAL TABLE INDEX 1:",
        "SCAN begin VIRTUAL TABLE INDEX 1:",
        "SCAN candidates",
        "SCAN candidates",
    ]);
});

test("compact expiring changes in batches", async () => {
    const { database, clock, simulation } = await open();
    const window = 60_000;
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    const logged = clock.now();
    const { sequence: afterFirst } = await database.log.position();
    await simulation.jump(logged + 61_000);
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "b" })
            .execute(),
    );

    // remove the first an interval past its window, leaving the second due an interval past its own
    const next = await database.log.compactIfDue(window, 0, logged + window + 60_001);
    const kept = await database.log.read({ tables: [note], after: afterFirst });
    expect({
        next,
        kept: kept.changes.map((change) => change.key),
        all: await refusal(database.log.read({ tables: [note], after: 0 })),
    }).toEqual({
        next: logged + 61_000 + window + 60_000,
        kept: [{ id: "b" }],
        all: [
            "NOT_FOUND",
            "CHANGES_NOT_FOUND",
            "changes after '0' not found: they were compacted, so list the tables again",
        ],
    });
});

test("compact a table past its own shorter window", async () => {
    const { database, clock } = await open();
    const window = 60_000;
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    await database.transaction((transaction) =>
        transaction.insert(reading).values({ id: "r", scope: "inbox", value: 1 }).execute(),
    );
    const logged = clock.now();

    // compact past the reading's window: its change goes, the note's stays and expires next
    const next = await database.log.compactIfDue(window, 0, logged + 10_001);
    const notes = await database.log.read({ tables: [note], after: 0 });
    expect({
        next,
        notes: notes.changes.map((change) => change.key),
        readings: await refusal(database.log.read({ tables: [reading], after: 0 })),
    }).toEqual({
        next: logged + window + 60_000,
        notes: [{ id: "a" }],
        readings: [
            "NOT_FOUND",
            "CHANGES_NOT_FOUND",
            "changes after '0' not found: they were compacted, so list the tables again",
        ],
    });
});

test("read scope changes with images", async () => {
    const { database } = await open();
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "b", scope: "archive" })
            .execute(),
    );
    const start = await database.log.read({ tables: [note], after: 0, scopes: ["inbox"] });
    expect(start.changes.map((change) => change.key)).toEqual([{ id: "a" }]);

    // restore the row before each update, nulls included
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(note)
                .set({ title: "Titled", subtitle: "Short" })
                .where(eq(note.id, "a")),
    );
    await database.transaction((transaction) =>
        transaction.update(note).set({ subtitle: null }).where(eq(note.id, "a")).execute(),
    );
    const updated = await database.log.read({
        tables: [note],
        after: start.sequence,
        scopes: ["inbox"],
    });
    expect(
        updated.changes.map((change) => [
            change.operation,
            [Change.before(change)?.title, Change.before(change)?.subtitle],
            [Change.after(change)?.title, Change.after(change)?.subtitle],
        ]),
    ).toEqual([
        ["update", ["First", null], ["Titled", "Short"]],
        ["update", ["Titled", "Short"], ["Titled", null]],
    ]);

    // log a scope change as a deletion and an insertion
    await database.transaction((transaction) =>
        transaction.update(note).set({ scope: "archive" }).where(eq(note.id, "a")).execute(),
    );
    const moved = await database.log.read({ tables: [note], after: updated.sequence });
    expect(moved.changes.map((change) => [change.operation, change.scope])).toEqual([
        ["delete", "inbox"],
        ["insert", "archive"],
    ]);
    const archived = await database.log.read({
        tables: [note],
        after: 0,
        scopes: ["archive"],
    });
    expect(archived.changes.map((change) => [change.operation, change.key])).toEqual([
        ["insert", { id: "b" }],
        ["insert", { id: "a" }],
    ]);
});

test("read one row's changes", async () => {
    // write two notes, b titled like a's key
    const { database } = await open();
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values([first, { ...first, id: "b", title: "a" }])
            .execute(),
    );

    // read a's change alone, and refuse a key outside listed scopes
    const page = await database.log.read({
        tables: [note],
        after: 0,
        scopes: ["inbox"],
        key: { id: "a" },
    });
    const unscoped = database.log.read({ tables: [note], after: 0, key: { id: "a" } });
    expect({
        keys: page.changes.map((change) => change.key),
        unscoped: await unscoped.then(
            () => "read",
            (error: unknown) => String(error),
        ),
    }).toEqual({
        keys: [{ id: "a" }],
        unscoped: "TypeError: cannot read a row's changes outside listed scopes of one table",
    });
});

test("wait for positions", async () => {
    const { storage, database } = await open("file");
    const other = await storage.connect(changeTables);
    onTestFinished(() => other.close());
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    const position = (await database.log.position()).sequence;

    // return at once for a known position
    await waitFor(database, position, other);

    // wake on this connection's next commit
    await waitFor(database, position + 1, other, () =>
        database.transaction((transaction) =>
            transaction
                .insert(note)
                .values({ ...first, id: "b" })
                .execute(),
        ),
    );

    // wake on another connection's commit, reporting its head read on failure
    await waitFor(database, position + 2, other, () =>
        other.transaction((transaction) =>
            transaction
                .insert(note)
                .values({ ...first, id: "c" })
                .execute(),
        ),
    );

    // fail on timeout
    await expect(database.log.wait(position + 10, AbortSignal.timeout(20))).rejects.toHaveProperty(
        "name",
        "TimeoutError",
    );
});

/** Wait for a position across a write, failing one second after the write. */
async function waitFor(
    database: DatabaseConnection,
    sequence: number,
    witness: DatabaseConnection,
    write: () => Promise<unknown> = async () => {},
): Promise<void> {
    // start waiting before the write, reporting the commit watch's state and the head on failure
    const controller = new AbortController();
    const waited = database.log.wait(sequence, controller.signal).catch(async (error: unknown) => {
        const { commits } = database.state;
        const position = JSON.stringify(commits.position ?? null);
        const head = await witness.log.position();
        throw new Error(
            `wait for ${sequence} failed: watch at ${commits.sequence}, head at ${head.sequence}, position ${position}, complete '${commits.isComplete}', listening '${commits.isListening}', generation '${commits.generation}'`,
            { cause: error },
        );
    });

    // write, then give the wake one second
    await write().catch((error: unknown) => {
        controller.abort(error);
        throw error;
    });
    const timeout = AbortSignal.timeout(1000);
    timeout.addEventListener("abort", () => controller.abort(timeout.reason), { once: true });
    await waited;
}

test("end pages on whole transactions", async () => {
    const { database } = await open();

    // write in a transaction, alone and in one statement, then read pages of two
    await database.transaction(async (transaction) => {
        for (const id of ["a", "b", "c"]) {
            await transaction.insert(note).values({ ...first, id });
        }
    });
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "d" })
            .execute(),
    );
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values(["e", "f", "g"].map((id) => ({ ...first, id })))
            .execute(),
    );
    const page = await database.log.read({ tables: [note], after: 0, limit: 2 });
    const next = await database.log.read({ tables: [note], after: page.sequence, limit: 2 });

    // complete the statement's changes as one transaction
    expect([page, next].map(({ changes }) => changes.map((change) => change.key.id))).toEqual([
        ["a", "b", "c"],
        ["d", "e", "f", "g"],
    ]);
});

test("move checkpoints from read positions", async () => {
    const { database, clock } = await open();
    const expiresAt = clock.now() + 60_000;

    // place a checkpoint from the start, then move it from where it stands
    await database.log.move(reader("rating"), 0, 3, expiresAt);
    await database.log.move(reader("rating"), 3, 5, expiresAt);

    // refuse a second consumer that read the start, and one that read the checkpoint before the last move
    const refused = await Promise.all(
        [0, 3].map((from) => refusal(database.log.move(reader("rating"), from, 4, expiresAt))),
    );
    expect({ refused, checkpoint: await database.log.checkpoint("rating") }).toEqual({
        refused: [
            ["CONFLICT", "UPDATE_CONFLICT", "cannot read from checkpoint 'rating': moved past '0'"],
            ["CONFLICT", "UPDATE_CONFLICT", "cannot read from checkpoint 'rating': moved past '3'"],
        ],
        checkpoint: 5,
    });
});

test("claim consumer pages", async () => {
    const { database, clock } = await open();
    const expiresAt = clock.now() + 60_000;

    // claim the page after 3 through 5 at 100, then claim again through 7 at 200
    await database.log.move(reader("rating"), 0, 3, expiresAt);
    const claimed = await database.log.claim(reader("rating"), 3, 5, 100, expiresAt);
    const kept = await database.log.claim(reader("rating"), 3, 7, 200, expiresAt);

    // move past the claimed page, then refuse a claim from the old place
    await database.log.move(reader("rating"), 3, 5, expiresAt);
    const moved = await database.log.claimed("rating");
    const behind = await database.log.claim(reader("rating"), 3, 9, 300, expiresAt);

    // claim again from the new place, advance to end it, then claim a new checkpoint from the start
    const next = await database.log.claim(reader("rating"), 5, 9, 400, expiresAt);
    await database.log.advance(reader("rating"), 5, expiresAt);
    const advanced = await database.log.claimed("rating");
    const fromStart = await database.log.claim(reader("usage:a"), 0, 4, 500, expiresAt);
    await database.log.drop("rating");
    expect({
        claimed,
        kept,
        moved,
        behind,
        next,
        advanced,
        fromStart: [fromStart, await database.log.checkpoint("usage:a")],
        dropped: [await database.log.checkpoint("rating"), await database.log.claimed("rating")],
    }).toEqual({
        claimed: { through: 5, claimedAt: 100 },
        kept: { through: 5, claimedAt: 100 },
        moved: undefined,
        behind: undefined,
        next: { through: 9, claimedAt: 400 },
        advanced: undefined,
        fromStart: [{ through: 4, claimedAt: 500 }, 0],
        dropped: [undefined, undefined],
    });
});

test("stamp changes by clock", async () => {
    // write a note at one time, and rename it later
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 0, 1) });
    const environment = simulation.environment("store");
    const storage = await TestDatabase.create(changeTables, { environment });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate(changeTables, { scope: TEST_SCOPE });
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    await simulation.jump(Date.UTC(2026, 0, 2));
    await database.transaction(async (transaction) => {
        await transaction.update(note).set({ title: "Renamed" }).where(eq(note.id, "a"));
    });

    // read both changes at the clock's times
    const { changes } = await database.log.read({ tables: [note], after: 0 });
    expect(changes.map((change) => [change.operation, change.changedAt])).toEqual([
        ["insert", Date.UTC(2026, 0, 1)],
        ["update", Date.UTC(2026, 0, 2)],
    ]);
});

test("keep stamps through savepoints", async () => {
    // write a note, fail a nested transaction, then rename the note, the clock moving between
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 0, 1) });
    const environment = simulation.environment("store");
    const storage = await TestDatabase.create(changeTables, { environment });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate(changeTables, { scope: TEST_SCOPE });
    await database.transaction(async (transaction) => {
        await transaction.insert(note).values(first);
        await simulation.jump(Date.UTC(2026, 0, 2));
        await transaction
            .transaction(async (nested) => {
                await nested.update(note).set({ title: "Undone" }).where(eq(note.id, "a"));
                throw new Error("undo");
            })
            .catch(() => undefined);
        await transaction.update(note).set({ title: "Renamed" }).where(eq(note.id, "a"));
    });

    // log both kept writes at the transaction's first stamp
    const { changes } = await database.log.read({ tables: [note], after: 0 });
    expect(changes.map((change) => [change.operation, change.changedAt])).toEqual([
        ["insert", Date.UTC(2026, 0, 1)],
        ["update", Date.UTC(2026, 0, 1)],
    ]);
});

test("refuse scripts outside transactions", async () => {
    // run a script writing a note outside a transaction, then inside one
    const { database } = await open();
    const insert = `INSERT INTO ${note[TABLE].sqlName} (id, title, scope, views, labels, edited_at) VALUES ('b', 'Script', 'inbox', 1, '[]', 1)`;
    const outside = await refusal(() =>
        database.executeScript(insert, new Set([note[TABLE].sqlName])),
    );
    await database.transaction((transaction) =>
        transaction.executeScript(insert.replace("'b'", "'c'"), new Set([note[TABLE].sqlName])),
    );

    // log the transaction's write alone
    const { changes } = await database.log.read({ tables: [note], after: 0 });
    expect({ outside, logged: changes.map((change) => change.operation) }).toEqual({
        outside: [
            "INTERNAL_SERVER_ERROR",
            "TRANSACTION_BROKEN",
            `a logged write of ${note[TABLE].sqlName} runs outside a transaction: run it in a transaction`,
        ],
        logged: ["insert"],
    });
});

test("pass updates changing nothing outside transactions", async () => {
    // insert a note in a transaction, then update it outside one without and with a change
    const { database } = await open();
    const table = note[TABLE].sqlName;
    await database.transaction((transaction) =>
        transaction.executeScript(
            `INSERT INTO ${table} (id, title, scope, views, labels, edited_at) VALUES ('a', 'Script', 'inbox', 1, '[]', 1)`,
            new Set([table]),
        ),
    );
    const unchanged = await refusal(() =>
        database.executeScript(
            `UPDATE ${table} SET title = 'Script' WHERE id = 'a'`,
            new Set([table]),
        ),
    );
    const changed = await refusal(() =>
        database.executeScript(
            `UPDATE ${table} SET title = 'Other' WHERE id = 'a'`,
            new Set([table]),
        ),
    );

    // pass the update changing nothing, refuse the other, and log the insertion alone
    const { changes } = await database.log.read({ tables: [note], after: 0 });
    expect({ unchanged, changed, logged: changes.map((change) => change.operation) }).toEqual({
        unchanged: "done",
        changed: [
            "INTERNAL_SERVER_ERROR",
            "TRANSACTION_BROKEN",
            `a logged write of ${table} runs outside a transaction: run it in a transaction`,
        ],
        logged: ["insert"],
    });
});

test("move checkpoints forward together", async () => {
    const { database, clock } = await open();
    const expiresAt = clock.now() + 60_000;

    // move two checkpoints to 3, then one of them back to 2 beside a new one, with their jobs
    const jobs = { "job:a": { wake: 5, due: { "a key": 7 } } };
    await database.log.forward(
        [
            { ...reader("set:a"), sequence: 3, jobs },
            { ...reader("set:b"), sequence: 3, jobs: {} },
        ],
        expiresAt,
    );
    await database.log.forward(
        [
            { ...reader("set:b"), sequence: 2, jobs },
            { ...reader("set:c"), sequence: 2, jobs },
        ],
        expiresAt,
    );

    // keep the moved ones at 3, place the new one at 2, and leave out a missing name
    const read = await database.log.checkpointed(["set:a", "set:b", "set:c", "set:d"]);
    expect([...read].toSorted(([left], [right]) => left.localeCompare(right))).toEqual([
        ["set:a", { sequence: 3, tables: ["destack__db__note"], jobs }],
        ["set:b", { sequence: 3, tables: ["destack__db__note"], jobs: {} }],
        ["set:c", { sequence: 2, tables: ["destack__db__note"], jobs }],
    ]);
});

test("place checkpoints at the start", async () => {
    const { database, clock } = await open();
    const expiresAt = clock.now() + 60_000;

    // place three checkpoints, placing a moved one again
    await database.log.place(reader("usage:a"), expiresAt);
    await database.log.move(reader("usage:a"), 0, 3, expiresAt);
    await database.log.place(reader("usage:a"), expiresAt);
    await database.log.place(reader("usage:b"), expiresAt);
    await database.log.place(reader("rating"), expiresAt);

    // list the prefix's checkpoints, the moved one where it moved and the new one at the start
    expect({
        checkpoints: await database.log.checkpoints("usage:"),
        positions: [
            await database.log.checkpoint("usage:a"),
            await database.log.checkpoint("usage:b"),
        ],
    }).toEqual({ checkpoints: ["usage:a", "usage:b"], positions: [3, 0] });
});

test("leave checkpoints in place during compaction", async () => {
    const { database, clock } = await open();
    const now = clock.now();

    // place a checkpoint over the notes and one over the readings at the start, then change a note
    await database.log.advance(reader("notes"), 0, now + 60_000);
    await database.log.advance({ name: "readings", tables: [reading] }, 0, now + 60_000);
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());

    // compact: neither checkpoint is rewritten, and readings still reads from 0
    await database.log.compact(now + 1, now);
    expect([
        await database.log.checkpoint("notes"),
        await database.log.checkpoint("readings"),
        (await database.log.read({ tables: [reading], after: 0 })).changes,
    ]).toEqual([0, 0, []]);
});

test("compact unread tables", async () => {
    const { database, clock } = await open();
    const now = clock.now();

    // hold the readings at the start, then change a note and a reading
    await database.log.advance({ name: "readings", tables: [reading] }, 0, now + 60_000);
    await database.transaction(async (transaction) => {
        await transaction.insert(note).values(first).execute();
        await transaction.insert(reading).values({ id: "r", scope: "inbox", value: 1 }).execute();
    });

    // compact away the note's change, and keep the reading's
    await database.log.compact(now + 1, now);
    expect([
        await refusal(database.log.read({ tables: [note], after: 0 })),
        (await database.log.read({ tables: [reading], after: 0 })).changes.map((change) => [
            change.operation,
            change.key,
        ]),
    ]).toEqual([
        [
            "NOT_FOUND",
            "CHANGES_NOT_FOUND",
            "changes after '0' not found: they were compacted, so list the tables again",
        ],
        [["insert", { id: "r" }]],
    ]);
});

test("retain changes until checkpoint expiry", async () => {
    const { database, clock } = await open();
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    const kept = (await database.log.position()).sequence;
    await database.transaction((transaction) =>
        transaction.update(note).set({ title: "Renamed" }).where(eq(note.id, "a")).execute(),
    );

    // retain the changes after the checkpoint while it lasts
    const now = clock.now();
    await database.log.advance(reader("subscription"), kept, now + 60_000);
    expect([
        await database.log.checkpoint("subscription"),
        await database.log.checkpoint("other"),
    ]).toEqual([kept, undefined]);
    await database.log.compact(now + 1, now);
    expect(
        (await database.log.read({ tables: [note], after: kept })).changes.map(
            (change) => change.operation,
        ),
    ).toEqual(["update"]);

    // compact past an expired and a dropped checkpoint, then again past a reading
    await database.log.compact(now + 1, now + 120_000);
    await database.transaction((transaction) =>
        transaction.insert(reading).values({ id: "r", scope: "inbox", value: 1 }).execute(),
    );
    await database.log.compact(now + 1, now + 120_000);
    expect([
        await database.log.checkpoint("subscription"),
        await refusal(database.log.read({ tables: [note], after: kept })),
    ]).toEqual([
        kept,
        [
            "NOT_FOUND",
            "CHANGES_NOT_FOUND",
            `changes after '${kept}' not found: they were compacted, so list the tables again`,
        ],
    ]);
    await database.log.drop("subscription");
    expect(
        await database.all(sql`SELECT name FROM ${sql.relation("__destack_log_checkpoint")}`),
    ).toEqual([]);
});

test("bound transactions by position", async () => {
    const { database } = await open();

    // write two changes in one transaction
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    const before = (await database.log.position()).sequence;
    await database.transaction(async (transaction) => {
        await transaction.update(note).set({ subtitle: "u" }).where(eq(note.id, "a"));
        await transaction.update(note).set({ title: "v" }).where(eq(note.id, "a"));
    });

    // read the positions and times of each entry
    const bounds = await database.log.bounds(before + 1);
    expect([bounds.before, bounds.after, bounds.startedAt <= bounds.committedAt]).toEqual([
        before,
        before + 4,
        true,
    ]);
});

test("log unscoped tables by database", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // refuse writing the rows while the log has no scope
    const unscoped = await TestDatabase.create([setting], { environment: world });
    onTestFinished(() => unscoped.close());
    await unscoped.database.migrate([setting], { scope: TEST_SCOPE });
    await unscoped.database.run(
        sql`UPDATE ${sql.relation(LOG_EPOCH)} SET scope = NULL WHERE slot = 1`,
    );
    const unscopedWrite = await unscoped.database
        .transaction((transaction) =>
            transaction.insert(setting).values({ name: "theme", value: "dark" }).execute(),
        )
        .then(
            () => undefined,
            (error: unknown) => error,
        );
    expect(
        DatabaseError.is(unscopedWrite) && unscopedWrite.cause instanceof Error
            ? [unscopedWrite.reason, unscopedWrite.cause.message]
            : unscopedWrite,
    ).toEqual(["QUERY_BROKEN", "the database has no scope for the rows of destack__db__setting"]);

    // file every change under the scope the database was created with
    const scoped = await TestDatabase.create([setting], { environment: world });
    onTestFinished(() => scoped.close());
    await scoped.database.migrate([setting], { scope: "space-a" });
    await scoped.database.transaction((transaction) =>
        transaction.insert(setting).values({ name: "theme", value: "dark" }).execute(),
    );
    await scoped.database.transaction(
        async (transaction) =>
            await transaction
                .update(setting)
                .set({ value: "light" })
                .where(eq(setting.name, "theme")),
    );
    await scoped.database.transaction((transaction) =>
        transaction.delete(setting).where(eq(setting.name, "theme")).execute(),
    );
    const changes = await scoped.database.log.read({ tables: [setting], after: 0 });
    expect(changes.changes.map((change) => [change.operation, change.scope])).toEqual([
        ["insert", "space-a"],
        ["update", "space-a"],
        ["delete", "space-a"],
    ]);
});

test("migrate after a rolled back log", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // create the log and the table in a transaction that rolls back
    const storage = await TestDatabase.create([setting], { environment: world });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const rolledBack = await database
        .transaction(async (transaction) => {
            await transaction.migrate([setting], { scope: "space-a" });
            throw new Error("roll back");
        })
        .catch((error: unknown) => (error instanceof Error ? error.message : "unknown"));

    // migrate the table again without a log
    await database.migrate([setting], { scope: TEST_SCOPE });
    expect({ rolledBack, tables: await database.unapplied([setting]) }).toEqual({
        rolledBack: "roll back",
        tables: [],
    });
});

test("log after late log creation", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // stamp a transaction before the log exists, create the log, then write a logged row
    const storage = await TestDatabase.create([setting], { environment: world });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.transaction(async (transaction) => {
        await transaction.migrate([setting], { scope: "space-a" });
        await transaction.insert(setting).values({ name: "theme", value: "dark" });
    });

    // log the write under its transaction
    const changes = await database.log.read({ tables: [setting], after: 0 });
    expect(changes.changes.map((change) => [change.operation, change.scope])).toEqual([
        ["insert", "space-a"],
    ]);
});

test("log append-only inserts only", async () => {
    const { database } = await open();

    // insert two readings, delete the first and try to change the second
    await database.transaction((transaction) =>
        transaction
            .insert(reading)
            .values([
                { id: "a", scope: "inbox", value: 1 },
                { id: "b", scope: "inbox", value: 2 },
            ])
            .execute(),
    );
    await database.transaction((transaction) =>
        transaction.delete(reading).where(eq(reading.id, "a")).execute(),
    );
    const updated = await database
        .transaction((transaction) =>
            transaction.update(reading).set({ value: 3 }).where(eq(reading.id, "b")).execute(),
        )
        .then(
            () => "updated",
            (error: unknown) => String(error instanceof Error ? (error.cause ?? error) : error),
        );

    // log both insertions and no deletion, and leave the second reading unchanged
    const logged = await database.log.read({ tables: [reading], after: 0 });
    const kept = await database.select({ id: reading.id, value: reading.value }).from(reading);
    expect([
        logged.changes.map((change) => [change.operation, change.key]),
        updated.includes(`append-only table: ${reading[TABLE].sqlName}`),
        kept,
    ]).toEqual([
        [
            ["insert", { id: "a" }],
            ["insert", { id: "b" }],
        ],
        true,
        [{ id: "b", value: 2 }],
    ]);
});

test("read a scope's latest position", async () => {
    // write a note and a revision in the inbox, then a note in the archive
    const { database, clock } = await open();
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "n" })
            .execute(),
    );
    const noted = await database.log.position();
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(revision)
                .values({ scope: "inbox", noteId: "n", number: 1, title: "R" }),
    );
    const revised = await database.log.position();
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "m", scope: "archive" })
            .execute(),
    );
    const archived = await database.log.position();
    const changed = {
        notes: await database.log.latest([note], ["inbox"]),
        both: await database.log.latest([note, revision], ["inbox"]),
        archive: await database.log.latest([note], ["archive"]),
        none: await database.log.latest([], ["inbox"]),
        mine: await database.transaction(async (transaction) => {
            // leave out the transaction's uncommitted write
            await transaction.insert(note).values({ ...first, id: "o" });

            return await transaction.log.latest([note], ["inbox"]);
        }),
    };

    // place the inbox's notes at the log start once compaction removed the notes' changes
    const before = await database.log.position();
    await database.log.compact(clock.now() + 1000, clock.now());
    expect({ ...changed, compacted: await database.log.latest([note], ["inbox"]) }).toEqual({
        notes: noted,
        both: revised,
        archive: archived,
        none: { ...archived, sequence: 0 },
        mine: noted,
        compacted: before,
    });
});

test("cache the log position", async () => {
    const { database, simulation } = await open();
    const counted = async () => {
        const before = await Recording.read(simulation.telemetry);
        const { sequence } = await database.log.position();

        return {
            sequence,
            statements: (await Recording.read(simulation.telemetry))
                .since(before)
                .count(TestDatabase.statements(database)),
        };
    };

    // listen to other writers' commits as a serving store does, catch up once, then read the position
    await database.log.listening();
    await database.log.position();
    await database.log.position();
    const warm = await counted();

    // commit an unlogged lease, then a logged note
    await database.transaction((transaction) =>
        transaction.insert(lease).values({ name: "a", expiresAt: 1 }).execute(),
    );
    const afterLease = await counted();
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    const afterNote = await counted();

    // read the position from the watch
    expect({ warm, afterLease, afterNote }).toEqual({
        warm: { sequence: 0, statements: 0 },
        afterLease: { sequence: 0, statements: 0 },
        afterNote: { sequence: 3, statements: 0 },
    });
});

onSqlite("log an update's old values, skip a no-op and log a move as two entries", async () => {
    const { database } = await open();
    const entries = async () =>
        await database.execute(
            sql`SELECT operation, key, "row", previous FROM ${sql.relation("__destack_log")} WHERE "table" = 'destack__db__note' ORDER BY sequence`,
            schema.object({
                operation: schema.string(),
                key: schema.string(),
                row: schema.string(),
                previous: schema.nullable(schema.string()),
            }),
        );
    const update = (
        values: Parameters<ReturnType<typeof database.update<typeof note>>["set"]>[0],
        id = "a",
    ) =>
        database.transaction((transaction) =>
            transaction.update(note).set(values).where(eq(note.id, id)).execute(),
        );

    // insert a note, retitle it with a subtitle, set the same title again, then move it to another key
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    await update({ title: "Second", subtitle: "Sub" });
    await update({ title: "Second" });
    await update({ id: "b" });

    // log the old values the row image diff finds by JSON value and type
    expect(await entries()).toEqual([
        { operation: "insert", key: '["a"]', row: loggedNote("a", "First", null), previous: null },
        {
            operation: "update",
            key: '["a"]',
            row: loggedNote("a", "Second", "Sub"),
            previous: '{"title":"First","subtitle":null}',
        },
        {
            operation: "delete",
            key: '["a"]',
            row: loggedNote("a", "Second", "Sub"),
            previous: null,
        },
        {
            operation: "insert",
            key: '["b"]',
            row: loggedNote("b", "Second", "Sub"),
            previous: null,
        },
    ]);
});

onSqlite("read the position again after another connection commits", async () => {
    const { storage, database, simulation } = await open("file");
    const other = await storage.connect(changeTables);
    onTestFinished(() => other.close());
    const counted = async () => {
        const before = await Recording.read(simulation.telemetry);
        const { sequence } = await database.log.position();

        return {
            sequence,
            statements: (await Recording.read(simulation.telemetry))
                .since(before)
                .count(TestDatabase.statements(database)),
        };
    };

    // read the position twice without listening, the second time by the file's data version
    const cold = await counted();
    const warm = await counted();

    // commit a note through the other connection, then one through this connection
    await other.transaction((transaction) => transaction.insert(note).values(first).execute());
    const theirs = await counted();
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "b" })
            .execute(),
    );
    const own = await counted();

    // read the head again once the data version shows the other commit, and know the own commit's head
    expect({ cold, warm, theirs, own }).toEqual({
        cold: { sequence: 0, statements: 1 },
        warm: { sequence: 0, statements: 0 },
        theirs: { sequence: 3, statements: 1 },
        own: { sequence: 6, statements: 0 },
    });
});

test("read a range past the watch", async () => {
    const { storage, database } = await open("file");
    const other = await storage.connect(changeTables);
    onTestFinished(() => other.close());

    // commit a note while listening
    await database.log.listening();
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());
    const own = await database.log.position();

    // commit through the other connection, then read the range
    await other.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "b" })
            .execute(),
    );
    const theirs = await other.log.position();
    const changes = await database.log.range(
        { tables: [note], after: own.sequence },
        theirs.sequence,
    );

    // expect the other connection's change
    expect(changes.map((change) => [change.sequence, change.key])).toEqual([
        [theirs.sequence - 1, { id: "b" }],
    ]);
});

test("reread after append-only deletes", async () => {
    const { storage, database } = await open("file");
    const other = await storage.connect(changeTables);
    onTestFinished(() => other.close());
    const name = reading[TABLE].sqlName;
    await database.transaction((transaction) =>
        transaction.insert(reading).values({ id: "r", scope: "inbox", value: 1 }).execute(),
    );

    // listen to commits, then read the readings from the database
    await database.log.listening();
    const readings = async () => (await database.select().from(reading)).map((row) => row.id);
    const before = await readings();

    // delete the reading through the other connection, and wait until this connection receives it
    const { generation } = database.state.commits;
    await other.transaction((transaction) =>
        transaction.delete(reading).where(eq(reading.id, "r")).execute(),
    );
    await database.log.waitUntil(async (tables) => tables.has(name), AbortSignal.timeout(5000), {
        generation,
    });

    // read the readings anew without the deleted one
    expect({ before, after: await readings() }).toEqual({ before: ["r"], after: [] });
});

/** Test against PostgreSQL alone, as the file tests its own connector or host. */
const onPostgresql = testOn("postgresql");

/** The concurrent writers of the PostgreSQL numbering test: four per pool, filling both pools. */
const WRITERS = 8;

/** The commits each writer makes. */
const COMMITS = 10;

/** Open a migrated test database in a world of its own. */
async function openMigrated() {
    const simulation = testSimulation();
    const storage = await TestDatabase.create(changeTables, {
        environment: simulation.environment("test"),
    });
    onTestFinished(() => storage.close());
    await storage.database.migrate(changeTables, { scope: TEST_SCOPE });

    return { storage, database: storage.database };
}

onPostgresql("order postgresql changes by commit, not by write", async () => {
    const { database } = await openMigrated();

    // write first in a transaction that commits last
    const released = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    const late = database.transaction(async (transaction) => {
        await transaction.insert(note).values({ ...first, id: "late" });
        written.resolve();
        await released.promise;
    });
    await written.promise;
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values({ ...first, id: "early" })
            .execute(),
    );

    // hide the uncommitted write, then order it after the earlier commit
    const before = await database.log.read({ tables: [note], after: 0 });
    expect(before.changes.map((change) => change.key)).toEqual([{ id: "early" }]);
    released.resolve();
    await late;
    const after = await database.log.read({ tables: [note], after: before.sequence });
    expect(after.changes.map((change) => change.key)).toEqual([{ id: "late" }]);
});

onPostgresql(
    "commit both of two postgresql transactions that read a row together and append to it, running the later again",
    async () => {
        const { database } = await openMigrated();
        await database.transaction((transaction) =>
            transaction.insert(note).values(first).execute(),
        );

        // read the row in both before either commits, and append to the title read
        const both = Promise.withResolvers<void>();
        let reads = 0;
        const append = (suffix: string) =>
            database.commit(async (transaction) => {
                const [row] = await transaction.read(note).findMany({ where: { id: "a" } });
                if (row === undefined) {
                    throw new TypeError("the note is missing");
                }
                reads += 1;
                if (reads === 2) {
                    both.resolve();
                }
                await both.promise;
                await transaction.write({
                    table: note,
                    before: row,
                    after: { ...row, title: row.title + suffix },
                });
            });
        await Promise.all([append("!"), append("?")]);

        // commit both appends in one of the two orders, the later one read again
        const [row] = await database
            .select({ title: note.title })
            .from(note)
            .where(eq(note.id, "a"));
        expect([[{ title: "First!?" }], [{ title: "First?!" }]]).toContainEqual([row]);
    },
);

onPostgresql(
    "run a postgresql update that lost to a concurrent commit again after it, its write last",
    async () => {
        const { database } = await openMigrated();
        await database.transaction((transaction) =>
            transaction.insert(note).values(first).execute(),
        );

        // commit both of two concurrent updates, the one losing the race again after the other
        const released = Promise.withResolvers<void>();
        const read = Promise.withResolvers<void>();
        const late = database.transaction(async (transaction) => {
            await transaction.select().from(note).where(eq(note.id, "a"));
            read.resolve();
            await released.promise;
            await transaction.update(note).set({ title: "Late" }).where(eq(note.id, "a"));
        });
        await read.promise;
        await database.transaction((transaction) =>
            transaction.update(note).set({ title: "Early" }).where(eq(note.id, "a")).execute(),
        );
        released.resolve();
        await late;

        // keep the later update's title, written after the earlier commit
        expect(
            await database.select({ title: note.title }).from(note).where(eq(note.id, "a")),
        ).toEqual([{ title: "Late" }]);
    },
);

onPostgresql(
    "number concurrent postgresql commits of two pools without gaps, each key's changes in commit order, at once for their writer",
    async () => {
        const { storage } = await openMigrated();
        const other = await storage.connect(changeTables);
        await storage.database.transaction((transaction) =>
            transaction
                .insert(note)
                .values({ ...first, editedAt: 0 })
                .execute(),
        );

        // follow every change from the start through the other pool
        const total = 1 + WRITERS * COMMITS * 2;
        const followed: Change[] = [];
        const stopping = new AbortController();
        onTestFinished(() => stopping.abort());
        const following = (async () => {
            const selection = { tables: [note, revision], after: 0 };
            for await (const page of other.log.follow(selection, stopping.signal)) {
                followed.push(...page.changes);
                if (followed.length >= total) {
                    return;
                }
            }
        })();

        // commit from both pools at once, each counting the shared note up with a revision
        const committing = Promise.all(
            Array.from({ length: WRITERS }, async (_, writer) => {
                const database = writer % 2 === 0 ? storage.database : other;
                for (let number = 0; number < COMMITS; number++) {
                    await database.transaction(
                        async (transaction) => {
                            await transaction
                                .update(note)
                                .set({ editedAt: sql`${note.editedAt} + 1` })
                                .where(eq(note.id, "a"));
                            await transaction.insert(revision).values({
                                scope: "inbox",
                                noteId: `writer-${writer}`,
                                number,
                                title: "Counted",
                            });
                        },
                        { isolationLevel: "read committed" },
                    );
                }
            }),
        );
        await committing;

        // read the last commit through its writer's pool
        const commits = 1 + WRITERS * COMMITS;
        expect((await storage.database.log.position()).sequence).toBe(total + 2 * commits);

        // number each entry once without gaps
        await following;
        const numbered = [
            2,
            ...Array.from({ length: WRITERS * COMMITS }, (_, index) => [
                3 + 4 * index + 2,
                3 + 4 * index + 3,
            ]).flat(),
        ];
        expect(followed.map((change) => change.sequence)).toEqual(numbered);

        // place each later update of the shared note at a higher position, with its higher count
        const counts = followed.flatMap((change) =>
            Change.of(change, note) ? [Change.after(change)?.editedAt] : [],
        );
        expect(counts).toEqual(Array.from({ length: WRITERS * COMMITS + 1 }, (_, index) => index));
    },
);

test("list a caller's committed requests through a sequence", async () => {
    const { database } = await open();

    // commit two requests for alice and one for bob, recording the sequence after the first
    await database.transaction(async (transaction) => {
        transaction.log.record({ caller: "alice", request: "req-1", results: ["ok"], steps: [] });
        await transaction.insert(note).values({ ...first, id: "a" });
    });
    const afterFirst = (await database.log.position()).sequence;
    await database.transaction(async (transaction) => {
        transaction.log.record({ caller: "bob", request: "req-bob", results: ["ok"], steps: [] });
        await transaction.insert(note).values({ ...first, id: "b" });
    });
    await database.transaction(async (transaction) => {
        transaction.log.record({ caller: "alice", request: "req-2", results: ["ok"], steps: [] });
        await transaction.insert(note).values({ ...first, id: "c" });
    });
    const afterAll = (await database.log.position()).sequence;

    // return only matching committed requests for the caller at or before the sequence, in commit order
    expect({
        empty: await database.log.requests("alice", [], afterAll),
        throughFirst: await database.log.requests(
            "alice",
            ["req-2", "req-1", "missing"],
            afterFirst,
        ),
        throughAll: await database.log.requests(
            "alice",
            ["req-2", "req-1", "req-bob", "missing"],
            afterAll,
        ),
    }).toEqual({
        empty: [],
        throughFirst: ["req-1"],
        throughAll: ["req-1", "req-2"],
    });
});

test("end follow without a failed tail read when its connection closes", async () => {
    const { database, simulation } = await open();
    await database.transaction((transaction) => transaction.insert(note).values(first).execute());

    // start following, read the first page, then close the connection underneath
    const seen: number[] = [];
    const firstSeen = Promise.withResolvers<void>();
    const following = (async () => {
        for await (const page of database.log.follow(
            { tables: [note], after: 0 },
            new AbortController().signal,
        )) {
            seen.push(...page.changes.map((change) => change.sequence));
            firstSeen.resolve();
        }
    })();
    await firstSeen.promise;
    const ended = refusal(following);
    await database.close();

    // end with the closed connection and without recording a failed tail read span
    const failedReads = simulation.telemetry.spans.filter(
        (span) => span.name === "destack.log.read" && span.attributes["error.type"] !== undefined,
    );
    expect({ seen: seen.length, ended: await ended, failedReads: failedReads.length }).toEqual({
        seen: 1,
        ended: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            "the connection is unavailable: closing or closed",
        ],
        failedReads: 0,
    });
});
