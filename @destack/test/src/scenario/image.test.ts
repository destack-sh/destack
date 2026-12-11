import { join } from "node:path";
import { expect, test } from "vitest";
import { testHost } from "../host/index.ts";
import { SimulationImageCache } from "./image.ts";

test("evict another key's entry with the trees inside it", async () => {
    // open one key's entry and place a tree in it, as the machine's setup does
    const { files } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-image-cache-");
    const cache = new SimulationImageCache(directory, files);
    const first = await cache.open("first");
    await files.mkdir(join(cache.entry("first"), "trees", "root"), { recursive: true });
    await first.close();

    // open another key's entry, which evicts the unused first one whole
    const second = await cache.open("second");
    const listed = await files.readDirectory(directory);
    await second.close();
    await files.remove(directory, { recursive: true });
    expect(listed.map((entry) => entry.name).toSorted()).toEqual([
        "first.use",
        "second",
        "second.use",
    ]);
});
