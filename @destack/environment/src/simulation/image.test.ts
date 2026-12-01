import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { SimulationImage } from "./image.ts";

/** An image of a world with nothing mounted. */
const EMPTY: SimulationImage = { seed: 1, time: 0, mounts: {} };

test("build each key's image once", async () => {
    // read one key twice, once through a second store, and another key once
    const { files, clock } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-images-");
    const opened = { directory, files, openedAt: clock.now() };
    const built: string[] = [];
    const build = (key: string) => async (entry: string) => {
        built.push(`${key} ${entry.slice(directory.length)}`);

        return EMPTY;
    };
    await SimulationImage.store(opened).image("notes/empty", build("first"));
    await SimulationImage.store(opened).image("notes/empty", build("second"));
    await SimulationImage.store(opened).image("notes/full", build("third"));
    await files.remove(directory, { recursive: true, force: true });

    expect(built).toEqual(["first /notes_empty", "third /notes_full"]);
});

test("fail a key's later reads with its build's failure", async () => {
    // fail a build in a store on disk, then read the key again in the same opening and in a new one
    const { files, clock } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-images-");
    const opened = { directory, files, openedAt: clock.now() };
    const failed = await SimulationImage.store(opened)
        .image("notes/broken", async () => {
            throw new Error("the build failed");
        })
        .catch((error: unknown) => error);
    const again = await SimulationImage.store(opened)
        .image("notes/broken", async () => EMPTY)
        .catch((error: unknown) => error);
    const later = await SimulationImage.store({ ...opened, openedAt: opened.openedAt + 1 }).image(
        "notes/broken",
        async () => EMPTY,
    );
    await files.remove(directory, { recursive: true, force: true });

    // fail at once in the same opening, and build again in a later one
    expect({ failed, again, later }).toEqual({
        failed: new Error("the build failed"),
        again: new Error("building image 'notes/broken' failed: the build failed"),
        later: EMPTY,
    });
});
