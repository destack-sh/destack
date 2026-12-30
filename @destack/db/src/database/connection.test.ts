import { asc } from "../sql/index.ts";
import { Digest, present } from "@destack/schema";
import { expect, onTestFinished, refusal, test, testOn } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import init from "@sqlite.org/sqlite-wasm";
import { WasmClient } from "../browser/client.ts";
import { connectWasmSqlite } from "../browser/connection.ts";
import { note } from "../log/test/fixture.ts";
import { TestDatabase } from "../test/database.ts";
import { integer, text } from "../table/column.ts";
import { index } from "../table/constraint.ts";
import { defineTable, TABLE, type Table } from "../table/table.ts";
import type { WriteOperation } from "./connection.ts";
import { post, remark, section } from "../dependent/test/fixture.ts";
import { testSimulation } from "@destack/test/world";
import { readApplied, readTables } from "../migration/state.ts";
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

/** List tables by their SQL names. */
function sqlNames(tables: readonly Table[]): string[] {
    return tables.map((table) => table[TABLE].sqlName);
}

/** Build a count of Ada's counters at one value. */
function counters(count: number, value: number) {
    return Array.from({ length: count }, (_, position) => ({
        scope: "s",
        owner: "ada",
        name: `c${String(position).padStart(4, "0")}`,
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

onSqlite("find the stamp in another order", async () => {
    // run a release build
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const sqlite = await init();
    const digest = Digest.parse("a".repeat(64));

    // migrate a database twice, the second time in reverse
    const plans = async (version: string) => {
        const client = new WasmClient(new sqlite.oo1.DB(":memory:"), world);
        const [first, second, ...local] = ["first", "second", "third", "fourth"].map((name) =>
            defineTable(
                `connection_${name}`,
                { id: text("id").primaryKey() },
                {},
                {
                    package: { ...import.meta.destack.package, version },
                },
            ),
        );
        const tables = [first, second].map((table) => present(table, "a declared table"));
        const environment = { ...world, build: digest };
        const database = connectWasmSqlite(client, tables, { name: version, environment });
        onTestFinished(() => database.close());
        const before = await Recording.read(simulation.telemetry);
        await database.migrate(tables, { scope: TEST_SCOPE, local });
        await database.migrate(tables.toReversed(), {
            scope: TEST_SCOPE,
            local: local.toReversed(),
        });
        const { spans } = (await Recording.read(simulation.telemetry)).since(before);

        return spans.filter((span) => span.name === "destack.database.plan").length;
    };

    // plan once each
    const { version } = import.meta.destack.package;
    expect({ release: await plans("2026.1.0"), source: await plans(version) }).toEqual({
        release: 1,
        source: 1,
    });
});

test("plan only changed tables", async () => {
    // declare a table, the same with an index, and the same with another log retention
    const simulation = testSimulation();
    const storage = await TestDatabase.create([], { environment: simulation.environment("test") });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const columns = { id: text("id").primaryKey(), note: text("note") };
    const plain = defineTable("connection_tally", columns);
    const indexed = defineTable("connection_tally", columns, {
        constraints: (tally) => [index("connection_tally_note").on(tally.note)],
    });
    const retained = defineTable("connection_tally", columns, {
        log: { retention: "history" },
    });
    const migrate = async (tally: Table) => {
        const plan = await database.migrate([counter, tally], { scope: TEST_SCOPE });

        return plan.steps.map((step) => [step.action, step.target]);
    };

    // change only the tally, once for each difference
    await migrate(plain);
    const target = `table/${plain[TABLE].sqlName}`;
    const noted = `${target}/index/destack__db__connection_tally_note`;
    expect([
        await migrate(indexed),
        await migrate(indexed),
        await migrate(plain),
        await migrate(retained),
    ]).toEqual([[["create", noted]], [], [["delete", noted]], [["update", `${target}/log`]]]);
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

    // read the manager of each table
    const applied = await readApplied(database, await readTables(database));
    expect(applied.map((each) => [each.table, each.manager] as const).toSorted(byName)).toEqual([
        [tally[TABLE].sqlName, "tallies"],
        [counter[TABLE].sqlName, "counters"],
    ]);
});

test("refuse another owner's migration", async () => {
    // migrate counters as one owner, then as another
    const simulation = testSimulation();
    const storage = await TestDatabase.create([], { environment: simulation.environment("test") });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate([counter], { scope: "space-a" });
    const other = await refusal(database.migrate([counter], { scope: "space-b" }));

    // expect the first owner kept, and the second refused
    expect({ owner: await database.log.scope(), other }).toEqual({
        owner: "space-a",
        other: [
            "CONFLICT",
            "SCOPE_CONFLICT",
            "cannot migrate database of 'space-a': 'space-b' is another owner",
        ],
    });
});

test("read no scope before the first migration", async () => {
    // read the scope before and after a migration
    const simulation = testSimulation();
    const storage = await TestDatabase.create([], { environment: simulation.environment("test") });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const before = await database.log.scopeMaybe();
    await database.migrate([counter], { scope: "space-a" });

    // expect none before the first migration, then its scope
    expect({ before, after: await database.log.scopeMaybe() }).toEqual({
        before: undefined,
        after: "space-a",
    });
});

onSqlite("skip each of two declarations a database meets, until a table changes", async () => {
    // declare one table, the same beside another, and the first with a column more
    const world = testSimulation().environment("test");
    const sqlite = await init();
    const client = new WasmClient(new sqlite.oo1.DB(":memory:"), world);
    const environment = { ...world, build: Digest.parse("a".repeat(64)) };
    const released = { package: { ...import.meta.destack.package, version: "2026.1.0" } };
    const next = { package: { ...import.meta.destack.package, version: "2026.1.1" } };
    const id = { id: text("id").primaryKey() };
    const tally = defineTable("connection_tally", id, {}, released);
    const total = defineTable("connection_total", id, {}, released);
    const grown = defineTable("connection_tally", { ...id, note: text("note") }, {}, next);
    const migrate = async (tables: readonly Table[]) => {
        const simulation = testSimulation();
        const database = connectWasmSqlite(client, tables, {
            name: "memory",
            environment: { ...environment, telemetry: simulation.telemetry },
        });
        onTestFinished(() => database.close());
        await database.migrate(tables, { scope: TEST_SCOPE });

        return simulation.telemetry.spans.some((span) => span.name === "destack.database.plan");
    };

    // plan each declaration once, and the first again after its table changed
    expect([
        await migrate([tally]),
        await migrate([tally, total]),
        await migrate([tally]),
        await migrate([tally, total]),
        await migrate([grown, total]),
        await migrate([tally, total]),
    ]).toEqual([true, true, false, false, true, true]);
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
