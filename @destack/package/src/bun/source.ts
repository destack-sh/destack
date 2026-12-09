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
        // list the release tags reachable from HEAD, the newest first
        const listed = ["tag", "--merged", "HEAD", "--list", RELEASE_TAG, "--sort=-v:refname"];
        const ran = await environment.process.run(["git", "-C", directory, ...listed]);
        if (ran.code !== 0) {
            const message = new TextDecoder().decode(ran.stderr).trim();
            throw PackageError.of(
                "VERSION_REQUIRED",
                `source version of '${directory}' is required: git exited with status ${ran.code}: ${message}`,
            );
        }

        // take the newest, refusing a repository without any
        const tag = new TextDecoder()
            .decode(ran.stdout)
            .split("\n")
            .find((line) => line !== "");
        if (tag === undefined) {
            throw PackageError.of(
                "VERSION_REQUIRED",
                `source version of '${directory}' is required: missing release tag, so fetch the tags or set DESTACK_VERSION`,
            );
        }

        // write the source version of the release after the tag
        const release = tag.slice("v".length);

        return Version.parse(Version.source(release, environment.clock.now()));
    },
};
