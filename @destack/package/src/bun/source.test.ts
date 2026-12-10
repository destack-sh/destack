import { join } from "node:path";
import { SimulatedClock } from "@destack/environment/simulation";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { SourceVersion } from "./source.ts";

/** The time the versions are derived at, in the month after the tag's. */
const NOW = Date.UTC(2026, 10, 20);

/** The identity of the test repositories' commits. */
const IDENTITY = ["-c", "user.name=Ada", "-c", "user.email=ada@example.test"] as const;

test("read source's version", async () => {
    // lay out an installed package, a repository with a release tag and one without, at a fixed time
    const host = { ...testHost(), clock: new SimulatedClock(NOW) };
    const directory = await host.files.makeTemporaryDirectory("source-");
    const installed = join(directory, "node_modules", "@destack", "package");
    await host.files.mkdir(installed, { recursive: true });
    await host.files.writeTextFile(join(installed, "package.json"), '{ "version": "2026.11.3" }');
    const tagged = join(directory, "tagged");
    const untagged = join(directory, "untagged");
    for (const repository of [tagged, untagged]) {
        await host.files.mkdir(repository);
        await git(repository, "init", "--quiet");
        await git(repository, "commit", "--quiet", "--allow-empty", "--message=First");
    }
    await git(tagged, "tag", "v2026.11.16");
    const bare = join(directory, "bare");
    await host.files.mkdir(bare);

    // read each, the parent's version over any other, refusing a directory git cannot read
    expect([
        await SourceVersion.of("2026.12.0", tagged, host),
        await SourceVersion.of(undefined, installed, host),
        await SourceVersion.of(undefined, tagged, host),
        await refusal(SourceVersion.of(undefined, untagged, host)),
        await refusal(SourceVersion.of(undefined, bare, host)),
    ]).toEqual([
        "2026.12.0",
        "2026.11.3",
        "2026.11.17-dev",
        [
            "BAD_REQUEST",
            "VERSION_REQUIRED",
            `source version of '${untagged}' is required: missing release tag, so fetch the tags or set DESTACK_VERSION`,
        ],
        [
            "BAD_REQUEST",
            "VERSION_REQUIRED",
            `source version of '${bare}' is required: git exited with status 128: fatal: not a git repository (or any of the parent directories): .git`,
        ],
    ]);
});

/** Run Git in a repository as the test identity. */
async function git(directory: string, ...command: readonly string[]): Promise<void> {
    const ran = await testHost().process.run(["git", "-C", directory, ...IDENTITY, ...command]);
    expect(ran.code).toBe(0);
}
