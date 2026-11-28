import { testSimulation } from "@destack/test/world";
import { expect, test } from "@destack/test";
import { join } from "node:path";
import { BunLockfile } from "./lockfile.ts";

test("find the nearest lockfile within a Git working tree, never one above its root", async () => {
    // place a lockfile above a repository, and a repository with its own lockfile beside it
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("lockfile-");
    await files.writeTextFile(join(root, "bun.lock"), "{}");
    await files.mkdir(join(root, "bare/.git/objects"), { recursive: true });
    await files.mkdir(join(root, "bare/src"), { recursive: true });
    await files.mkdir(join(root, "locked/packages/app"), { recursive: true });
    await files.writeTextFile(join(root, "locked/.git"), "gitdir: ../elsewhere\n");
    await files.writeTextFile(join(root, "locked/bun.lock"), "{}");

    // look from inside each repository, and from outside both
    expect([
        await BunLockfile.locate(join(root, "bare/src"), files),
        await BunLockfile.locate(join(root, "locked/packages/app"), files),
        await BunLockfile.locate(root, files),
    ]).toEqual([undefined, join(root, "locked"), root]);
});
