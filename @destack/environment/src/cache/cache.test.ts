import { fullGC } from "bun:jsc";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Cache } from "./cache.ts";

/** Open a cache of text weighed by its length. */
function textCache(capacity: number): Cache<string> {
    const { telemetry } = testSimulation().environment("cache");

    return new Cache({
        name: "test_text",
        capacity,
        weigh: (_key, value) => value.length,
        telemetry,
    });
}

test("load a key once and store its value", async () => {
    // read a key twice at once and once after
    const cache = textCache(10);
    const reads: string[] = [];
    const read = async () => {
        reads.push("a");

        return "first";
    };
    const joined = await Promise.all([cache.load("a", read), cache.load("a", read)]);
    const stored = await cache.load("a", read);
    expect([joined, stored, reads]).toEqual([["first", "first"], "first", ["a"]]);
});

test("read a key again after a failed read", async () => {
    // join a read that fails, then read again
    const cache = textCache(10);
    const error = new TypeError("could not read");
    const failed = await Promise.allSettled([
        cache.load("a", () => Promise.reject(error)),
        cache.load("a", async () => "joined"),
    ]);
    expect([failed, cache.values(), await cache.load("a", async () => "second")]).toEqual([
        [
            { status: "rejected", reason: error },
            { status: "rejected", reason: error },
        ],
        [],
        "second",
    ]);
});

test("store no value of a read that a delete, clear or set passed", async () => {
    const changes = [
        (cache: Cache<string>) => cache.delete("a"),
        (cache: Cache<string>) => cache.clear(),
        (cache: Cache<string>) => cache.set("a", "newer"),
    ];
    const outcomes = [];
    for (const change of changes) {
        // change the cache while a read runs
        const cache = textCache(10);
        const { promise, resolve } = Promise.withResolvers<string>();
        const reading = cache.load("a", () => promise);
        change(cache);
        resolve("older");
        outcomes.push([await reading, cache.values()]);
    }
    expect(outcomes).toEqual([
        ["older", []],
        ["older", []],
        ["older", ["newer"]],
    ]);
});

test("drop the least recently used values past the capacity", async () => {
    // store three values of four characters in room for two, using the first again
    const cache = textCache(8);
    await cache.load("a", async () => "aaaa");
    await cache.load("b", async () => "bbbb");
    await cache.load("a", async () => "other");
    await cache.load("c", async () => "cccc");
    expect(cache.values()).toEqual(["aaaa", "cccc"]);
});

test("count the weight of stored values until a drop, a clear or the cache's collection", async () => {
    // read the weight of a world's text caches
    const { telemetry } = testSimulation();
    const weight = async () =>
        (await telemetry.metrics())
            .flatMap((each) => each.scopeMetrics.flatMap((scope) => scope.metrics))
            .filter((metric) => metric.descriptor.name === "destack.cache.weight")
            .flatMap((metric) => metric.dataPoints.map((point) => point.value));
    const open = () =>
        new Cache<string>({
            name: "test_text",
            capacity: 8,
            weigh: (_key, value) => value.length,
            telemetry,
        });

    // store past the capacity, replace a value, delete one, then clear
    const cache = open();
    const weights = [];
    for (const change of [
        () => cache.set("a", "aaaa"),
        () => cache.set("b", "bbb"),
        () => cache.set("c", "cc"),
        () => cache.set("b", "b"),
        () => cache.delete("c"),
        () => cache.clear(),
    ]) {
        change();
        weights.push(...(await weight()));
    }

    // leave a filled cache to the collector
    (() => open().set("a", "aaaa"))();
    const filled = await weight();
    await expect
        .poll(async () => {
            fullGC();

            return await weight();
        })
        .toEqual([0]);
    expect([weights, filled]).toEqual([[4, 7, 5, 3, 1, 0], [4]]);
});
