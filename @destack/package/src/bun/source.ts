import { dirname } from "node:path";
import type { Environment } from "@destack/environment";
import { Version } from "@destack/schema";

/** The tags a Destack release carries in its repository, such as v2026.11.16. */
const RELEASE_TAG = "v[0-9]*";

/** The version source runs at: the one a parent process gives, else its repository's. */
export const SourceVersion = {
    /** Read the version a process runs its source at, else derive it from a file's repository. */
    async of(
        given: string | undefined,
        file: string,
        environment: Environment<"process">,
    ): Promise<Version> {
        return given === undefined
            ? await SourceVersion.derive(dirname(file), environment)
            : Version.parse(given);
    },

    /** Derive a repository's source version: the release after its last release tag. */
    async derive(directory: string, environment: Environment<"process">): Promise<Version> {
        // take the last release tag reachable from HEAD, none in a repository without one
        const describe = ["describe", "--tags", "--abbrev=0", "--match", RELEASE_TAG];
        const tag = await git(directory, describe, environment);
        const release = tag?.slice("v".length);

        return Version.parse(Version.source(release, environment.clock.now()));
    },
};

/** Run Git in a directory, answering its output, absent when it fails. */
async function git(
    directory: string,
    arguments_: readonly string[],
    environment: Environment<"process">,
): Promise<string | undefined> {
    const ran = await environment.process.run(["git", "-C", directory, ...arguments_]);

    return ran.code === 0 ? new TextDecoder().decode(ran.stdout).trim() : undefined;
}
