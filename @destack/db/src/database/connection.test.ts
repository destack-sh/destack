import { asc } from "../sql/index.ts";
import { Digest } from "@destack/schema";
import { expect, onTestFinished, refusal, test, testOn } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import init from "@sqlite.org/sqlite-wasm";
import { WasmClient } from "../browser/client.ts";
import { connectWasmSqlite } from "../browser/connection.ts";
import { note } from "../log/test/fixture.ts";
import { TestDatabase } from "../test/database.ts";
import { integer, text } from "../table/column.ts";
import { defineTable, TABLE, type Table } from "../table/table.ts";
import type { WriteOperation } from "./connection.ts";
import { post, remark, section } from "../dependent/test/fixture.ts";
import { testSimulation } from "@destack/test/world";
import { localState, readApplied, readTables, readState } from "../migration/state.ts";
import { STAMP, STATE } from "../log/format.ts";
import { sql } from "../sql/index.ts";
import { quote } from "../dialect/quote.ts";
import { relation } from "../table/namespace.ts";
import { LOG_CHECKPOINT, LOG_EPOCH } from "../log/schema.ts";
import { TEST_SCOPE } from "../test/database.ts";

/** The counters one upsert writes and one remove deletes. */
const COUNTERS = 201;

/** Order two pairs by their first text. */
function byName(left: readonly [string, string], right: readonly [string, string]): number {
    return left[0].localeCompare(right[0]);
}

/** Counters by owner and name. */
const counter = defineTable(
    "write_counter",
    {
        /** The space the counter lives in. */
        scope: text("scope").notNull(),
        /** The owner principal. */
        owner: text("owner").primaryKey(),
        /** The counter's name within its owner. */
        name: text("name").primaryKey(),
        /** The counted value. */
        value: integer("value").notNull(),
    },
    {
        log: {},
    },
);

/** One counter's row. */
const VISITS = { scope: "a", owner: "ada", name: "visits", value: 3 };

/** List tables by their SQL names. */
function sqlNames(tables: readonly Table[]): string[] {
    return tables.map((table) => table[TABLE].sqlName);
}

/** Build a count of Ada's counters at one value. */
function counters(count: number, value: number) {
    return Array.from({ length: count }, (_, index) => ({
        scope: "s",
        owner: "ada",
        name: `c${String(index).padStart(4, "0")}`,
        value,
    }));
}

/** Test against SQLite alone, as the file tests a connector of it. */
const onSqlite = testOn("sqlite");

test("upsert get and remove by key", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const storage = await TestDatabase.create([counter], {
        environment: simulation.environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    const read = () =>
        database.select().from(counter).orderBy(asc(counter.owner), asc(counter.name));

    // insert and update the counters
    await database.transaction(
        async (transaction) => await transaction.upsert(counter, counters(COUNTERS, 1)),
    );
    const inserted = await database.log.position();
    const bob = { scope: "s", owner: "bob", name: "c0000", value: 7 };
    await database.transaction(
        async (transaction) => await transaction.upsert(counter, [...counters(COUNTERS, 2), bob]),
    );
    const page = await database.log.read({ tables: [counter], after: inserted.sequence });
    expect([
        (await read()).map((row) => row.value),
        page.changes.map((change) => change.operation).toSorted(),
    ]).toEqual([
        [...counters(COUNTERS, 2).map(() => 2), 7],
        [...counters(COUNTERS, 2).map(() => "update"), "insert"].toSorted(),
    ]);

    // get Bob's counter, two of Ada's and a missing one in one statement
    const before = await Recording.read(simulation.telemetry);
    const found = await database.get(counter, [
        bob,
        ...counters(2, 0),
        { owner: "carol", name: "c0000" },
    ]);
    expect({
        rows: found.toSorted((left, right) =>
            JSON.stringify([left["owner"], left["name"]]) <
            JSON.stringify([right["owner"], right["name"]])
                ? -1
                : 1,
        ),
        statements: (await Recording.read(simulation.telemetry))
            .since(before)
            .count(TestDatabase.statements(database)),
    }).toEqual({ rows: [...counters(2, 2), bob], statements: 1 });

    // remove every row but one
    await database.transaction((transaction) => transaction.remove(counter, counters(COUNTERS, 0)));
    expect(await read()).toEqual([bob]);
});

test("list tables per write", async () => {
    // open posts and their remarks, sections declared later
    const storage = await TestDatabase.create([remark, post], {
        environment: testSimulation().environment("test"),
    });
    onTestFinished(() => storage.close());
    const { state } = storage.database;
    const cascade = (table: Table, operation: WriteOperation) =>
        [...state.cascade([table[TABLE].sqlName], operation)]
            .map((name) => name.replace("destack__db__", ""))
            .toSorted();
    const before = {
        insert: cascade(post, "INSERT"),
        delete: cascade(post, "DELETE"),
        section: cascade(section, "DELETE"),
    };
    state.declare([section]);

    // delete dependents and referencing rows only on a delete, reaching the later sections too
    expect({
        before,
        after: {
            insert: cascade(post, "INSERT"),
            update: cascade(post, "UPDATE"),
            delete: cascade(post, "DELETE"),
            section: cascade(section, "DELETE"),
        },
    }).toEqual({
        before: {
            insert: ["dependent_post"],
            delete: ["dependent_post", "dependent_remark"],
            section: ["dependent_section"],
        },
        after: {
            insert: ["dependent_post"],
            update: ["dependent_post"],
            delete: ["dependent_post", "dependent_remark", "dependent_section"],
            section: ["dependent_remark", "dependent_section"],
        },
    });
});

test("declare tables after opening", async () => {
    // open posts and their remarks, then migrate counters as another manager
    const storage = await TestDatabase.create([remark, post], {
        environment: testSimulation().environment("test"),
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const before = sqlNames(database.tables);
    await database.migrate([counter], { scope: TEST_SCOPE, manager: "counters" });

    // list the counters after the opened tables, in a transaction's connection over the same state too
    const opened = sqlNames([remark, post]);
    expect({
        before,
        after: sqlNames(database.tables),
        transaction: await database.transaction(async (transaction) =>
            sqlNames(transaction.tables),
        ),
    }).toEqual({
        before: opened,
        after: [...opened, ...sqlNames([counter])],
        transaction: [...opened, ...sqlNames([counter])],
    });
});

test("skip already applied declarations", async () => {
    // migrate counters, then migrate the same declaration again
    const simulation = testSimulation();
    const storage = await TestDatabase.create([], { environment: simulation.environment("test") });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const applied = await database.migrate([counter], { scope: TEST_SCOPE });
    const before = await Recording.read(simulation.telemetry);
    const again = await database.migrate([counter], { scope: TEST_SCOPE });

    // plan the first, then read only the table list and the stamp the second time
    expect({
        applied: applied.steps.length > 0,
        again: again.steps,
        statements: (await Recording.read(simulation.telemetry))
            .since(before)
            .count(TestDatabase.statements(database)),
    }).toEqual({ applied: true, again: [], statements: 2 });
});

onSqlite("skip a built declaration of released tables without describing it", async () => {
    // declare a released table and a source one, open one database on connections of each build
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const sqlite = await init();
    const client = new WasmClient(new sqlite.oo1.DB(":memory:"), world);
    const released = { package: { ...import.meta.destack.package, version: "2026.1.0" } };
    const tally = defineTable("connection_tally", { id: text("id").primaryKey() }, {}, released);
    const migrate = async (build: Digest, tables: readonly Table[]) => {
        const environment = { ...world, build };
        const database = connectWasmSqlite(client, tables, { name: "memory", environment });
        onTestFinished(() => database.close());
        const before = await Recording.read(simulation.telemetry);
        const plan = await database.migrate(tables, { scope: TEST_SCOPE });
        const recorded = (await Recording.read(simulation.telemetry)).since(before);

        return {
            applied: plan.steps.length > 0,
            described: recorded.spans.filter((span) => span.name === "destack.database.declare")
                .length,
        };
    };

    // describe a new build and a source table, and skip the same build of released tables unread
    const [first, second] = [Digest.parse("a".repeat(64)), Digest.parse("b".repeat(64))];
    expect([
        await migrate(first, [tally]),
        await migrate(first, [tally]),
        await migrate(second, [tally]),
        await migrate(second, [tally, counter]),
        await migrate(second, [tally, counter]),
    ]).toEqual([
        { applied: true, described: 1 },
        { applied: false, described: 0 },
        { applied: false, described: 1 },
        { applied: true, described: 1 },
        { applied: false, described: 1 },
    ]);
});

test("read each table's manager", async () => {
    // migrate counters under one manager and tallies under another
    const simulation = testSimulation();
    const storage = await TestDatabase.create([], { environment: simulation.environment("test") });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const tally = defineTable("connection_tally", { id: text("id").primaryKey() });
    await database.migrate([counter], { scope: TEST_SCOPE, manager: "counters" });
    await database.migrate([tally], { scope: TEST_SCOPE, manager: "tallies" });

    // read the managers alone, and from the whole applied states
    const { namespace } = database.state;
    const applied = await readState(database);
    const named = applied.map(
        (entry) => [localState(entry.state, namespace).table.name, entry.manager] as const,
    );
    expect({
        managers: (await readApplied(database, await readTables(database)))
            .map((each) => [each.table, each.manager] as const)
            .toSorted(byName),
        named: named.toSorted(byName),
    }).toEqual({
        managers: [
            [tally[TABLE].sqlName, "tallies"],
            [counter[TABLE].sqlName, "counters"],
        ],
        named: [
            [tally[TABLE].sqlName, "tallies"],
            [counter[TABLE].sqlName, "counters"],
        ],
    });
});

test("keep a log in its owner's scope", async () => {
    // migrate counters, then give the database the shape of format 7, whose log has no scope
    const simulation = testSimulation();
    const storage = await TestDatabase.create([], { environment: simulation.environment("test") });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate([counter], { scope: TEST_SCOPE });
    const { namespace } = database.state;
    const [checkpoint, epoch] = [LOG_CHECKPOINT, LOG_EPOCH].map((name) =>
        quote(relation(name, namespace)),
    );
    await database.executeScript(
        `ALTER TABLE ${checkpoint} DROP COLUMN wakes;\nUPDATE ${epoch} SET format = 'destack.db.database/7', scope = NULL`,
        new Set(),
    );

    // refuse reading it before its owner upgrades it, fill the owner's scope, then refuse another owner
    const outdated = await refusal(database.unapplied([counter]));
    await database.migrate([counter], { scope: "space-a" });
    const filled = await database.log.scope();
    const other = await refusal(database.migrate([counter], { scope: "space-b" }));
    expect({ outdated, filled, other }).toEqual({
        outdated: [
            "INTERNAL_SERVER_ERROR",
            "MIGRATION_BROKEN",
            "database of an older format is invalid: its owner has not migrated it to 'destack.db.database/8'",
        ],
        filled: "space-a",
        other: [
            "CONFLICT",
            "SCOPE_CONFLICT",
            "cannot migrate database of 'space-a': 'space-b' is another owner",
        ],
    });
});

test("open databases in format 7", async () => {
    // migrate counters, then give the checkpoints and the epoch the shape of format 7
    const simulation = testSimulation();
    const storage = await TestDatabase.create([], { environment: simulation.environment("test") });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate([counter], { scope: TEST_SCOPE });
    await database.log.forward([{ name: "set", tables: [counter], wakes: {} }], 0, 1);
    const { namespace } = database.state;
    const [checkpoint, epoch] = [LOG_CHECKPOINT, LOG_EPOCH].map((name) =>
        quote(relation(name, namespace)),
    );
    await database.executeScript(
        `ALTER TABLE ${checkpoint} DROP COLUMN wakes;\nUPDATE ${epoch} SET format = 'destack.db.database/7'`,
        new Set(),
    );

    // migrate the same declaration, adding the wakes and stamping the current format beside the logged scope
    const upgraded = await database.migrate([counter], { scope: TEST_SCOPE });
    expect({
        steps: upgraded.steps,
        checkpoints: await database.log.checkpointed(["set"]),
        epochs: await database.all(sql`SELECT format, scope FROM ${sql.relation(LOG_EPOCH)}`),
    }).toEqual({
        steps: [],
        checkpoints: new Map([["set", { sequence: 0, wakes: {} }]]),
        epochs: [{ format: "destack.db.database/8", scope: TEST_SCOPE }],
    });
});

test("open pre-manager databases", async () => {
    // migrate counters, then give the state and stamp tables the shape from before managers
    const simulation = testSimulation();
    const storage = await TestDatabase.create([], { environment: simulation.environment("test") });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate([counter], { scope: TEST_SCOPE });
    await database.transaction((transaction) =>
        transaction.insert(counter).values(VISITS).execute(),
    );
    const { namespace } = database.state;
    const [state, stamp] = [STATE, STAMP].map((name) => quote(relation(name, namespace)));
    await database.executeScript(`ALTER TABLE ${state} DROP COLUMN manager`, new Set());
    await database.executeScript(`DROP TABLE ${stamp}`, new Set());
    await database.executeScript(
        `CREATE TABLE ${stamp} (slot INTEGER PRIMARY KEY, digest TEXT NOT NULL)`,
        new Set(),
    );
    await database.executeScript(
        `INSERT INTO ${stamp} (slot, digest) VALUES (1, 'before')`,
        new Set(),
    );

    // migrate the same declaration, read its unapplied tables, then give it the old stamp alone once more
    const upgraded = await database.migrate([counter], { scope: TEST_SCOPE });
    const unapplied = await database.unapplied([counter]);
    await database.executeScript(`DROP TABLE ${stamp}`, new Set());
    await database.executeScript(
        `CREATE TABLE ${stamp} (slot INTEGER PRIMARY KEY, digest TEXT NOT NULL)`,
        new Set(),
    );
    const again = await database.migrate([counter], { scope: TEST_SCOPE });

    // change no table, keep its rows, and stamp the declaration for the database's manager
    expect({
        unapplied,
        steps: [upgraded.steps, again.steps],
        managers: (await readApplied(database, await readTables(database))).map((each) => [
            each.table,
            each.manager,
        ]),
        rows: await database.select().from(counter),
        stamps: await database.all(sql`SELECT manager FROM ${sql.relation(STAMP)}`),
    }).toEqual({
        unapplied: [],
        steps: [[], []],
        managers: [[counter[TABLE].sqlName, "database"]],
        rows: [VISITS],
        stamps: [{ manager: "database" }],
    });
});

onSqlite(
    "replicate the replicated tables again on a connection that finds them migrated",
    async () => {
        // migrate a table as a replica on one connection to a database
        const world = testSimulation().environment("test");
        const sqlite = await init();
        const client = new WasmClient(new sqlite.oo1.DB(":memory:"), world);
        const connect = () =>
            connectWasmSqlite(client, [note], { name: "memory", environment: world });
        const options = {
            isReplica: true,
            replicated: new Set([note[TABLE].sqlName]),
            scope: TEST_SCOPE,
        };
        const first = connect();
        await first.migrate([note], options);

        // open the database again, as a reloaded page does, finding the declaration stamped
        const second = connect();
        onTestFinished(() => second.close());
        const plan = await second.migrate([note], options);

        // expect no steps, and the table read as a replica on both connections
        expect({
            steps: plan.steps.length,
            first: first.replicates(note),
            second: second.replicates(note),
        }).toEqual({ steps: 0, first: true, second: true });
    },
);
