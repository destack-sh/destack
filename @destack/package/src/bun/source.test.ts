import { join } from "node:path";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { SourceVersion } from "./source.ts";

/** The identity of the test repositories' commits. */
const IDENTITY = ["-c", "user.name=Ada", "-c", "user.email=ada@example.test"] as const;

test("read source's version from its parent, an installed release, else its last release tag", async () => {
    // lay out an installed package, a repository with a release tag and one without
    const host = testHost();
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

    // read each, the parent's version over any other
    expect([
        await SourceVersion.of("2026.12.0", tagged, host),
        await SourceVersion.of(undefined, installed, host),
        await SourceVersion.of(undefined, tagged, host),
        await refusal(SourceVersion.of(undefined, untagged, host)),
    ]).toEqual([
        "2026.12.0",
        "2026.11.3",
        "2026.11.17-dev",
        [
            "BAD_REQUEST",
            "VERSION_REQUIRED",
            `source version of '${untagged}' is required: no release tag is reachable, so fetch the tags or set DESTACK_VERSION`,
        ],
    ]);
});

/** Run Git in a repository as the test identity. */
async function git(directory: string, ...command: readonly string[]): Promise<void> {
    const ran = await testHost().process.run(["git", "-C", directory, ...IDENTITY, ...command]);
    expect(ran.code).toBe(0);
}
