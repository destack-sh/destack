import { BunFileSystem } from "@destack/environment/bun";
import { SimulationImage, type SimulationImageStore } from "@destack/environment/simulation";
import type { FileLock, FileSystem } from "@destack/environment";
import { Digest, schema } from "@destack/schema";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { inject } from "../project/inject.ts";
import type { TestProject } from "vitest/node";
import { testHost } from "../host/index.ts";
import { TelemetryScope } from "@destack/telemetry";

/** The prefix of a test process's own images directory, removed by a later process once it ends. */
const PROCESS_IMAGES = "destack-images-";

/** The directory of built images below the person's cache directory. */
const CACHE = join("destack", "images");

/** The hex digits of a checkout root's digest naming its images' directory: 64 bits. */
const CHECKOUT_DIGITS = 16;

/** The file every workspace root has, which the checkout's root is found by. */
const LOCKFILE = "bun.lock";

/** The files the key reads at once: well below the default limit of 256 open files on macOS. */
const READ_BATCH = 64;

/** The fields of a workspace's root manifest the key reads. */
const WorkspaceManifest = schema.looseObject({ workspaces: schema.array(schema.string()) });

/** The fields of a package's manifest the key reads. */
const BuildManifest = schema.looseObject({
    name: schema.string(),
    dependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    devDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    peerDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
});

/** Where a run keeps its scenario images, as its setup provides it to the tests. */
const ImageRecord = schema.object({
    /** The directory of the run's images, one per key of their inputs. */
    directory: schema.string(),
    /** When the run opened, in UTC epoch milliseconds, which marks the builds that failed in it. */
    openedAt: schema.number(),
});

/** The run's provided values the scenario images read. */
declare module "vitest" {
    /** The values a run's setup provides to its tests. */
    export interface ProvidedContext {
        /** Where the run keeps its scenario images, absent without a setup. */
        images?: schema.Infer<typeof ImageRecord>;
    }
}

/** A package's image cache: one entry directory per key of the images' inputs. */
export class ImageCache {
    /** The cache's directory. */
    readonly directory: string;
    /** The files the cache lives on. */
    readonly #files: FileSystem;

    /** Cache a package's images in a directory on some files. */
    constructor(directory: string, files: FileSystem) {
        this.directory = directory;
        this.#files = files;
    }

    /** Read the directory of a key's entry. */
    entry(key: string): string {
        return join(this.directory, key);
    }

    /** Open a key's entry, held shared while in use, evicting other keys' entries no run uses. */
    async open(key: string): Promise<FileLock> {
        // hold the entry shared while in use
        const directory = this.entry(key);
        await this.#files.mkdir(directory, { recursive: true });
        const using = await this.#files.lock(`${directory}.use`, "shared");

        // evict the other entries, releasing the entry on failure
        try {
            await this.#evict(key);
        } catch (error) {
            await using.close();
            throw error;
        }

        return using;
    }

    /** Evict the entries of other keys that no run uses. */
    async #evict(key: string): Promise<void> {
        for (const entry of await this.#files.readDirectory(this.directory)) {
            // lock each other entry exclusive now, else leave it to the runs using it
            const isOther = entry.kind === "directory" && entry.name !== key;
            const path = this.entry(entry.name);
            const used = isOther
                ? await this.#files.tryLock(`${path}.use`, "exclusive")
                : undefined;

            // remove it, leaving its lock file, which a waiting process may have open
            if (used !== undefined) {
                await this.#files.remove(path, { recursive: true, force: true });
            }
            await used?.close();
        }
    }
}

/** Set up a run's scenario images, keyed by a package's sources, targets and some variables. */
export function testImages(
    module: URL,
    variables: Readonly<Record<string, string>> = {},
): (project: TestProject) => Promise<() => Promise<void>> {
    return async (project) => {
        // key the inputs: the stamped version, the runtime, the checkout, the module, the sources, the targets and the variables
        const path = fileURLToPath(module);
        const root = await rootOf(path);
        const digests = await digestsOf(root, await dependenciesOf(path, root));
        const key = await Digest.json(
            {
                version: import.meta.destack.package.version,
                runtime: testHost().process.runtime.revision,
                root,
                module: relative(root, path),
                digests,
                targets: project.getProvidedContext().targets ?? {},
                variables,
            },
            testHost().crypto,
        );

        // place the package's entries in the person's cache, apart per checkout
        const checkout = (await Digest.json(root, testHost().crypto)).slice(0, CHECKOUT_DIGITS);
        const name = relative(root, path).replaceAll("/", "_");
        const directory = join(await testHost().files.cacheDirectory(), CACHE, checkout, name);

        // open the key's entry while in use, evicting other keys' entries no run uses
        const cache = new ImageCache(directory, testHost().files);
        const using = await cache.open(key);
        const record = { directory: cache.entry(key), openedAt: testHost().clock.now() };
        project.provide("images", record);

        return () => using.close();
    };
}

/** The store of scenario images of this test process, opened on first use. */
const STORE: { current: Promise<SimulationImageStore> | undefined } = { current: undefined };

/** Read the run's store of scenario images, opened once per test process. */
export function testImageStore(): Promise<SimulationImageStore> {
    STORE.current ??= openImageStore();

    return STORE.current;
}

/** Open the run's store of scenario images: its setup's directory, else this process's own. */
async function openImageStore(): Promise<SimulationImageStore> {
    // take the run's directory, else make this process's own, removing those of ended processes
    const provided = inject("images");
    const record = provided === undefined ? await processImages() : ImageRecord.parse(provided);
    const store = SimulationImage.store({ ...record, files: testHost().files });

    // record each build in a span of its own, apart from the test that restores it first
    const scope = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);

    return {
        directory: store.directory,
        image: (key, build) =>
            store.image(key, (directory) =>
                scope.span("destack.test.image.build", { "destack.image.key": key }, () =>
                    build(directory),
                ),
            ),
    };
}

/** Make this process's own images directory, removing those of ended processes. */
async function processImages(): Promise<schema.Infer<typeof ImageRecord>> {
    BunFileSystem.prune(PROCESS_IMAGES);
    const directory = await testHost().files.makeTemporaryDirectory(
        BunFileSystem.owned(PROCESS_IMAGES),
    );

    return { directory, openedAt: testHost().clock.now() };
}

/** Find the checkout's root above a path, the directory with the workspace's lockfile. */
async function rootOf(path: string): Promise<string> {
    let directory = dirname(path);
    while (!(await testHost().files.exists(join(directory, LOCKFILE)))) {
        const parent = dirname(directory);
        if (parent === directory) {
            throw new Error(`'${path}' is in no workspace with a '${LOCKFILE}'`);
        }
        directory = parent;
    }

    return directory;
}

/** List the directories of a path's package and its workspace dependencies, transitively. */
async function dependenciesOf(path: string, root: string): Promise<string[]> {
    // index the workspace's packages by name, across every pattern
    const workspace = WorkspaceManifest.parse(await readJson(join(root, "package.json")));
    const named = new Map<string, string>();
    for (const pattern of workspace.workspaces) {
        for (const directory of await expandOf(root, pattern.split("/"))) {
            const manifest = join(directory, "package.json");
            if (await testHost().files.exists(manifest)) {
                const { name } = BuildManifest.parse(await readJson(manifest));
                named.set(name, directory);
            }
        }
    }

    // walk from the path's package through every workspace dependency once
    const start = await packageOf(path, root);
    const visited = new Set<string>([start]);
    const pending = [start];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        const manifest = BuildManifest.parse(await readJson(join(next, "package.json")));
        const dependencies = Object.entries({
            ...manifest.peerDependencies,
            ...manifest.devDependencies,
            ...manifest.dependencies,
        });
        for (const [name, range] of dependencies) {
            const found = range.startsWith("workspace:") ? named.get(name) : undefined;
            if (found !== undefined && !visited.has(found)) {
                visited.add(found);
                pending.push(found);
            }
        }
    }

    return [...visited].map((each) => relative(root, each)).toSorted();
}

/** List the directories a workspace pattern's segments match below a directory, `*` any one. */
async function expandOf(directory: string, segments: readonly string[]): Promise<string[]> {
    // match the directory itself once no segment is left
    const [segment, ...rest] = segments;
    if (segment === undefined) {
        return [directory];
    }
    // descend into a named directory
    else if (segment !== "*") {
        const next = join(directory, segment);

        return (await testHost().files.exists(next)) ? expandOf(next, rest) : [];
    }
    // descend into every directory
    else {
        const entries = await testHost().files.readDirectory(directory);
        const matched = await Promise.all(
            entries
                .filter((entry) => entry.kind === "directory")
                .map((entry) => expandOf(join(directory, entry.name), rest)),
        );

        return matched.flat();
    }
}

/** Find the directory of the package a path belongs to, within the checkout. */
async function packageOf(path: string, root: string): Promise<string> {
    let directory = dirname(path);
    while (!(await testHost().files.exists(join(directory, "package.json")))) {
        if (directory === root) {
            throw new Error(`'${path}' belongs to no package below '${root}'`);
        }
        directory = dirname(directory);
    }

    return directory;
}

/** Hash every non-test source of some packages, and the lockfile, by path. */
async function digestsOf(
    root: string,
    packages: readonly string[],
): Promise<(readonly [string, Digest | null])[]> {
    // list the tracked and untracked files git does not ignore
    const command = ["git", "-C", root, "ls-files", "-z", "--cached", "--others"];
    const listing = testHost().process.spawn(
        [...command, "--exclude-standard", "--", ...packages],
        {
            stdout: "pipe",
            stderr: "pipe",
        },
    );
    const output = await listing.output();
    if (output.code !== 0) {
        const stderr = new TextDecoder().decode(output.stderr);
        throw new Error(`listing the template sources failed: '${stderr}'`);
    }
    const files = new TextDecoder()
        .decode(output.stdout)
        .split("\0")
        .filter((file) => file !== "" && !file.endsWith(".test.ts") && !file.endsWith(".md"))
        .toSorted();

    // hash each file in batches, a listed file deleted since as absent
    const digests: (readonly [string, Digest | null])[] = [];
    const listed = [...files, LOCKFILE];
    for (let start = 0; start < listed.length; start += READ_BATCH) {
        const batch = listed.slice(start, start + READ_BATCH);
        const hashed = await Promise.all(
            batch.map(async (file) => {
                const path = join(root, file);
                const digest = (await testHost().files.exists(path))
                    ? await Digest.of(await testHost().files.readFile(path), testHost().crypto)
                    : null;

                return [file, digest] as const;
            }),
        );
        digests.push(...hashed);
    }

    return digests;
}
/** Read a JSON file. */
async function readJson(path: string): Promise<unknown> {
    const parsed: unknown = JSON.parse(await testHost().files.readTextFile(path));

    return parsed;
}
