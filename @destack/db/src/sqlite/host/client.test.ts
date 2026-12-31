import { Database } from "bun:sqlite";
import { TEST_START, testSimulation } from "@destack/test/world";
import { join } from "node:path";
import { expect, onTestFinished, testOn } from "@destack/test";
import { text } from "../../table/column.ts";
import { defineTable, TABLE } from "../../table/table.ts";
import { asc, sql } from "../../sql/index.ts";
import { DatabaseConnection } from "../../database/connection.ts";
import { BunClient } from "./client.ts";
import { connectBunSqlite } from "./connection.ts";
import { TEST_SCOPE } from "../../test/database.ts";

/** Test against SQLite alone, as the file tests its own connector or host. */
const onSqlite = testOn("sqlite");

/** Notes by name, which both worlds write. */
const note = defineTable("note", {
    name: text("name").primaryKey(),
    world: text("world").notNull(),
});

onSqlite(
    "serialize two worlds' writes to one file in the process, the second once the first commits",
    async () => {
        // open one file from two worlds, each on its own clock
        const first = testSimulation();
        const second = testSimulation({ seed: 2, start: TEST_START });
        const { files } = first.environment("first");
        const directory = await files.makeTemporaryDirectory("destack-sqlite-worlds-");
        const path = join(directory, "database.db");
        const holding = await connectBunSqlite(path, [note], {
            environment: first.environment("first"),
        });
        await holding.migrate([note], { scope: TEST_SCOPE });
        const waiting = await connectBunSqlite(path, [note], {
            environment: second.environment("second"),
        });

        // hold a write transaction in the first world while the second world writes the file
        const held = Promise.withResolvers<void>();
        const transaction = holding.transaction(async (writing) => {
            await writing.insert(note).values({ name: "first", world: "first" }).execute();
            await held.promise;
        });
        const written = waiting.insert(note).values({ name: "second", world: "second" }).execute();
        held.resolve();
        await Promise.all([transaction, written]);

        // read both rows, the second written once the first world's transaction committed
        const rows = await waiting.select().from(note).orderBy(asc(note.name));
        await waiting.close();
        await holding.close();
        await files.remove(directory, { recursive: true });

        expect(rows).toEqual([
            { name: "first", world: "first" },
            { name: "second", world: "second" },
        ]);
    },
);

onSqlite("copy one migrated template into memory and file Bun databases", async () => {
    // open two memory databases and two file databases over one map of template images
    const world = testSimulation().environment("test");
    const { files } = world;
    const directory = await files.makeTemporaryDirectory("destack-sqlite-template-");
    onTestFinished(() => files.remove(directory, { recursive: true }));
    const images = new Map<string, Promise<Uint8Array>>();
    const targets = [
        ":memory:",
        ":memory:",
        join(directory, "first.db"),
        join(directory, "second.db"),
    ] as const;
    const databases = await Promise.all(
        targets.map(async (target) => {
            const database = await connectBunSqlite(target, [note], { environment: world, images });
            onTestFinished(() => database.close());

            return database;
        }),
    );

    // migrate all four against one declaration, expecting one cached template and zero applied steps
    const options = { replicated: new Set([note[TABLE].sqlName]), scope: TEST_SCOPE };
    const plans = await Promise.all(databases.map((database) => database.migrate([note], options)));
    const stamp = await DatabaseConnection.stamp(
        [note],
        { ...options, others: [] },
        "sqlite",
        world,
    );

    // verify identical schemas, four distinct log identities, WAL mode on files, and live writes
    const schemas = await Promise.all(
        databases.map((database) =>
            database.all(sql`SELECT type, name, sql FROM sqlite_schema ORDER BY name`),
        ),
    );
    const logs = await Promise.all(
        databases.map(async (database) => {
            const [row] = await database.all(sql`SELECT log FROM __destack_log_epoch`);

            return String(row?.["log"]);
        }),
    );
    const modes = await Promise.all(
        databases.slice(2).map(async (database) => {
            const [row] = await database.all(sql`PRAGMA journal_mode`);

            return String(row?.["journal_mode"]);
        }),
    );
    await Promise.all(
        databases.map((database, index) =>
            database.transaction((writing) =>
                writing
                    .insert(note)
                    .values({ name: `n${index}`, world: "copied" })
                    .execute(),
            ),
        ),
    );
    const written = await Promise.all(databases.map((database) => database.select().from(note)));

    expect({
        images: [...images.keys()],
        steps: plans.map((plan) => plan.steps.length),
        sameSchemas: schemas.every((each) => JSON.stringify(each) === JSON.stringify(schemas[0])),
        distinctLogs: new Set(logs).size,
        modes,
        counts: written.map((rows) => rows.length),
    }).toEqual({
        images: [stamp],
        steps: [0, 0, 0, 0],
        sameSchemas: true,
        distinctLogs: 4,
        modes: ["wal", "wal"],
        counts: [1, 1, 1, 1],
    });
});

onSqlite("share a queue between clients of a file", async () => {
    // open two clients of one file
    const simulation = testSimulation();
    const environment = simulation.environment("db");
    const directory = await environment.files.makeTemporaryDirectory("destack-client-queue-");
    onTestFinished(() => environment.files.remove(directory, { recursive: true, force: true }));
    const file = join(directory, "shared.db");
    const first = new BunClient(new Database(file), environment);
    const second = new BunClient(new Database(file), environment);
    const sharedQueue = first.queue?.work;
    const isShared = sharedQueue !== undefined && sharedQueue === second.queue?.work;

    // close the first, and open another beside the second
    await first.close();
    const reopenedWhileOpen = new BunClient(new Database(file), environment);
    const isSharedWhileOpen = sharedQueue === reopenedWhileOpen.queue?.work;
    await reopenedWhileOpen.close();

    // close the last, and open the file again
    await second.close();
    const reopened = new BunClient(new Database(file), environment);
    onTestFinished(() => reopened.close());
    const isReplacedAfterClose = sharedQueue !== reopened.queue?.work;

    expect({ isShared, isSharedWhileOpen, isReplacedAfterClose }).toEqual({
        isShared: true,
        isSharedWhileOpen: true,
        isReplacedAfterClose: true,
    });
});
