import { TaskGroup } from "@destack/environment";
import { expect, onTestFinished, test } from "@destack/test";
import { ControlLoop } from "../control/control.ts";
import { TestDatabase } from "../test/database.ts";
import { bucket, Bucket, type BucketRequest } from "./bucket.ts";
import { lock } from "./lock.ts";
import { TEST_START, testSimulation } from "@destack/test/world";

/** Ten tokens a second, three at once. */
const LIMIT = { name: "note.create", key: "space-1", rate: { count: 10, every: 1000 }, burst: 3 };

/** Open a database with the bucket table. */
async function open() {
    const storage = await TestDatabase.create([bucket], {
        environment: testSimulation().environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());

    return storage.database;
}

test("take a burst then wait", async () => {
    const database = await open();
    const take = (at: number, request: Partial<BucketRequest> = {}) =>
        Bucket.take(database, { ...LIMIT, now: TEST_START + at, ...request });

    // take the burst of three, refuse a fourth, and take it 100 ms later
    const burst = [await take(0), await take(0), await take(0)];
    const refused = await take(0);
    const later = await take(100);
    expect([...burst, refused, later]).toEqual([
        { kind: "taken" },
        { kind: "taken" },
        { kind: "taken" },
        { kind: "limited", retryAfter: 100 },
        { kind: "taken" },
    ]);
});

test("refill two tokens", async () => {
    const database = await open();
    const take = (at: number) =>
        Bucket.take(database, { ...LIMIT, tokens: 2, now: TEST_START + at });

    // take two of three, refuse two more at once, and take them 100 ms later
    const first = await take(0);
    const early = await take(0);
    const refilled = await take(100);
    expect([first, early, refilled]).toEqual([
        { kind: "taken" },
        { kind: "limited", retryAfter: 100 },
        { kind: "taken" },
    ]);
});

test("refuse beyond the burst", async () => {
    const database = await open();

    // ask for four tokens of a burst of three
    await expect(Bucket.take(database, { ...LIMIT, tokens: 4, now: TEST_START })).rejects.toThrow(
        new RangeError("'4' tokens exceed the burst of '3' of limit 'note.create'"),
    );
});

test("refuse non-positive or non-finite bucket parameters", async () => {
    const database = await open();

    // reject negative tokens, zero burst, and non-finite rate or clock
    await expect(Bucket.take(database, { ...LIMIT, tokens: -1, now: TEST_START })).rejects.toThrow(
        RangeError,
    );
    await expect(Bucket.take(database, { ...LIMIT, burst: 0, now: TEST_START })).rejects.toThrow(
        RangeError,
    );
    await expect(
        Bucket.take(database, {
            ...LIMIT,
            rate: { count: Number.NaN, every: 100 },
            now: TEST_START,
        }),
    ).rejects.toThrow(RangeError);
});

test("delete idle buckets", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const storage = await TestDatabase.create([bucket, lock], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;

    // take one token of a key, and three of another
    const start = environment.clock.now();
    await Bucket.take(database, { ...LIMIT, key: "space-1", now: start });
    await Bucket.take(database, { ...LIMIT, key: "space-2", tokens: 3, now: start });
    const loop = new ControlLoop(database, [
        { controllers: [ControlLoop.expiry(bucket, database)], projections: [], cursors: [] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    const read = async () =>
        (await database.select().from(bucket)).map((row) => row.key).toSorted();

    // delete each once its tokens are back
    const taken = await read();
    await loop.idle();
    await simulation.jump(start + 100);
    await loop.idle();
    const first = await read();
    await simulation.jump(start + 300);
    await loop.idle();
    const second = await read();
    await tasks.close();
    expect({ taken, first, second }).toEqual({
        taken: ["space-1", "space-2"],
        first: ["space-2"],
        second: [],
    });
});
