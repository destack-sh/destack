import { join } from "node:path";
import type { Environment } from "@destack/environment";
import { Digest } from "@destack/schema";
import { readManifest } from "../check/manifest.ts";

/** The root files whose changes invalidate every workspace package's check and test cache. */
const ROOT_FILES = [
    "package.json",
    "bun.lock",
    "tsconfig.json",
    "justfile",
    ".github/actions/setup-toolchain",
] as const;

/** The packages whose scenario harness also builds `@destack/desktop` by relative path. */
const DESKTOP_BUILDERS: ReadonlySet<string> = new Set(["@destack/machine"]);

/** The workspace-relative directory of the desktop package. */
const DESKTOP_PACKAGE = "@destack/desktop";

/** The digest format version, bumped whenever input rules change. */
const DIGEST_FORMAT = 2;

/** Test and scenario file suffixes that downstream packages never import. */
const TEST_FILE_PATTERN = /\.(test|scenario)\.[cm]?[jt]sx?$/u;

/** The UTF-8 decoder for git process output. */
const UTF8 = new TextDecoder();

/** Compute each package's transitive input digest, or empty when the checkout is dirty. */
export async function packageDigests(
    root: string,
    packages: readonly string[],
    environment: Environment<"files" | "process">,
): Promise<Map<string, string>> {
    // skip caching on a dirty checkout so local edits never hit a clean commit's outcome
    if (!(await isClean(root, environment))) {
        return new Map();
    }

    // read every package's full and non-test hashes and root config hashes
    const [trees, sources] = await Promise.all([
        readTrees(root, packages, environment),
        readSources(root, packages, environment),
    ]);
    if (trees.size === 0) {
        return new Map();
    }
    const shared = ROOT_FILES.map((path) => [path, trees.get(path) ?? ""] as const);

    // read each package's workspace dependencies from its manifest
    const dependencies = new Map<string, readonly string[]>();
    const known = new Set(packages);
    await Promise.all(
        packages.map(async (name) => {
            // collect workspace dependencies declared in the package's manifest
            const manifest = await readManifest(join(root, name), environment.files);
            const declared = [
                ...Object.keys(manifest?.dependencies ?? {}),
                ...Object.keys(manifest?.devDependencies ?? {}),
                ...Object.keys(manifest?.peerDependencies ?? {}),
            ].filter((dependency) => known.has(dependency));
            if (DESKTOP_BUILDERS.has(name) && known.has(DESKTOP_PACKAGE)) {
                declared.push(DESKTOP_PACKAGE);
            }
            dependencies.set(name, declared);
        }),
    );

    // hash each package's transitive inputs with the shared root hashes
    const digests = new Map<string, string>();
    await Promise.all(
        packages.map(async (name) => {
            // walk the workspace dependency graph from this package
            const visited = new Set<string>();
            const queue = [name];
            while (queue.length > 0) {
                const current = queue.pop();
                if (current === undefined || visited.has(current)) {
                    continue;
                }
                visited.add(current);
                for (const dependency of dependencies.get(current) ?? []) {
                    if (!visited.has(dependency)) {
                        queue.push(dependency);
                    }
                }
            }
            // use this package's full tree and each dependency's non-test source hash
            const inputs = [...visited]
                .toSorted()
                .map(
                    (member) =>
                        [
                            member,
                            member === name
                                ? (trees.get(member) ?? "")
                                : (sources.get(member) ?? trees.get(member) ?? ""),
                        ] as const,
                );
            const digest = await Digest.json(
                { format: DIGEST_FORMAT, shared, inputs },
                environment.crypto,
            );
            digests.set(name, digest);
        }),
    );

    return digests;
}

/** Report whether a git checkout has no staged, unstaged or untracked changes. */
async function isClean(root: string, environment: Environment<"process">): Promise<boolean> {
    const result = await environment.process.run(["git", "status", "--porcelain"], {
        workingDirectory: root,
    });

    return result.code === 0 && UTF8.decode(result.stdout).trim() === "";
}

/** Read the git tree or blob SHA of each package directory and shared root entry at HEAD. */
async function readTrees(
    root: string,
    packages: readonly string[],
    environment: Environment<"process">,
): Promise<Map<string, string>> {
    // list all paths in a single git ls-tree call
    const result = await environment.process.run(
        ["git", "ls-tree", "HEAD", "--", ...ROOT_FILES, ...packages],
        { workingDirectory: root },
    );
    if (result.code !== 0) {
        return new Map();
    }

    // parse `<mode> <type> <sha>\t<path>` lines
    const trees = new Map<string, string>();
    for (const line of UTF8.decode(result.stdout).split("\n")) {
        const tab = line.indexOf("\t");
        if (tab === -1) {
            continue;
        }
        const sha = line.slice(0, tab).split(" ").at(-1);
        const path = line.slice(tab + 1);
        if (sha !== undefined && path !== "") {
            trees.set(path, sha);
        }
    }

    return trees;
}

/** Hash each package's non-test files at HEAD so test-only edits never invalidate dependents. */
async function readSources(
    root: string,
    packages: readonly string[],
    environment: Environment<"process">,
): Promise<Map<string, string>> {
    // list every blob under the workspace packages in one git call
    const result = await environment.process.run(
        ["git", "ls-tree", "-r", "HEAD", "--", ...packages],
        { workingDirectory: root },
    );
    if (result.code !== 0) {
        return new Map();
    }

    // group non-test file hashes by package directory
    const grouped = new Map<string, [string, string][]>();
    const sorted = [...packages].toSorted((one, other) => other.length - one.length);
    for (const line of UTF8.decode(result.stdout).split("\n")) {
        const tab = line.indexOf("\t");
        if (tab === -1) {
            continue;
        }
        const sha = line.slice(0, tab).split(" ").at(-1);
        const path = line.slice(tab + 1);
        if (sha === undefined || path === "" || TEST_FILE_PATTERN.test(path)) {
            continue;
        }
        const owner = sorted.find((member) => path.startsWith(`${member}/`));
        if (owner === undefined) {
            continue;
        }
        const entries = grouped.get(owner) ?? [];
        entries.push([path.slice(owner.length + 1), sha]);
        grouped.set(owner, entries);
    }

    // hash each package's sorted non-test file entries
    const sources = new Map<string, string>();
    await Promise.all(
        [...grouped.entries()].map(async ([member, entries]) => {
            entries.sort(([one], [other]) => one.localeCompare(other));
            sources.set(member, await Digest.json(entries, environment.crypto));
        }),
    );

    return sources;
}
