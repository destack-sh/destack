import { join } from "node:path";
import { expect, test } from "@destack/test";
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
    const now = testHost().clock.now();
    await SimulationImageCache.collect(images, files, now);
    const listed = await files.readDirectory(images);
    await using.close();
    await files.remove(directory, { recursive: true });
    expect(listed.map((entry) => entry.name).toSorted()).toEqual(["kept", "used"]);
});

test("remove unused checkouts' images", async () => {
    // place the images of a checkout and a directory without a root
    const { files, clock } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-images-");
    const images = join(directory, "images");
    await files.mkdir(join(images, "checkout"), { recursive: true });
    await files.writeTextFile(join(images, "checkout", "root"), directory);
    await files.mkdir(join(images, "rootless"), { recursive: true });

    // collect six days and eight days later
    const collect = async (days: number) => {
        await SimulationImageCache.collect(images, files, clock.now() + days * 86_400_000);

        return (await files.readDirectory(images)).map((entry) => entry.name).toSorted();
    };
    const used = await collect(6);
    const unused = await collect(8);
    await files.remove(directory, { recursive: true });
    expect({ used, unused }).toEqual({ used: ["checkout", "rootless"], unused: [] });
});
