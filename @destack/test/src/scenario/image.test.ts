import { join } from "node:path";
import { expect, test } from "../runner/bun.ts";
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

test("remove deleted checkouts' images", async () => {
    // place the images of three checkouts, use one, and delete two checkouts
    const { files } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-images-");
    const images = join(directory, "images");
    for (const name of ["kept", "deleted", "used"]) {
        const root = join(directory, "roots", name);
        await files.mkdir(root, { recursive: true });
        await files.mkdir(join(images, name), { recursive: true });
        await files.writeTextFile(join(images, name, "root"), root);
    }
    const using = await new SimulationImageCache(join(images, "used", "setup.ts"), files).open(
        "key",
    );
    await files.remove(join(directory, "roots", "deleted"), { recursive: true });
    await files.remove(join(directory, "roots", "used"), { recursive: true });

    // remove the deleted checkout's images, and leave the used ones
    await SimulationImageCache.collect(images, files);
    const listed = await files.readDirectory(images);
    await using.close();
    await files.remove(directory, { recursive: true });
    expect(listed.map((entry) => entry.name).toSorted()).toEqual(["kept", "used"]);
});
