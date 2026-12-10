import { expect, onTestFinished, test, testOn } from "@destack/test";
import { BrowserContext } from "@destack/environment/browser";
import { TelemetryScope } from "@destack/telemetry";
import { testSimulation } from "@destack/test/world";
import { SimulatedTelemetry } from "@destack/environment/simulation";
import { asc, defineTable, sql, TABLE, text } from "../index.ts";
import { TestDatabase } from "../test/index.ts";

/** The notes a database keeps. */
const note = defineTable("telemetry_note", {
    /** The note's name. */
    id: text("id").primaryKey(),
    /** The note's text. */
    body: text("body").notNull(),
});

test("count statements and waits", async () => {
    // open a database on a recorded telemetry listening for commits, then insert a note and read it back
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const telemetry = new SimulatedTelemetry(world);
    const storage = await TestDatabase.create([note], {
        environment: { ...world, telemetry },
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.log.listening();
    const before = await telemetry.counts();
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "a", body: "first" }).execute(),
    );
    await database.select().from(note);

    // count each signal's records over the work, leaving out the seconds, which vary
    const grown: Record<string, number> = {};
    for (const [key, value] of Object.entries(await telemetry.counts())) {
        const growth = value - (before[key] ?? 0);
        if (!key.includes(".seconds") && growth !== 0) {
            grown[key] = growth;
        }
    }

    // expect the insert's transaction and the log compaction its first write makes due, each attempted once
    const name = database.state.name;
    const queued =
        database.dialect === "sqlite"
            ? {
                  "db.client.connection.wait_time.count": 3,
                  [`db.client.connection.wait_time.count.${name}`]: 3,
                  "destack.db.client.execution.duration.count": 3,
                  [`destack.db.client.execution.duration.count.${name}:INSERT:destack__db__telemetry_note`]: 1,
                  [`destack.db.client.execution.duration.count.${name}:SELECT:__destack_log`]: 1,
                  [`destack.db.client.execution.duration.count.${name}:SELECT:destack__db__telemetry_note`]: 1,
                  "destack.db.client.prepare.duration.count": 3,
                  [`destack.db.client.prepare.duration.count.${name}:INSERT:destack__db__telemetry_note`]: 1,
                  [`destack.db.client.prepare.duration.count.${name}:SELECT:__destack_log`]: 1,
                  [`destack.db.client.prepare.duration.count.${name}:SELECT:destack__db__telemetry_note`]: 1,
              }
            : {};
    const statements = {
        ...queued,
        "destack.cache.requests": database.dialect === "sqlite" ? 7 : 4,
        "destack.db.rows": 3,
        "destack.watch.wakes": 1,
        "db.client.operation.duration.count": 5,
        [`db.client.operation.duration.count.${name}:INSERT:destack__db__telemetry_note`]: 1,
        [`db.client.operation.duration.count.${name}:SELECT:__destack_log`]: 1,
        [`db.client.operation.duration.count.${name}:SELECT:destack__db__telemetry_note`]: 1,
        [`db.client.operation.duration.count.${name}:SELECT:__destack_log`]: 1,
        [`db.client.operation.duration.count.${name}:TRANSACTION`]: 2,
        "destack.transaction.run.duration.count": 2,
        [`destack.transaction.run.duration.count.${name}:database`]: 2,
    };

    // expect the commit's one wake, the read's cache miss and text number, each statement's rendering, SQLite's three statements prepared and executed once each, and its queue timing each turn
    expect(grown).toEqual(statements);
});

test("span a slow statement with its text, and count the rest on the enclosing span", async () => {
    // open a database on a recorded telemetry, then read a note and count far inside a span
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const telemetry = new SimulatedTelemetry(world);
    const storage = await TestDatabase.create([note], {
        environment: { ...world, telemetry },
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const scope = TelemetryScope.of(import.meta.destack.package, telemetry);
    const opened = telemetry.spans.length;
    const slow =
        "WITH RECURSIVE counted(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counted WHERE n < 1000000) SELECT count(*) AS total FROM counted";
    await scope.span("test.read", {}, async () => {
        await database
            .select({ id: note.id })
            .from(note)
            .where(sql`${note.id} = ${"a"}`);
        await database.all(sql.raw(slow));
        await database.executeScript("SELECT 1");
    });

    // span the slow count with its text, a network's round trip possibly slowing the script, and count all three by table
    const spans = telemetry.spans.slice(opened);
    const texts = spans
        .filter((span) => span.name === "WITH")
        .map((span) => [span.name, span.attributes["db.query.text"]]);
    const read = spans.find((span) => span.name === "test.read");
    expect({
        texts,
        statements: read?.attributes["db.client.operation.count"],
        tables: read?.attributes["destack.db.statement.shapes"],
    }).toEqual({
        texts: [["WITH", slow]],
        statements: 3,
        tables: "1 SELECT destack__db__telemetry_note, 1 WITH, 1 SCRIPT destack__db__telemetry_note",
    });
});

test("count each statement inside a transaction on the enclosing span", async () => {
    // open a database on a recorded telemetry, then read in a transaction inside a span
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const telemetry = new SimulatedTelemetry(world);
    const storage = await TestDatabase.create([note], {
        environment: { ...world, telemetry },
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const scope = TelemetryScope.of(import.meta.destack.package, telemetry);
    const opened = telemetry.spans.length;
    await scope.span("test.read", {}, async () => {
        await database.transaction(async (transaction) => {
            await transaction.select({ id: note.id }).from(note);
        });
        await database.commit(async (transaction) => {
            await transaction.view().read(note).findMany({});
            await transaction.write({ table: note, before: null, after: { id: "a", body: "b" } });
        });
    });

    // count the commit's insert among the statements on the enclosing span
    const read = telemetry.spans.slice(opened).find((span) => span.name === "test.read");
    expect(read?.attributes["db.client.operation.write.count"]).toEqual(1);
});

test("announce every write", async () => {
    // open a database with two notes, its commit watch listening
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create([note], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.insert(note).values([
        { id: "a", body: "first" },
        { id: "b", body: "second" },
    ]);
    const { commits } = database.state;
    await database.log.listening();

    // update a note through all without RETURNING, answering no rows, while waiting for its table
    const stop = new AbortController();
    const announced = commits.waitUntil(
        async (tables) => tables.has(note[TABLE].sqlName),
        stop.signal,
        commits.generation,
    );
    const answered = await database.all(
        sql`UPDATE ${note} SET body = 'updated' WHERE ${note.id} = 'a'`,
    );
    await announced;

    // announce the note's table and keep the update
    expect({
        answered,
        notes: await database.select().from(note).orderBy(asc(note.id)),
    }).toEqual({
        answered: [],
        notes: [
            { id: "a", body: "updated" },
            { id: "b", body: "second" },
        ],
    });
});

test("notify commit waiters", async () => {
    // open a database with a note, its commit watch listening
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create([note], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.insert(note).values([{ id: "a", body: "first" }]);
    await database.log.listening();

    // wait on the log while a checkpoint moves, then while the note changes
    const stop = new AbortController();
    const told: string[][] = [];
    const waiting = database.log.waitUntil(async (tables) => {
        told.push([...tables].toSorted());

        return tables.has(note[TABLE].sqlName);
    }, stop.signal);
    const { sequence } = await database.log.position();
    await database.log.move({ name: "reader", tables: [note] }, 0, sequence, world.clock.now());
    await database.all(sql`UPDATE ${note} SET body = 'updated' WHERE ${note.id} = 'a'`);
    await waiting;

    // leave out the first check, which runs before any commit
    expect(told.filter((tables) => tables.length > 0)).toEqual([[note[TABLE].sqlName]]);
});

test("split a transaction's time into statements and idle time", async () => {
    // open a database on a clock that moves only when the test moves it
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    let now = 0;
    const monotonic = { now: () => now };
    const environment = { ...world, telemetry: { ...world.telemetry, monotonic } };
    const storage = await TestDatabase.create([note], { environment, isMigrated: true });
    onTestFinished(() => storage.close());

    // write two notes, 5 ms passing between them
    await storage.database.transaction(async (transaction) => {
        await transaction.insert(note).values({ id: "a", body: "first" }).execute();
        now += 5;
        await transaction.insert(note).values({ id: "b", body: "second" }).execute();
    });

    // expect the 5 ms between the statements as idle time, none in the statements, on the last transaction
    const span = simulation.telemetry.spans.findLast(
        (each) => each.name === "destack.transaction.run",
    );
    expect({
        statements: span?.attributes["db.client.operation.duration"],
        idle: span?.attributes["destack.transaction.idle_time"],
    }).toEqual({ statements: 0, idle: 0.005 });
});

testOn("sqlite")(
    "time a statement's prepare once per text and its execution each run",
    async () => {
        // open a database on a host clock that moves a millisecond per reading
        await using simulation = testSimulation();
        const world = simulation.environment("test");
        let now = 0;
        const monotonic = { now: () => (now += 1) };
        const environment = { ...world, telemetry: { ...world.telemetry, monotonic } };
        const storage = await TestDatabase.create([note], { environment, isMigrated: true });
        onTestFinished(() => storage.close());

        // read the notes twice by the same text
        await storage.database.select().from(note);
        await storage.database.select().from(note);

        // expect one prepare of a millisecond, and a millisecond of execution per read
        const shapes = await simulation.telemetry.shapes();
        const read = shapes.find((shape) => shape.name === "SELECT destack__db__telemetry_note");
        expect({
            count: read?.count,
            execution: read?.execution,
            prepares: read?.prepares,
            preparation: read?.preparation,
        }).toEqual({ count: 2, execution: 0.002, prepares: 1, preparation: 0.001 });
    },
);

testOn("sqlite")("add a wait for the connection to the spans waiting", async () => {
    // open a database on a clock that moves only when the test moves it
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    let now = 0;
    const monotonic = { now: () => now };
    const environment = { ...world, telemetry: { ...world.telemetry, monotonic } };
    const storage = await TestDatabase.create([note], { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);

    // hold the connection in a transaction once it wrote a note
    const written = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const writing = storage.database.transaction(async (transaction) => {
        await transaction.insert(note).values({ id: "a", body: "first" }).execute();
        written.resolve();
        await held.promise;
    });
    await written.promise;

    // read in a span meanwhile, which waits 5 ms for the connection
    const reading = scope.span(
        "test.read",
        {},
        async () => await storage.database.select().from(note),
    );
    await simulation.idle();
    now += 5;
    held.resolve();
    await Promise.all([writing, reading]);

    // expect the 5 ms on the reading span as its wait, none in its one statement
    const span = simulation.telemetry.spans.findLast((each) => each.name === "test.read");
    expect(span?.attributes).toEqual({
        "db.client.connection.wait_time": 0.005,
        "db.client.operation.count": 1,
        "db.client.operation.duration": 0,
        "destack.db.statement.shapes": "1 SELECT destack__db__telemetry_note",
        "db.client.operation.write.count": 0,
        "db.response.returned_rows": 1,
        "destack.span.elapsed": 0.005,
        "destack.span.outermost": true,
    });
});

testOn("sqlite")(
    "measure a transaction's statements in its span after an await loses the context",
    async () => {
        // run on a browser's context, which keeps nothing across an await outside compiled modules
        await using simulation = testSimulation();
        const world = simulation.environment("test");
        const context = new BrowserContext();
        const environment = { ...world, telemetry: { ...world.telemetry, context } };
        const storage = await TestDatabase.create([note], { environment, isMigrated: true });
        onTestFinished(() => storage.close());
        const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);

        // write two notes in a span, the second after an await that loses the context
        await scope.span("test.write", {}, () =>
            storage.database.transaction(async (transaction) => {
                await transaction.insert(note).values({ id: "a", body: "first" }).execute();
                await Promise.resolve();
                await transaction.insert(note).values({ id: "b", body: "second" }).execute();
            }),
        );

        // expect both writes on the transaction's span
        const { spans } = simulation.telemetry;
        const run = spans.findLast((span) => span.name === "destack.transaction.run");
        expect(run?.attributes["db.client.operation.write.count"]).toEqual(2);
    },
);
