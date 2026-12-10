import { testSimulation } from "@destack/test/world";
import { expect, test } from "@destack/test";
import { join } from "node:path";
import { BunLockfile } from "./lockfile.ts";

test("find the nearest lockfile", async () => {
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

test("read registry, workspace and linked packages", async () => {
    // write a lockfile with each entry shape Bun writes
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("lockfile-");
    const packages = {
        "@example/kit": ["@example/kit@1.0.0", "", {}, "sha512-kit"],
        "@example/member": ["@example/member@workspace:member"],
        "@example/fixture": ["@example/fixture@link:./tests/fixture", {}],
    };
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 1, workspaces: { "": {} }, packages }),
    );

    // read each as written, the registry release alone as a release
    const lockfile = await BunLockfile.read(root, files);
    expect({ packages: lockfile?.packages, releases: lockfile?.releases() }).toEqual({
        packages,
        releases: [["@example/kit", packages["@example/kit"]]],
    });
});
