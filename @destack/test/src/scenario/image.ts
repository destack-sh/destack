import { BunFileSystem } from "@destack/environment/bun";
import { SimulationImage, type SimulationImageStore } from "@destack/environment/simulation";
import { type FileLock, type FileSystem, FileSystemError } from "@destack/environment";
import { Digest, schema } from "@destack/schema";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { inject } from "../project/inject.ts";
import type { TestProject } from "vitest/node";
import { testHost } from "../host/index.ts";

/** The prefix of a test process's own images directory, removed by a later process once it ends. */
const PROCESS_IMAGES = "destack-images-";

/** The directory of built images below the person's cache directory. */
const CACHE = join("destack", "images");

/** The hex digits of a checkout root's digest naming its images' directory: 64 bits. */
const CHECKOUT_DIGITS = 16;

/** The file with a checkout's root path, in the checkout's images directory. */
const ROOT_FILE = "root";

/** The suffix of the file a run locks shared while it uses an entry. */
const USE_SUFFIX = ".use";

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

/** A package's simulation images on disk: one entry directory per key of their inputs. */
export class SimulationImageCache {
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
        const using = await this.#files.lock(`${directory}${USE_SUFFIX}`, "shared");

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
                ? await this.#files.tryLock(`${path}${USE_SUFFIX}`, "exclusive")
                : undefined;

            // remove it, leaving its lock file, which a waiting process may have open
            if (used !== undefined) {
                await this.#files.remove(path, { recursive: true, force: true });
            }
            await used?.close();
        }
    }

    /** Remove the images of deleted checkouts below a directory, unless a run uses them. */
    static async collect(directory: string, files: FileSystem): Promise<void> {
        for (const checkout of await files.readDirectory(directory)) {
            // skip a checkout that exists or has no root file
            const path = join(directory, checkout.name);
            const root =
                checkout.kind === "directory"
                    ? await files.readTextFile(join(path, ROOT_FILE)).catch(FileSystemError.absent)
                    : undefined;
            if (root === undefined || (await files.exists(root))) {
                continue;
            }

            // remove its images
            await SimulationImageCache.#removeIdle(path, files);
        }
    }

    /** Remove a checkout's images unless a run uses one of its entries. */
    static async #removeIdle(directory: string, files: FileSystem): Promise<void> {
        // lock each entry's use file, and stop at one in use
        const locks: FileLock[] = [];
        try {
            for (const cache of await files.readDirectory(directory)) {
                const entries =
                    cache.kind === "directory"
                        ? await files.readDirectory(join(directory, cache.name))
                        : [];
                for (const entry of entries.filter((each) => each.name.endsWith(USE_SUFFIX))) {
                    const lock = await files.tryLock(
                        join(directory, cache.name, entry.name),
                        "exclusive",
                    );
                    if (lock === undefined) {
                        return;
                    }
                    locks.push(lock);
                }
            }

            // remove the directory
            await files.remove(directory, { recursive: true, force: true });
        } finally {
            for (const lock of locks) {
                await lock.close();
            }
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
        const { files, crypto } = testHost();
        const images = join(await files.cacheDirectory(), CACHE);
        const checkout = join(images, (await Digest.json(root, crypto)).slice(0, CHECKOUT_DIGITS));
        await files.mkdir(checkout, { recursive: true });
        await files.writeTextFile(join(checkout, ROOT_FILE), root);
        const directory = join(checkout, relative(root, path).replaceAll("/", "_"));

        // remove the images of deleted checkouts
        await SimulationImageCache.collect(images, files);

        // open the key's entry while in use, evicting other keys' entries no run uses
        const cache = new SimulationImageCache(directory, files);
        const using = await cache.open(key);
        const record = { directory: cache.entry(key), openedAt: testHost().clock.now() };
        project.provide("images", record);

        // read the run's provided values in this setup process too, as its image builds do
        inject.setup(project);

        // open the same store in the setup process, as its fixture worlds build there
        STORE.current = Promise.resolve(openStore(record));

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

/** Open a disk-backed image store recording this process's pid on contended build locks. */
function openStore(record: {
    readonly directory: string;
    readonly openedAt: number;
}): SimulationImageStore {
    const host = testHost();

    return SimulationImage.store({
        ...record,
        files: host.files,
        pid: host.process.id,
        onWait: (message) => host.process.stderr.writeSync(`${message}\n`),
    });
}

/** Open the run's store of scenario images: its setup's directory, else this process's own. */
async function openImageStore(): Promise<SimulationImageStore> {
    // take the run's directory, else make this process's own, removing those of ended processes
    const host = testHost();
    const provided = inject("images");
    if (provided !== undefined) {
        return openStore(ImageRecord.parse(provided));
    }
    BunFileSystem.prune(PROCESS_IMAGES);
    const directory = await host.files.makeTemporaryDirectory(BunFileSystem.owned(PROCESS_IMAGES));

    return openStore({ directory, openedAt: host.clock.now() });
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
