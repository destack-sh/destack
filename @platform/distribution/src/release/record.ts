import { join } from "node:path";
import type { Environment, HostCapability } from "@destack/environment";
import { read, run } from "../distribution/command.ts";
import { CHECKOUT } from "../distribution/checkout.ts";
import { readCommit } from "../distribution/distribution.ts";

/** The longest text GitHub takes for a release, in characters. */
const NOTES_LENGTH = 125_000;

/** Record a published release as its version tag and a GitHub Release listing its commits. */
export async function recordRelease(environment: Environment<HostCapability>): Promise<void> {
    // read the published version and the commit it was built from
    const version = environment.process.variables["DESTACK_VERSION"];
    if (version === undefined || version === "") {
        throw new Error("recording a release requires DESTACK_VERSION");
    }
    const commit = await readCommit(CHECKOUT, environment);

    // list the commits since the previous release's tag, or call it the first
    const previous = await readPreviousTag(commit, environment);
    const log = ["log", "--format=- %s", `${previous}..${commit}`];
    const commits =
        previous === undefined
            ? "The first release.\n"
            : await read("git", log, environment, CHECKOUT);

    // link the comparison of a release with more commits than its notes take
    const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repository } =
        environment.process.variables;
    const comparison = `${server}/${repository}/compare/${previous}...v${version}`;
    const notes = commits.length <= NOTES_LENGTH ? commits : `${comparison}\n`;

    // tag the commit and publish the release with its notes
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("destack-record-");
    try {
        const file = join(directory, "notes.md");
        await files.writeTextFile(file, notes);
        await run(
            "gh",
            [
                "release",
                "create",
                `v${version}`,
                "--target",
                commit,
                "--title",
                `Destack ${version}`,
                "--notes-file",
                file,
            ],
            environment,
        );
    } finally {
        await files.remove(directory, { recursive: true, force: true });
    }
}

/** Read the tag of the last release a commit contains, absent before the first. */
export async function readPreviousTag(
    commit: string,
    environment: Environment<"process">,
): Promise<string | undefined> {
    const words = ["tag", "--list", "v*", "--merged", commit, "--sort=-v:refname"];
    const tags = await read("git", words, environment, CHECKOUT);

    return tags.split("\n").find((tag) => tag !== "");
}
