import { join, sep } from "node:path";
import type { Environment } from "@destack/environment";
import { schema, Version } from "@destack/schema";
import { PackageError } from "../error/index.ts";

/** The tags a Destack release carries in its repository, such as v2026.11.16. */
const RELEASE_TAG = "v[0-9]*";

/** The version source runs at: a parent's, an installed release's own, else its repository's. */
export const SourceVersion = {
    /** Read the version a process runs its source at, from a Destack package's root. */
    async of(
        given: string | undefined,
        root: string,
        environment: Environment<"files" | "process">,
    ): Promise<Version> {
        // take the version a parent process gives
        if (given !== undefined) {
            return Version.parse(given);
        }

        // take an installed release's own version, which its release wrote, else its repository's
        return root.split(sep).includes("node_modules")
            ? await SourceVersion.installed(root, environment)
            : await SourceVersion.derive(root, environment);
    },

    /** Read the version an installed package's package.json states. */
    async installed(root: string, environment: Environment<"files">): Promise<Version> {
        const text = await environment.files.readTextFile(join(root, "package.json"));

        return Version.parse(
            schema.looseObject({ version: schema.string() }).parse(JSON.parse(text)).version,
        );
    },

    /** Derive a repository's source version from its last release tag, refusing one without any. */
    async derive(directory: string, environment: Environment<"process">): Promise<Version> {
        // take the last release tag reachable from HEAD
        const describe = ["describe", "--tags", "--abbrev=0", "--match", RELEASE_TAG];
        const tag = await git(directory, describe, environment);
        if (tag === undefined) {
            throw PackageError.of(
                "VERSION_REQUIRED",
                `source version of '${directory}' is required: no release tag is reachable, so fetch the tags or set DESTACK_VERSION`,
            );
        }

        return Version.parse(Version.source(tag.slice("v".length)));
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
