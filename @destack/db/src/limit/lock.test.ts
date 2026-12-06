import { expect, onTestFinished, test } from "@destack/test";
import { TestDatabase } from "../test/database.ts";
import { lock, LockHolder } from "./lock.ts";
import { testSimulation } from "@destack/test/world";

/** Open a database with the lock table. */
async function open() {
    const storage = await TestDatabase.create([lock], {
        environment: testSimulation().environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());

    return storage.database;
}

test("take locks in batches", async () => {
    // hold locks for two holders, the first one's instance running until it stops
    const database = await open();
    const live = new Set(["one", "two"]);
    const isLive = (instance: string) => live.has(instance);
    const first = new LockHolder(database, "one", "first", isLive);
    const second = new LockHolder(database, "two", "second", isLive);

    // take three names in one batch, keep them, and refuse them to a live holder
    const taken = await Promise.all(["a", "b", "c"].map((name) => first.take(name)));
    const kept = await Promise.all([first.take("a"), first.take("a")]);
    const refused = await Promise.all(["a", "d"].map((name) => second.take(name)));

    // take a stopped holder's names over, the stopped one keeping the name left to it, then release
    live.delete("one");
    const takenOver = await Promise.all(["a", "b"].map((name) => second.take(name)));
    const left = await first.take("c");
    await second.release();
    const rows = await database.select().from(lock);
    expect({ taken, kept, refused, takenOver, left, rows }).toEqual({
        taken: [true, true, true],
        kept: [true, true],
        refused: [false, true],
        takenOver: [true, true],
        left: true,
        rows: [{ name: "c", instance: "one", holder: "first" }],
    });
});

test("release some locks by name", async () => {
    // take three names, then release two of them
    const database = await open();
    const holder = new LockHolder(database, "one", "first", () => true);
    await Promise.all(["a", "b", "c"].map((name) => holder.take(name)));
    await holder.release(["a", "c"]);

    // leave the third one taken
    const rows = await database.select().from(lock);
    expect(rows).toEqual([{ name: "b", instance: "one", holder: "first" }]);
});
