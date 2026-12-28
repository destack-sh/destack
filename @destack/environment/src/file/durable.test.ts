import { join, relative } from "node:path";
import type { FileSyncTarget } from "./file.ts";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { createDurably } from "./durable.ts";

test("create a directory with each new name on the device", async () => {
    // record the directories that are flushed
    const { files } = testHost();
    const root = await files.makeTemporaryDirectory("durable-");
    onTestFinished(() => files.remove(root, { recursive: true }));
    const synced: string[] = [];
    const recorded = new Proxy(files, {
        get: (target, name): unknown =>
            name === "sync"
                ? async (path: string, to?: FileSyncTarget) => {
                      synced.push(`${relative(root, path)} to ${to}`);
                      await target.sync(path, to);
                  }
                : Reflect.get(target, name),
    });

    // create two levels, then find them there
    const directory = join(root, "blobs", "space");
    await createDurably(directory, recorded);
    await createDurably(directory, recorded);
    const { mode } = await files.stat(directory);

    expect({ synced, mode: (mode & 0o777).toString(8) }).toEqual({
        synced: ["blobs to device", " to device"],
        mode: "700",
    });
});
