import { expect, onTestFinished, testOn, vi } from "@destack/test";
import init from "@sqlite.org/sqlite-wasm";
import { SpanPath } from "@destack/environment";
import { asc, eq, sql, TABLE } from "../index.ts";
import { DatabaseConnection } from "../database/connection.ts";
import { WasmClient } from "./client.ts";
import { connectWasmSqlite } from "./connection.ts";
import { changeTables, note } from "../log/test/fixture.ts";
import { testSimulation } from "@destack/test/world";
import { TEST_SCOPE } from "../test/database.ts";

/** Test against SQLite alone, as the file tests its own connector or host. */
const onSqlite = testOn("sqlite");

onSqlite("load the runtime again after a failed load", async () => {
    // fail the realm's first load, then open a database
    const world = testSimulation().environment("test");
    vi.spyOn(world.scheduler, "run").mockRejectedValueOnce(new TypeError("runtime is unavailable"));
    await expect(WasmClient.memory(world)).rejects.toThrow("runtime is unavailable");
    const client = await WasmClient.memory(world);
    onTestFinished(() => client.close());
    expect(client).toBeInstanceOf(WasmClient);
});

onSqlite(
    "declare, log and query tables on SQLite WebAssembly, as a browser's database does",
    async () => {
        // run in a world of its own
        const world = testSimulation().environment("test");

        // connect to an in-memory database
        const sqlite = await init();
        const client = new WasmClient(new sqlite.oo1.DB(":memory:"), world);
        const database = connectWasmSqlite(client, changeTables, {
            name: "memory",
            environment: world,
        });
        onTestFinished(() => database.close());

        // migrate the tables and log a write
        await database.migrate(changeTables, { scope: TEST_SCOPE });
        const values = {
            id: "a",
            title: "First",
            scope: "inbox",
            subtitle: null,
            views: 9_007_199_254_740_993n,
            labels: ["draft"],
            editedAt: 1790244000123,
            attachment: new Uint8Array([1, 2, 3]),
        };
        await database.transaction((transaction) =>
            transaction.insert(note).values(values).execute(),
        );
        expect((await database.log.position()).sequence).toBe(3);

        // read exact values back
        const [row] = await database.select().from(note).orderBy(asc(note.id));
        expect(row).toEqual(values);

        // roll back a failing transaction
        await expect(
            database.transaction(async (transaction) => {
                await transaction.update(note).set({ title: "Changed" }).where(eq(note.id, "a"));
                throw new Error("undo");
            }),
        ).rejects.toThrow("undo");
        expect(await database.select({ title: note.title }).from(note)).toEqual([
            { title: "First" },
        ]);
    },
);

onSqlite(
    "prepare each statement text of a browser database once, reading its rows each run",
    async () => {
        // follow the statements a browser database prepares
        const world = testSimulation().environment("test");
        const sqlite = await init();
        const database = new sqlite.oo1.DB(":memory:");
        const prepare = vi.spyOn(database, "prepare");
        const client = new WasmClient(database, world);
        onTestFinished(() => client.close());

        // read the same text twice with other values
        const first = await client.values("SELECT ? + 1", [1]);
        const second = await client.values("SELECT ? + 1", [41]);

        // expect both reads answered by one prepared statement
        expect({ first, second, prepared: prepare.mock.calls.length }).toEqual({
            first: [[2]],
            second: [[42]],
            prepared: 1,
        });
    },
);

onSqlite("checkpoint a browser database once its reads and commits rest", async () => {
    // follow the statements a browser database runs
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const sqlite = await init();
    const database = new sqlite.oo1.DB(":memory:");
    const exec = vi.spyOn(database, "exec");
    const client = new WasmClient(database, world);
    onTestFinished(() => client.close());
    const checkpoints = () =>
        exec.mock.calls
            .map(([statement]): unknown => statement)
            .filter(
                (statement) => typeof statement === "string" && statement.startsWith("PRAGMA wal"),
            );

    // commit twice in a burst, then read past their rest
    const commit = () =>
        client.turn((turn) =>
            turn.transact("immediate", async (query) => await query.run("SELECT 1", [])),
        );
    await commit();
    await commit();
    const committed = world.clock.now();
    await simulation.jump(committed + 200);
    const reading = Promise.withResolvers<void>();
    const read = client.turn(async () => await reading.promise);
    await simulation.jump(committed + 600);

    // end the read, then let it rest
    reading.resolve();
    await read;
    await simulation.jump(committed + 800);
    const during = checkpoints().length;
    await simulation.jump(committed + 1100);

    // expect one checkpoint after the read, and none before
    expect({ during, after: checkpoints() }).toEqual({
        during: 0,
        after: ["PRAGMA wal_checkpoint(TRUNCATE)"],
    });
});

onSqlite("copy one migrated template into each empty database, each with its own log", async () => {
    // open two empty databases over one map of images
    const world = testSimulation().environment("test");
    const images = new Map<string, Promise<Uint8Array>>();
    const open = async (name: string) => {
        const database = connectWasmSqlite(await WasmClient.memory(world), changeTables, {
            name,
            environment: world,
            images,
        });
        onTestFinished(() => database.close());

        return database;
    };
    const first = await open("first");
    const second = await open("second");

    // migrate both as replicas with local tables
    const options = {
        isReplica: true,
        replicated: new Set([note[TABLE].sqlName]),
        scope: TEST_SCOPE,
    };
    const plans = [
        await first.migrate(changeTables, options),
        await second.migrate(changeTables, options),
    ];
    const stamp = await DatabaseConnection.stamp(
        changeTables,
        { ...options, others: [] },
        "sqlite",
        world,
    );

    // read each database's tables and log identity
    const describe = async (database: typeof first) => ({
        tables: await database.all(sql`SELECT type, name, sql FROM sqlite_schema ORDER BY name`),
        log: await database.all(sql`SELECT log FROM __destack_log_epoch`),
    });
    const [left, right] = [await describe(first), await describe(second)];

    // expect one image under the declaration's stamp, copied twice without steps, the same tables and two logs
    expect({
        images: [...images.keys()],
        steps: plans.map((plan) => plan.steps.length),
        isSame: JSON.stringify(left.tables) === JSON.stringify(right.tables),
        isLogged: left.log.length === 1 && right.log.length === 1,
        isDistinct: JSON.stringify(left.log) !== JSON.stringify(right.log),
    }).toEqual({ images: [stamp], steps: [0, 0], isSame: true, isLogged: true, isDistinct: true });

    // write and log in both alike
    const values = {
        id: "a",
        title: "First",
        scope: "inbox",
        subtitle: null,
        views: 1n,
        labels: [],
        editedAt: 1790244000123,
        attachment: new Uint8Array(),
    };
    const positions = [];
    for (const database of [first, second]) {
        await database.transaction((transaction) =>
            transaction.insert(note).values(values).execute(),
        );
        positions.push((await database.log.position()).sequence);
    }
    expect(positions[0]).toBe(positions[1]);
});

onSqlite("throw a failed step without a console warning", async () => {
    // open an in-memory database with one row, watching the console
    const world = testSimulation().environment("test");
    const client = await WasmClient.memory(world);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    await client.run("CREATE TABLE note (id TEXT PRIMARY KEY)", []);
    await client.run("INSERT INTO note (id) VALUES (?)", ["a"]);

    // insert the row again: it throws without a warning
    const inserted = client.run("INSERT INTO note (id) VALUES (?)", ["a"]);
    await expect(inserted).rejects.toMatchObject({
        name: "SQLite3Error",
        message:
            "SQLITE_CONSTRAINT_PRIMARYKEY: sqlite3 result code 1555: UNIQUE constraint failed: note.id",
        resultCode: 1555,
    });
    expect(warn.mock.calls).toEqual([]);
});

onSqlite("open a file-backed browser database with coalesced WAL storage", async () => {
    // open a file-backed WASM SQLite database and migrate its tables
    const world = testSimulation().environment("test");
    const client = await WasmClient.file("client-test-file.db", world);
    const database = connectWasmSqlite(client, changeTables, {
        name: "file",
        environment: world,
    });
    await database.migrate(changeTables, { scope: TEST_SCOPE });

    // write one row and close inside a span so coalesced WAL writes flush to storage
    let title: string | undefined;
    const entered = SpanPath.enter(world.telemetry.context.active(), "write");
    await world.telemetry.context.with(entered, async () => {
        try {
            await database.transaction((transaction) =>
                transaction
                    .insert(note)
                    .values({
                        id: "a",
                        title: "File",
                        scope: "inbox",
                        subtitle: null,
                        views: 1n,
                        labels: [],
                        editedAt: 1790244000123,
                        attachment: new Uint8Array(),
                    })
                    .execute(),
            );
            const [row] = await database.select({ title: note.title }).from(note);
            title = row?.title;
        } finally {
            await database.close();
        }
    });
    const totals = SpanPath.totals(entered);
    expect({
        title,
        isWritten: Number(totals["destack.storage.write.count"] ?? 0) > 0,
        isSized: Number(totals["destack.storage.write.bytes"] ?? 0) > 0,
    }).toEqual({ title: "File", isWritten: true, isSized: true });
});

onSqlite("create a session log's triggers at a table's first committed write", async () => {
    // open a session-logged database
    const world = testSimulation().environment("test");
    const database = connectWasmSqlite(await WasmClient.file("deferred.db", world), changeTables, {
        name: "deferred",
        log: "session",
        environment: world,
    });
    onTestFinished(() => database.close());
    await database.migrate(changeTables, { scope: TEST_SCOPE });
    const triggers = async () => {
        const [row] = await database.values(
            sql`SELECT count(*) FROM sqlite_temp_schema WHERE type = 'trigger'`,
        );

        return Number(row?.[0]);
    };
    const opened = await triggers();

    // roll back a first write
    await expect(
        database.transaction(async (transaction) => {
            await transaction.insert(note).values(noteRow("note-lost")).execute();
            throw new Error("roll back");
        }),
    ).rejects.toEqual(new Error("roll back"));
    const afterRollback = await triggers();

    // roll back a savepoint's first write inside a kept transaction
    await database.transaction(async (transaction) => {
        await expect(
            transaction.transaction(async (savepoint) => {
                await savepoint.insert(note).values(noteRow("note-undone")).execute();
                throw new Error("roll back the savepoint");
            }),
        ).rejects.toEqual(new Error("roll back the savepoint"));
    });
    const afterSavepoint = await triggers();

    // write again
    await database.transaction((transaction) =>
        transaction.insert(note).values(noteRow("note-kept")).execute(),
    );
    const position = await database.log.position();
    expect({
        opened,
        afterRollback,
        afterSavepoint,
        kept: await triggers(),
        sequence: position.sequence,
    }).toEqual({ opened: 0, afterRollback: 0, afterSavepoint: 0, kept: 3, sequence: 3 });
});

onSqlite("write before a stored database migrates", async () => {
    // store a database, then open it again
    const world = testSimulation().environment("test");
    const open = async () => {
        const client = await WasmClient.file("stored.db", world);
        const database = connectWasmSqlite(client, changeTables, {
            name: "stored",
            log: "session",
            environment: world,
        });
        onTestFinished(() => database.close());

        return database;
    };
    const stored = await open();
    await stored.migrate(changeTables, { scope: TEST_SCOPE });
    await writeNote(stored, "note-stored");
    const before = await stored.log.position();
    await stored.close();
    const database = await open();
    const read = async () => {
        const triggers = await database.values(
            sql`SELECT name FROM sqlite_temp_schema WHERE type = 'trigger' ORDER BY name`,
        );
        const { epoch, sequence } = await database.log.position();

        return { triggers, epoch, sequence };
    };

    // write before the migration, and again after it
    await database.declareApplied(changeTables);
    await writeNote(database, "note-early");
    const early = await read();
    await database.migrate(changeTables, { scope: TEST_SCOPE });
    await writeNote(database, "note-late");
    const late = await read();

    // expect one new epoch, and the same triggers before and after the migration
    expect({
        isRenewed: early.epoch !== before.epoch,
        triggers: early.triggers.length,
        sequence: early.sequence,
        late,
    }).toEqual({
        isRenewed: true,
        triggers: 3,
        sequence: 3,
        late: { ...early, sequence: 6 },
    });
});

onSqlite("keep session change logs in memory, renewing the epoch on reopen", async () => {
    // compare durable vs session log writes across 20 transactions on file-backed WASM SQLite
    const world = testSimulation().environment("test");
    const measure = async (filename: string, log: "durable" | "session") => {
        const client = await WasmClient.file(filename, world);
        const database = connectWasmSqlite(client, changeTables, {
            name: filename,
            log,
            environment: world,
        });
        await database.migrate(changeTables, { scope: TEST_SCOPE });

        // run 20 writes inside a span so storage bytes capture the WAL flush on close
        const entered = SpanPath.enter(world.telemetry.context.active(), log);
        let identity = "";
        let epoch = "";
        await world.telemetry.context.with(entered, async () => {
            try {
                for (let i = 0; i < 20; i += 1) {
                    await database.transaction((transaction) =>
                        transaction
                            .insert(note)
                            .values({
                                id: `note-${i}`,
                                title: `Note ${i}`,
                                scope: "inbox",
                                subtitle: null,
                                views: BigInt(i),
                                labels: ["tag"],
                                editedAt: 1790244000123 + i,
                                attachment: new Uint8Array([i]),
                            })
                            .execute(),
                    );
                }
                const position = await database.log.position();
                expect(position.sequence).toBe(60);
                identity = position.log;
                epoch = position.epoch;
            } finally {
                await database.close();
            }
        });

        return {
            identity,
            epoch,
            bytes: Number(SpanPath.totals(entered)["destack.storage.write.bytes"] ?? 0),
        };
    };

    const durable = await measure("session-compare-durable.db", "durable");
    const session = await measure("session-compare-session.db", "session");

    // expect session logging to write significantly fewer bytes than durable logging
    expect(session.bytes).toBeLessThan(durable.bytes);

    // reopen the session database file: expect the same log at a new epoch, as its positions restart
    const reopened = connectWasmSqlite(
        await WasmClient.file("session-compare-session.db", world),
        changeTables,
        {
            name: "session-reopened",
            log: "session",
            environment: world,
        },
    );
    onTestFinished(() => reopened.close());
    await reopened.migrate(changeTables, { scope: TEST_SCOPE });
    await reopened.transaction((transaction) =>
        transaction
            .insert(note)
            .values({
                id: "note-reopened",
                title: "Reopened",
                scope: "inbox",
                subtitle: null,
                views: 21n,
                labels: [],
                editedAt: 1790244000999,
                attachment: new Uint8Array(),
            })
            .execute(),
    );
    const position = await reopened.log.position();
    expect({
        identity: position.log,
        isRenewed: position.epoch !== session.epoch,
        sequence: position.sequence,
    }).toEqual({ identity: session.identity, isRenewed: true, sequence: 3 });
});

/** Build a note row with an identifier. */
function noteRow(id: string) {
    return {
        id,
        title: id,
        scope: "inbox",
        subtitle: null,
        views: 0n,
        labels: [],
        editedAt: 1790244000123,
        attachment: new Uint8Array(),
    };
}

/** Write a note in a transaction. */
async function writeNote(database: DatabaseConnection, id: string): Promise<void> {
    await database.transaction((transaction) =>
        transaction.insert(note).values(noteRow(id)).execute(),
    );
}
