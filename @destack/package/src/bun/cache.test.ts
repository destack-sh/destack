import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Digest } from "@destack/schema";
import { DirectoryTransformCache } from "./cache.ts";

/** A generation's length, in milliseconds. */
const WEEK_MILLISECONDS = 7 * 24 * 60 * 60_000;

test("remove files unused for two weeks", async () => {
    // cache two files
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await environment.files.makeTemporaryDirectory("test-transforms-");
    const cache = new DirectoryTransformCache(directory, environment);
    const keys = { used: Digest.parse("a".repeat(64)), unused: Digest.parse("b".repeat(64)) };
    const encoder = new TextEncoder();
    await cache.write(keys.used, encoder.encode("used"));
    await cache.write(keys.unused, encoder.encode("unused"));

    // use one a week later, then collect a week after that
    const read = async (key: Digest) => {
        const bytes = await cache.read(key);

        return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
    };
    await simulation.jump(simulation.clock.now() + WEEK_MILLISECONDS);
    await cache.collect();
    const first = await read(keys.used);
    await simulation.jump(simulation.clock.now() + WEEK_MILLISECONDS);
    await cache.collect();
    const generations = await environment.files.readDirectory(directory);
    expect({
        first,
        generations: generations.length,
        used: await read(keys.used),
        unused: await read(keys.unused),
    }).toEqual({ first: "used", generations: 1, used: "used", unused: undefined });
});
