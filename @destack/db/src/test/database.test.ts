import { expect, onTestFinished, test } from "@destack/test";
import { testSimulationOptions, testSimulation } from "@destack/test/world";
import { Simulation } from "@destack/environment/simulation";
import { testHost } from "@destack/test/host";
import { integer, text } from "../table/column.ts";
import { defineTable } from "../table/table.ts";
import { asc, sql } from "../sql/index.ts";
import { Uuid } from "@destack/schema";
import { TestDatabase } from "./database.ts";

/** The moment the worlds start at: 2026-10-01T00:00:00Z. */
const START = Date.UTC(2026, 9, 1);

/** Counters by name. */
const tally = defineTable("image_tally", {
    /** The counter's name. */
    name: text("name").primaryKey(),
    /** The counted value. */
    value: integer("value").notNull(),
});

/** Open a fresh world, disposed once the test finishes. */
function world(): Simulation {
    const simulation = testSimulation({ seed: 1, start: START });
    onTestFinished(() => simulation[Symbol.asyncDispose]());

    return simulation;
}

/** Restore a world from an image by a label, disposed once the test finishes. */
function restore(image: Awaited<ReturnType<Simulation["image"]>>, label: string): Simulation {
    const simulation = Simulation.restore(image, label, testSimulationOptions());
    onTestFinished(() => simulation[Symbol.asyncDispose]());

    return simulation;
}

/** Open a world's tally database by its mount, closed once the test finishes. */
async function open(simulation: Simulation, mount = "tally") {
    const opened = await TestDatabase.open([tally], {
        simulation,
        mount,
        environment: simulation.environment("database"),
    });
    onTestFinished(() => opened.close());

    return opened.database;
}

/** Image a world with one counter, below a fresh directory. */
async function started() {
    const simulation = world();
    const database = await open(simulation);
    await database.insert(tally).values({ name: "started", value: 1 });
    const directory = await testHost().files.makeTemporaryDirectory("destack-image-");
    onTestFinished(() => testHost().files.remove(directory, { recursive: true, force: true }));

    return { image: await simulation.image(directory), directory };
}

test("restore a database as it was imaged", async () => {
    // restore the image twice, writing into the first world only
    const { image } = await started();
    const first = await open(restore(image, "first"));
    await first.insert(tally).values({ name: "first", value: 2 });
    const second = await open(restore(image, "second"));

    // read the imaged row in both, and the first world's row only in it
    expect({
        first: await first.select().from(tally).orderBy(asc(tally.name)),
        second: await second.select().from(tally),
    }).toEqual({
        first: [
            { name: "first", value: 2 },
            { name: "started", value: 1 },
        ],
        second: [{ name: "started", value: 1 }],
    });
});

test("restore the log position", async () => {
    // restore the image twice, writing nothing
    const { image } = await started();
    const first = await open(restore(image, "first"));
    const second = await open(restore(image, "second"));

    // read the same log, epoch and sequence in both
    expect(await first.log.position()).toEqual(await second.log.position());
});

test("restore every mounted database", async () => {
    // write two databases in one world, the second counting the first's rows, and image it
    const simulation = world();
    const counted = await open(simulation, "counted");
    const counting = await open(simulation, "counting");
    await counted.insert(tally).values([
        { name: "first", value: 1 },
        { name: "second", value: 2 },
    ]);
    const rows = await counted.select().from(tally);
    await counting.insert(tally).values({ name: "counted", value: rows.length });
    const directory = await testHost().files.makeTemporaryDirectory("destack-image-");
    onTestFinished(() => testHost().files.remove(directory, { recursive: true, force: true }));
    const restored = restore(await simulation.image(directory), "copy");

    // read each database's rows in the restored world
    expect({
        counted: await (
            await open(restored, "counted")
        )
            .select()
            .from(tally)
            .orderBy(asc(tally.name)),
        counting: await (await open(restored, "counting")).select().from(tally),
    }).toEqual({
        counted: [
            { name: "first", value: 1 },
            { name: "second", value: 2 },
        ],
        counting: [{ name: "counted", value: 2 }],
    });
});

test("image a restored world on its image", async () => {
    // restore the image, add a counter, and image the restored world in turn
    const { image, directory } = await started();
    const grown = restore(image, "grown");
    await (await open(grown)).insert(tally).values({ name: "grown", value: 2 });
    const regrown = restore(await grown.image(`${directory}/grown`), "regrown");
    const again = restore(image, "again");

    // read both counters in the second restore, the first image left as it was
    expect({
        regrown: await (await open(regrown)).select().from(tally).orderBy(asc(tally.name)),
        again: await (await open(again)).select().from(tally),
    }).toEqual({
        regrown: [
            { name: "grown", value: 2 },
            { name: "started", value: 1 },
        ],
        again: [{ name: "started", value: 1 }],
    });
});

test("start each new database at its own log", async () => {
    // migrate two databases of a table no claimed schema has yet
    const fresh = defineTable(`fresh_${Uuid.v4(testHost().random).slice(0, 8)}`, {
        /** The row's name. */
        name: text("name").primaryKey(),
    });
    const environment = world().environment("database");
    const first = await TestDatabase.create([fresh], { environment, isMigrated: true });
    const second = await TestDatabase.create([fresh], { environment, isMigrated: true });
    onTestFinished(() => first.close());
    onTestFinished(() => second.close());

    // expect two logs, as the claims drew two epochs
    const logs = await Promise.all(
        [first, second].map(async (each) => (await each.database.log.position()).log),
    );
    expect(new Set(logs).size).toEqual(2);
});

test("limit the statements of a PostgreSQL test", async () => {
    // read the limits of a pooled PostgreSQL connection
    const environment = world().environment("database");
    const storage = await TestDatabase.create([tally], {
        environment,
        dialect: "postgresql",
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const limits = await storage.database.values(
        sql`SELECT current_setting('statement_timeout'), current_setting('client_connection_check_interval')`,
    );

    // expect the limit of a bench, and a look for the client each second
    expect(limits).toEqual([["10min", "1s"]]);
});
