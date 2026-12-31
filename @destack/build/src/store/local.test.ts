import { BuildOrigin } from "./origin.ts";
import { TEST_START } from "@destack/test/world";
import type { Crypto } from "@destack/environment";
import { basename, dirname, join } from "node:path";
import { PackageVersion, type PackageRole } from "@destack/package";
import {
    BuildReader,
    BuildWriter,
    BuildImage,
    BuildManifest,
    BuildFileCache,
    MANIFEST_FORMAT,
    MANIFEST_PATH,
} from "@destack/package/manifest";
import { sql } from "@destack/db";
import { canonicalize, Digest, found, present } from "@destack/schema";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { testHost } from "@destack/test/host";
import { testSimulation } from "../test/world.ts";
import { LocalBuildStore } from "./local.ts";
import { BuildStore } from "./store.ts";
import { BuildObject } from "./object.ts";
import { BuildLayer, LAYER_BLOBS } from "@destack/package/manifest";
import { hoisted } from "../dependency/test/store.ts";
import { BuildTree } from "../dependency/tree.ts";
import { buildLocation } from "./table.ts";

/** Longer than the step of a file system's times, ext4's 4 ms at most. */
const MTIME_MILLISECONDS = 20;

/** An hour, in milliseconds. */
const HOUR_MILLISECONDS = 60 * 60_000;

/** A day, in milliseconds. */
const DAY_MILLISECONDS = 24 * 60 * 60_000;

/** A week and a moment, past which a collection drops an unrooted build. */
const WEEK_MILLISECONDS = 7 * 24 * 60 * 60_000 + 1;

/** The package most builds here build. */
const ANSWER = { id: "package-00000000-0000-7000-8000-00000000a001", name: "@example/answer" };

/** A library an image links beside its application. */
const LIBRARY = { id: "package-00000000-0000-7000-8000-00000000a002", name: "@example/library" };

/** The bytes a test stores as a blob. */
const MARKER = new TextEncoder().encode("stored");

/** The digest of a build that no store has. */
const MISSING_BUILD = Digest.parse("c".repeat(64));

/** The tag of the oldest manifest format stores read, which its steps upgrade. */
const OLDEST_MANIFEST = `${MANIFEST_FORMAT.tag.slice(0, MANIFEST_FORMAT.tag.lastIndexOf("/"))}/${MANIFEST_FORMAT.oldest}`;

/** Write a build of one module in memory, as a builder writes one, with its requirements. */
async function written(
    text: string,
    crypto: Crypto,
    built: { readonly id: string; readonly name: string; readonly role?: PackageRole } = ANSWER,
    requires: Readonly<Record<string, string>> = {},
    extra: Readonly<Record<string, string>> = {},
): Promise<BuildReader> {
    // write the module importing every requirement
    const bytes = new Map<string, Uint8Array<ArrayBuffer>>();
    const writer = new BuildWriter(
        {
            write: async (path, contents) => {
                bytes.set(path, contents);
            },
        },
        crypto,
    );
    await writer.write("src/answer.ts", new TextEncoder().encode(text));
    for (const [path, contents] of Object.entries(extra)) {
        await writer.write(path, new TextEncoder().encode(contents));
    }
    await writer.write(
        "package.json",
        new TextEncoder().encode(
            JSON.stringify({ name: built.name, exports: {}, dependencies: requires }),
        ),
    );
    const { role = "app", ...named } = built;
    const manifestBytes = await writer.finish({
        destack: "2026.11.0",
        singletons: [],
        role,
        sideEffects: true,
        package: PackageVersion.parse({ ...named, version: "2026.9.0" }),
        outputs: {
            bun: {
                runtime: "bun",
                emit: true,
                workloads: {},
                views: {},
                directory: "src",
                exports: {
                    ".": {
                        path: "src/answer.ts",
                        imports: Object.keys(requires),
                        stylesheets: [],
                        assets: [],
                    },
                },
                peers: {},
            },
        },
        requires,
    });

    return new BuildReader(
        manifestBytes,
        async (path) => new Blob([found(bytes, path)]).stream(),
        crypto,
        new BuildFileCache(),
    );
}

/** Write a build's files and manifest into a new directory of a store, as a compiler writes one. */
async function writtenDirectory(store: LocalBuildStore, reader: BuildReader): Promise<string> {
    const { files } = store.environment;
    const directory = await store.makeTemporaryDirectory("built-");
    for (const file of await reader.references()) {
        const destination = join(directory, file.path);
        await files.mkdir(dirname(destination), { recursive: true });
        await files.writeFile(
            destination,
            await new Response(await reader.stream(file.path)).bytes(),
        );
    }
    await files.writeFile(join(directory, MANIFEST_PATH), reader.bytes);

    return directory;
}

/** Store the image of a build running alone, returning its digest. */
async function imageAlone(store: BuildStore, root: Digest): Promise<Digest> {
    return await store.putImage(BuildImage.of(root));
}

/** Read a build's entry of an image as a tree places it. */
function entryOf(reader: BuildReader, manifest: Digest) {
    return {
        kind: "destack" as const,
        package: BuildManifest.package(reader.manifest),
        manifest,
    };
}

test("reopen one store", async () => {
    // store a blob, then reopen the store, as a process of another toolchain does
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    const marker = await Digest.of(MARKER, environment.crypto);
    {
        await using store = await LocalBuildStore.open(directory, environment);
        await store.write(
            BuildObject.files([{ digest: marker, bytes: MARKER }]),
            BuildOrigin.machine,
        );
    }
    await using reopened = await LocalBuildStore.open(directory, environment);

    // read the blob from the store's files below its version, beside its database and images
    const versions = await files.readDirectory(directory);
    const entries = await files.readDirectory(reopened.directory);
    expect({
        versions: versions.map((entry) => entry.name).toSorted(),
        entries: entries
            .map((entry) => entry.name)
            .filter((name) => !name.startsWith("store.db-"))
            .toSorted(),
        isStored: (await reopened.has([marker]))[0],
    }).toEqual({
        versions: [LocalBuildStore.version, `${LocalBuildStore.version}.lock`],
        entries: ["files", "store.db", "store.lock", "tmp", "trees"],
        isStored: true,
    });
});

test("evict a build with its pooled copy and its tree", async () => {
    // pool two builds a minute apart, and lay out the older one's tree
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await environment.files.makeTemporaryDirectory("test-stores-");
    await using store = await LocalBuildStore.open(directory, environment);
    const move = async (text: string) =>
        await store.move(await writtenDirectory(store, await written(text, environment.crypto)));
    const older = await move("export const answer = 1;");
    await simulation.jump(simulation.clock.now() + 60_000);
    const size = await store.size();
    const newer = await move("export const answer = 2;");
    const tree = join(store.trees, older);
    await environment.files.mkdir(tree, { recursive: true });

    // evict to the size of one build
    await store.cache.evict(size);
    expect({
        stored: [await store.contains(older), await store.contains(newer)],
        pooled: (await environment.files.readDirectory(store.pooled)).map(({ name }) => name),
        isTreeKept: await environment.files.exists(tree),
        size: await store.size(),
    }).toEqual({ stored: [false, true], pooled: [newer], isTreeKept: false, size });
});

test("evict what the last run alone wrote before what every run uses", async () => {
    // cache a build in a first run
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await environment.files.makeTemporaryDirectory("test-stores-");
    const run = async (work: (store: LocalBuildStore) => Promise<void>) => {
        await using store = await LocalBuildStore.open(directory, environment);
        await work(store);
        await simulation.jump(simulation.clock.now() + HOUR_MILLISECONDS);
    };
    const keys = { every: Digest.parse("a".repeat(64)), once: Digest.parse("b".repeat(64)) };
    const cached = async (store: LocalBuildStore, key: Digest, text: string) => {
        const manifest = await store.put(await written(text, environment.crypto));
        await store.cache.set(key, { kind: "build", manifest });
    };
    await run((store) => cached(store, keys.every, "export const answer = 1;"));

    // use it in a second run, which caches another build, and use it in a third
    await run(async (store) => {
        await store.cache.get(keys.every);
        await cached(store, keys.once, "export const answer = 2;");
    });
    await run(async (store) => void (await store.cache.get(keys.every)));

    // evict to just below both
    await using store = await LocalBuildStore.open(directory, environment);
    await store.cache.evict((await store.size()) - 1);
    expect({
        every: (await store.cache.get(keys.every))?.kind,
        once: (await store.cache.get(keys.once))?.kind,
    }).toEqual({ every: "build", once: undefined });
});

test("release every lease when nothing may stay", async () => {
    // store three files leased until three different days
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await environment.files.makeTemporaryDirectory("test-stores-");
    await using store = await LocalBuildStore.open(directory, environment);
    for (const day of [1, 2, 3]) {
        const bytes = new TextEncoder().encode(`stored ${day}`);
        const digest = await Digest.of(bytes, environment.crypto);
        await store.write(BuildObject.files([{ digest, bytes }]), BuildOrigin.machine);
        await store.blobs.lease([digest], simulation.clock.now() + day * DAY_MILLISECONDS);
    }
    const leased = await store.blobs.leases(1);

    // evict to nothing, which releases and deletes them all
    await store.cache.evict(0);
    expect({
        leased: leased.length,
        after: await store.blobs.leases(1),
        size: await store.size(),
    }).toEqual({
        leased: 3,
        after: [],
        size: 0,
    });
});

test("place stored and layered files", async () => {
    // store a blob, and layer a build another store wrote to a distribution over the same store
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using store = await LocalBuildStore.open(join(directory, "store"), environment);
    const marker = await Digest.of(MARKER, crypto);
    await store.write(BuildObject.files([{ digest: marker, bytes: MARKER }]), BuildOrigin.machine);
    const build = await written("export const answer = 42;", crypto);
    await using distributor = await LocalBuildStore.temporary(environment);
    await distributor.writeLayer(
        [await imageAlone(distributor, await distributor.put(build))],
        [],
        join(directory, "distribution"),
        "computer",
    );
    const layer = await BuildLayer.open(join(directory, "distribution"), environment);
    await using layered = await LocalBuildStore.of({
        blobs: store.blobs,
        directory: join(directory, "layered"),
        trees: LocalBuildStore.ownedTrees(join(directory, "layered")),
        environment,
        layer,
    });

    // write each to a fresh folder and read the bytes back
    const module = await build.file("src/answer.ts");
    const placed = {
        stored: join(directory, "out", "stored"),
        layered: join(directory, "out", "src", "answer.ts"),
    };
    await layered.place([
        {
            file: { path: "stored", digest: marker },
            destination: placed.stored,
        },
        { file: module, destination: placed.layered },
    ]);
    expect([
        await files.readTextFile(placed.stored),
        await files.readTextFile(placed.layered),
    ]).toEqual(["stored", "export const answer = 42;"]);
});

test("link a run tree's files", async () => {
    // layer a build another store wrote to a distribution
    const environment = testSimulation().environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const release = await distributor.put(
        await written("export const answer = 42;", crypto, ANSWER),
    );
    const image = BuildImage.of(release);
    await distributor.writeLayer(
        [await distributor.putImage(image)],
        [],
        join(directory, "distribution"),
        "computer",
    );

    // realize its run tree with links, then on a host that refuses them
    const layer = await BuildLayer.open(join(directory, "distribution"), environment);
    const realize = async (name: string) => {
        const path = join(directory, name);
        await using store = await LocalBuildStore.open(path, environment);
        await using layered = await LocalBuildStore.of({
            blobs: store.blobs,
            directory: join(path, "layered"),
            trees: LocalBuildStore.ownedTrees(join(path, "layered")),
            environment,
            layer,
        });
        const { directories } = await layered.tree(image, "bun");
        const placed = present(directories["@example/answer"], "the app's directory");

        return await files.readTextFile(join(placed, "src/answer.ts"));
    };
    const linked = await realize("linked");
    const refused = vi.spyOn(files, "link").mockRejectedValue(new Error("refused"));
    onTestFinished(() => refused.mockRestore());
    const cloned = await realize("cloned");

    // compare the layer's own files with their digests
    const references = await (await distributor.contents(release)).references();
    const digests = await Promise.all(
        references.map(async ({ path, digest }) => {
            const bytes = await files.readFile(present(await layer.file(digest), path));

            return await Digest.of(bytes, crypto);
        }),
    );
    expect({ linked, cloned, isRefused: refused.mock.calls.length > 0, digests }).toEqual({
        linked: "export const answer = 42;",
        cloned: "export const answer = 42;",
        isRefused: true,
        digests: references.map(({ digest }) => digest),
    });
});

test("read external files from the toolchain", async () => {
    // ship a build with a module that runs and a file that does not as an application's layer
    const environment = testSimulation().environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const release = await distributor.put(
        await written("export const answer = 42;", crypto, ANSWER, {}, { "notes.md": "notes" }),
    );
    const image = await imageAlone(distributor, release);
    const shipped = join(directory, "packages");
    await distributor.writeLayer([image], [], shipped, "application");

    // write the files it leaves out into a toolchain
    const layer = await BuildLayer.open(shipped, environment);
    const toolchain = join(directory, "toolchain");
    await files.mkdir(toolchain);
    for (const { digest } of layer.external()) {
        await files.writeFile(join(toolchain, digest), await distributor.bytes(digest));
    }

    // read the build's files over the layer, noting which come from the toolchain
    const asked: string[] = [];
    const path = join(directory, "store");
    await using store = await LocalBuildStore.open(join(directory, "blobs"), environment);
    await using layered = await LocalBuildStore.of({
        blobs: store.blobs,
        directory: path,
        trees: LocalBuildStore.ownedTrees(path),
        environment,
        layer: await BuildLayer.open(shipped, environment, async () => ({
            file: (digest) => {
                asked.push(digest);

                return join(toolchain, digest);
            },
        })),
    });
    const reader = await layered.contents(release);
    const read = async (name: string) => new TextDecoder().decode(await reader.load(name));
    const run = [await read("src/answer.ts"), asked.length];
    const compile = await read("notes.md");
    const notes = await reader.file("notes.md");
    expect({ run, compile, asked }).toEqual({
        run: ["export const answer = 42;", 0],
        compile: "notes",
        asked: [notes.digest],
    });

    // refuse a file that the toolchain lacks
    expect(await refusal(layer.file(notes.digest))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "LAYER_FILE_BROKEN",
        `the toolchain has no file '${notes.digest}' of the layer`,
    ]);
});

test("keep copied-up images", async () => {
    // lay out an image whose build comes only from a layer
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using store = await LocalBuildStore.open(join(directory, "store"), environment);
    await using distributor = await LocalBuildStore.temporary(environment);
    const release = await distributor.put(await written("export const answer = 42;", crypto));
    const image = await imageAlone(distributor, release);
    const distribution = join(directory, "distribution");
    await distributor.writeLayer([image], [], distribution, "computer");

    // copy it up with its build in a store over the layer
    const path = join(directory, "copied");
    {
        await using layered = await LocalBuildStore.of({
            blobs: store.blobs,
            directory: path,
            trees: LocalBuildStore.ownedTrees(path),
            environment,
            layer: await BuildLayer.open(distribution, environment),
        });
        await layered.copyUp([
            { kind: "image", digest: image },
            { kind: "manifest", digest: release },
        ]);
    }

    // read the image's build's module over an empty layer
    await using reopened = await LocalBuildStore.of({
        blobs: store.blobs,
        directory: path,
        trees: LocalBuildStore.ownedTrees(path),
        environment,
    });
    const read = await reopened.contents((await reopened.image(image)).root);

    expect(new TextDecoder().decode(await read.load("src/answer.ts"))).toBe(
        "export const answer = 42;",
    );
});

test("keep attached files once their layer is gone", async () => {
    // lay out a build's files in a layer
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using store = await LocalBuildStore.open(join(directory, "store"), environment);
    await using distributor = await LocalBuildStore.temporary(environment);
    const release = await distributor.put(await written("export const answer = 42;", crypto));
    const image = await imageAlone(distributor, release);
    const distribution = join(directory, "distribution");
    await distributor.writeLayer([image], [], distribution, "computer");
    const shipped = await BuildObject.of(distributor, [{ kind: "manifest", digest: release }]);
    const attached = shipped
        .filter((object) => object.kind === "file")
        .map(({ digest, size }) => ({
            path: `copy/${digest}`,
            digest,
            size,
            mediaType: "application/octet-stream",
        }));

    // attach them to an own build in a store over the layer
    const path = join(directory, "attached");
    let subject: Digest;
    {
        await using layered = await LocalBuildStore.of({
            blobs: store.blobs,
            directory: path,
            trees: LocalBuildStore.ownedTrees(path),
            environment,
            layer: await BuildLayer.open(distribution, environment),
        });
        subject = await layered.put(await written("export const other = 1;", crypto));
        await layered.attach(subject, attached);
    }

    // list and have them over an empty layer
    await using reopened = await LocalBuildStore.of({
        blobs: store.blobs,
        directory: path,
        trees: LocalBuildStore.ownedTrees(path),
        environment,
    });
    const listed = await reopened.attachments(subject);

    expect([
        attached.length > 0,
        listed,
        await reopened.has(listed.map((file) => file.digest)),
    ]).toEqual([
        true,
        attached.toSorted((left, right) => (left.path < right.path ? -1 : 1)),
        attached.map(() => true),
    ]);
});

test("keep images of owned builds once their layer is gone", async () => {
    // lay out an image whose build comes only from a layer
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using store = await LocalBuildStore.open(join(directory, "store"), environment);
    await using distributor = await LocalBuildStore.temporary(environment);
    const release = await distributor.put(await written("export const answer = 42;", crypto));
    const image = await imageAlone(distributor, release);
    const distribution = join(directory, "distribution");
    await distributor.writeLayer([image], [], distribution, "computer");

    // copy up the build, then the image, in a store over the layer
    const path = join(directory, "copied");
    {
        await using layered = await LocalBuildStore.of({
            blobs: store.blobs,
            directory: path,
            trees: LocalBuildStore.ownedTrees(path),
            environment,
            layer: await BuildLayer.open(distribution, environment),
        });
        await layered.copyUp([{ kind: "manifest", digest: release }]);
        await layered.copyUp([{ kind: "image", digest: image }]);
    }

    // keep the image over an empty layer
    await using reopened = await LocalBuildStore.of({
        blobs: store.blobs,
        directory: path,
        trees: LocalBuildStore.ownedTrees(path),
        environment,
    });

    expect(await reopened.contains(image)).toBe(true);
});

test("keep overlay images while mounted", async () => {
    // put an image whose build a store has only through its layer
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using store = await LocalBuildStore.open(join(directory, "store"), environment);
    await using distributor = await LocalBuildStore.temporary(environment);
    const release = await distributor.put(await written("export const answer = 42;", crypto));
    const image = await imageAlone(distributor, release);
    const distribution = join(directory, "distribution");
    await distributor.writeLayer([image], [], distribution, "computer");
    let isKept: boolean;
    {
        await using layered = await LocalBuildStore.of({
            blobs: store.blobs,
            directory: join(directory, "layered"),
            trees: LocalBuildStore.ownedTrees(join(directory, "layered")),
            environment,
            layer: await BuildLayer.open(distribution, environment),
        });
        await layered.putImage(BuildImage.of(release));
        isKept = await layered.contains(image);
    }

    // lose the image with the layer, as its build was never copied up
    await using reopened = await LocalBuildStore.of({
        blobs: store.blobs,
        directory: join(directory, "layered"),
        trees: LocalBuildStore.ownedTrees(join(directory, "layered")),
        environment,
    });
    expect([isKept, await reopened.contains(image)]).toEqual([true, false]);
});

test("pull the outputs a runtime loads once a layer is gone", async () => {
    // layer an image of an application beside a library it never imports
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using store = await LocalBuildStore.open(join(directory, "store"), environment);
    await using distributor = await LocalBuildStore.temporary(environment);
    const library = await distributor.put(
        await written("export const library = 1;", crypto, LIBRARY),
    );
    const application = await distributor.put(await written("export const answer = 42;", crypto));
    const linked = BuildImage.of(application, {
        [library]: {},
        [application]: { [LIBRARY.name]: library },
    });
    const image = await distributor.putImage(linked);
    const distribution = join(directory, "distribution");
    await distributor.writeLayer([image], [], distribution, "computer");
    {
        await using layered = await LocalBuildStore.of({
            blobs: store.blobs,
            directory: join(directory, "layered"),
            trees: LocalBuildStore.ownedTrees(join(directory, "layered")),
            environment,
            layer: await BuildLayer.open(distribution, environment),
        });
        await layered.putImage(linked);
    }

    // pull it for Bun without the layer, as a machine does once its distribution changes
    await using reopened = await LocalBuildStore.of({
        blobs: store.blobs,
        directory: join(directory, "layered"),
        trees: LocalBuildStore.ownedTrees(join(directory, "layered")),
        environment,
    });
    const root = { kind: "image" as const, digest: image };
    await reopened.pull(distributor, root, ["bun"], BuildOrigin.machine);
    expect({
        isLoadable: await reopened.isLoadable(root, ["bun"]),
        outputs: [
            await reopened.containsOutput(application, "bun"),
            await reopened.containsOutput(library, "bun"),
        ],
    }).toEqual({ isLoadable: true, outputs: [true, false] });
});

test("pull an image once for each runtime", async () => {
    // store an image at a distributor, with notes no runtime loads
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    await using distributor = await LocalBuildStore.temporary(environment);
    await using store = await LocalBuildStore.temporary(environment);
    const build = await distributor.put(
        await written(
            "export const answer = 42;",
            environment.crypto,
            ANSWER,
            {},
            { "docs/notes.txt": "kept" },
        ),
    );
    const image = await imageAlone(distributor, build);
    const root = { kind: "image" as const, digest: image };

    // count the reads and streamed entries each pull makes
    let reads = 0;
    let entries = 0;
    const source = {
        closure: async function* (
            targetRoot: Parameters<typeof distributor.closure>[0],
            request: Parameters<typeof distributor.closure>[1],
        ) {
            reads += 1;
            for await (const entry of distributor.closure(targetRoot, request)) {
                entries += 1;
                yield entry;
            }
        },
    };
    const pull = async (runtime: "bun" | "browser") => {
        reads = 0;
        entries = 0;
        await store.pull(source, root, [runtime], BuildOrigin.machine);

        return [reads, entries > 0] as const;
    };

    // read once for each runtime, sending entries only on the first pull for each runtime
    expect({
        first: await pull("bun"),
        again: await pull("bun"),
        other: await pull("browser"),
        last: await pull("browser"),
    }).toEqual({
        first: [1, true],
        again: [1, false],
        other: [1, true],
        last: [1, false],
    });
});

test("rewrite a layer's missing blobs alone", async () => {
    // write a computer layer of one release
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using store = await LocalBuildStore.open(join(directory, "store"), environment);
    const first = await imageAlone(
        store,
        await store.put(await written("export const a = 1;", crypto)),
    );
    const distribution = join(directory, "distribution");
    await store.writeLayer([first], [], distribution, "computer");

    // mark a written blob, and leave a stale blob and a partial write beside it
    const blobs = join(distribution, LAYER_BLOBS);
    const names = async () =>
        (await files.readDirectory(blobs)).map((entry) => entry.name).toSorted();
    const [kept] = await names();
    const marked = join(blobs, present(kept, "a written blob"));
    await files.writeTextFile(marked, "marked");
    const stale = "0".repeat(64);
    await files.writeTextFile(join(blobs, stale), "stale");
    await files.writeTextFile(join(blobs, `${stale}.1.partial`), "partial");

    // write it again with a second release, then prune it
    const second = await imageAlone(
        store,
        await store.put(await written("export const b = 2;", crypto, LIBRARY)),
    );
    await store.writeLayer([first, second], [], distribution, "computer");
    await store.pruneLayer(distribution);
    const fresh = join(directory, "fresh");
    await store.writeLayer([first, second], [], fresh, "computer");

    // expect the fresh layer's blobs, the marked one kept as written and the others removed
    expect({
        names: await names(),
        marked: await files.readTextFile(marked),
    }).toEqual({
        names: (await files.readDirectory(join(fresh, LAYER_BLOBS)))
            .map((entry) => entry.name)
            .toSorted(),
        marked: "marked",
    });
});

test("keep a build's manifest bytes through stores, pools and layers", async () => {
    // write a build in the oldest manifest format
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    const current = await written("export const answer = 42;", crypto);
    const oldest = { ...current.manifest, format: OLDEST_MANIFEST };
    const bytes = new TextEncoder().encode(canonicalize(oldest));
    const build = new BuildReader(bytes, current.stream, crypto, new BuildFileCache());
    const digest = await build.digest();

    // store it, copy it to a second store, and pool it there
    await using first = await LocalBuildStore.open(join(directory, "first"), environment);
    await using second = await LocalBuildStore.open(join(directory, "second"), environment);
    const stored = await first.put(build);
    const copied = await second.put(await first.contents(stored));
    const pooled = await second.pool(await second.contents(copied));

    // layer its image, and read it through a store over the layer
    const image = await imageAlone(second, copied);
    const distribution = join(directory, "distribution");
    await second.writeLayer([image], [], distribution, "computer");
    const path = join(directory, "layered");
    await using layered = await LocalBuildStore.of({
        blobs: second.blobs,
        directory: path,
        trees: LocalBuildStore.ownedTrees(path),
        environment,
        layer: await BuildLayer.open(distribution, environment),
    });
    const root = (await layered.image(image)).root;
    const read = await layered.contents(root);

    // keep the written bytes, their digest and the manifest at every step
    expect({
        stored,
        copied,
        root,
        pooled: new Uint8Array(await files.readFile(join(pooled, MANIFEST_PATH))),
        layered: read.bytes,
        digest: await read.digest(),
        manifest: read.manifest,
    }).toEqual({
        stored: digest,
        copied: digest,
        root: digest,
        pooled: bytes,
        layered: bytes,
        digest,
        manifest: oldest,
    });
});

test("link closures only", async () => {
    // store an app requiring a library it runs with
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    await using store = await LocalBuildStore.temporary(environment);
    const release = async (name: string, id: string, isStored: boolean) => {
        const reader = await written(`export const ${name} = 1;`, crypto, {
            id,
            name: `@example/${name}`,
        });

        return {
            kind: "destack" as const,
            package: BuildManifest.package(reader.manifest),
            manifest: isStored ? await store.put(reader) : await reader.digest(),
        };
    };
    const library = await release("library", "package-00000000-0000-7000-8000-00000000a002", true);
    const tool = await release("tool", "package-00000000-0000-7000-8000-00000000a003", false);
    const app = await written("export const app = 1;", crypto, ANSWER, {
        "@example/library": "^2026.9.0",
        "@example/tool": "^2026.9.0",
    });
    const built = entryOf(app, await store.put(app));

    // materialize it running on Bun over a closure leaving the tool out
    const closure = new Set([built.manifest, library.manifest]);
    const entries = {
        "@example/answer": built,
        "@example/library": library,
        "@example/tool": tool,
    };
    const tree = await BuildTree.materialize(store, ...hoisted(entries), store.trees, {
        kind: "run",
        runtime: "bun",
        closure,
    });
    const modules = join(present(tree.directories["@example/answer"], "the app"), "..");

    // link the library beside the app but not the tool, and list both roots
    expect({
        linked: (await files.readDirectory(modules)).map((entry) => entry.name).toSorted(),
        roots: (await tree.roots(files)).map((root) => root.slice(root.lastIndexOf("/") + 1)),
    }).toEqual({
        linked: ["answer", "library"],
        roots: [
            `${built.manifest}+${await Digest.json([`${built.manifest} @example/library ${library.manifest}`], crypto)}.v8.bun`,
            `${library.manifest}.v8.bun`,
        ].toSorted(),
    });
});

test("move trees after links", async () => {
    // record each tree the store moves into its trees
    const simulation = testSimulation();
    const base = simulation.environment("test");
    const moved: string[] = [];
    const rename = async (from: string, to: string) => {
        await base.files.rename(from, to);
        moved.push(to.slice(to.lastIndexOf("/") + 1));
    };
    const files = new Proxy(base.files, {
        get: (target, key): unknown => {
            // record renames, and call every other method on the file system itself
            const value: unknown = Reflect.get(target, key);
            if (key === "rename") {
                return rename;
            } else if (typeof value === "function") {
                const bound: unknown = value.bind(target);

                return bound;
            } else {
                return value;
            }
        },
    });
    const environment = { ...base, files };
    const { crypto } = environment;
    await using store = await LocalBuildStore.temporary(environment);
    const library = await written("export const library = 1;", crypto, {
        id: "package-00000000-0000-7000-8000-00000000a002",
        name: "@example/library",
    });
    const required = entryOf(library, await store.put(library));
    const app = await written("export const app = 1;", crypto, ANSWER, {
        "@example/library": "^2026.9.0",
    });
    const built = entryOf(app, await store.put(app));

    // materialize the app running on Bun
    const entries = { "@example/answer": built, "@example/library": required };
    await BuildTree.materialize(store, ...hoisted(entries), store.trees, {
        kind: "run",
        runtime: "bun",
        closure: new Set([built.manifest, required.manifest]),
    });

    // move the library's tree in before the app's, which links it
    expect(moved.filter((name) => name.endsWith(".bun"))).toEqual([
        `${required.manifest}.v8.bun`,
        `${built.manifest}+${await Digest.json([`${built.manifest} @example/library ${required.manifest}`], crypto)}.v8.bun`,
    ]);
});

test("place only the builds an image links", async () => {
    // store an app importing a library and a package its image leaves out
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using store = await LocalBuildStore.temporary(environment);
    const reader = await written("export const library = 1;", crypto, {
        id: "package-00000000-0000-7000-8000-00000000a002",
        name: "@example/library",
        role: "library",
    });
    const library = await store.put(reader);
    const app = await written("export const app = 1;", crypto, ANSWER, {
        "@example/library": "^2026.9.0",
        "@example/object": "^2026.11.0",
    });
    const root = await store.put(app);

    // place the app and the library alone
    const image = BuildImage.of(root, { [root]: { "@example/library": library }, [library]: {} });
    const tree = await store.tree(image, "bun");
    expect(Object.keys(tree.directories).toSorted()).toEqual([
        "@example/answer",
        "@example/library",
    ]);
});

test("reopen realized trees in a moved store", async () => {
    // realize an app's tree in a store
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const parent = await files.realPath(await files.makeTemporaryDirectory("test-stores-"));
    const [before, after] = [join(parent, "before"), join(parent, "after")];
    const app = await written("export const app = 1;", crypto, ANSWER);
    let image: BuildImage;
    {
        await using store = await LocalBuildStore.open(before, environment);
        const root = await store.put(app);
        image = BuildImage.of(root, { [root]: {} });
        await store.tree(image, "bun");
    }

    // move the store whole, then read the tree it realized at its new place
    await files.rename(before, after);
    await using moved = await LocalBuildStore.open(after, environment);
    const tree = await moved.tree(image, "bun");
    const directory = present(tree.directories["@example/answer"], "the app's directory");

    expect({
        isMoved: directory.startsWith(`${after}/`),
        isPresent: await files.exists(directory),
    }).toEqual({ isMoved: true, isPresent: true });
});

test("open a realized tree from its record alone", async () => {
    // realize an app's tree, then open it again
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.realPath(await files.makeTemporaryDirectory("test-store-"));
    await using store = await LocalBuildStore.open(directory, environment);
    const root = await store.put(await written("export const app = 1;", crypto, ANSWER));
    const image = BuildImage.of(root, { [root]: {} });
    const realized = await store.tree(image, "bun");

    // reopen the store fresh so manifest caches are empty, then open the realized tree again
    await using reopened = await LocalBuildStore.open(directory, environment);
    const opened = await reopened.tree(image, "bun");

    // read the record and check the tree exists, reading no package file
    const spans = (await Recording.read(simulation.telemetry)).spans.filter(
        (span) => span.name === "destack.build.tree",
    );
    expect({
        reads: spans.at(-1)?.attributes["destack.file.read.count"],
        packages: opened.packages,
    }).toEqual({ reads: 2, packages: realized.packages });
});

test("realize a tree again when its directory is gone", async () => {
    // realize an app's tree, then remove its placed directories while keeping its record
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.realPath(await files.makeTemporaryDirectory("test-store-"));
    await using store = await LocalBuildStore.open(directory, environment);
    const root = await store.put(await written("export const app = 1;", crypto, ANSWER));
    const image = BuildImage.of(root, { [root]: {} });
    const realized = await store.tree(image, "bun");
    for (const placed of await realized.roots(files)) {
        await files.remove(placed, { recursive: true, force: true });
    }

    // reopen the store and request the tree again, which places it anew
    await using reopened = await LocalBuildStore.open(directory, environment);
    const rebuilt = await reopened.tree(image, "bun");
    const answer = present(rebuilt.directories["@example/answer"], "the app's directory");

    expect({
        isPresent: await files.exists(join(answer, "src/answer.ts")),
        packages: rebuilt.packages,
    }).toEqual({ isPresent: true, packages: realized.packages });
});

test("keep realized trees across a prune", async () => {
    // realize an app's tree, then prune the store
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.realPath(await files.makeTemporaryDirectory("test-store-"));
    await using store = await LocalBuildStore.open(directory, environment);
    const root = await store.put(await written("export const app = 1;", crypto, ANSWER));
    await store.tree(BuildImage.of(root, { [root]: {} }), "bun");
    const before = await files.readDirectory(store.realized);
    await store.prune();

    // keep the one record, as its directories still stand
    const after = await files.readDirectory(store.realized);
    expect({ records: before.length, kept: after.map((entry) => entry.name) }).toEqual({
        records: 1,
        kept: before.map((entry) => entry.name),
    });
});

test("share between opens", async () => {
    // open the store twice at once, as two test processes do
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using first = await LocalBuildStore.open(directory, environment);
    await using second = await LocalBuildStore.open(directory, environment);

    // read through each open what the other stored
    const bytes = { first: new TextEncoder().encode("first"), second: MARKER };
    const digests = {
        first: await Digest.of(bytes.first, environment.crypto),
        second: await Digest.of(bytes.second, environment.crypto),
    };
    await first.write(
        BuildObject.files([{ digest: digests.first, bytes: bytes.first }]),
        BuildOrigin.machine,
    );
    await second.write(
        BuildObject.files([{ digest: digests.second, bytes: bytes.second }]),
        BuildOrigin.machine,
    );
    expect([
        (await second.has([digests.first]))[0],
        (await first.has([digests.second]))[0],
    ]).toEqual([true, true]);
});

test("retain during concurrent opens", async () => {
    // put the files of a build in flight, as a compiler stores them before the manifest
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using building = await LocalBuildStore.open(directory, environment);
    const build = await written("export const answer = 42;\n", environment.crypto);
    const distributed = await build.references();
    for (const file of distributed) {
        await building.write(
            BuildObject.files([{ digest: file.digest, bytes: await build.load(file.path) }]),
            BuildOrigin.machine,
        );
    }

    // collect twice elsewhere a week on, which skips the store while it is open
    await simulation.jump(simulation.clock.now() + WEEK_MILLISECONDS);
    await LocalBuildStore.collect(directory, environment);
    await simulation.jump(simulation.clock.now() + WEEK_MILLISECONDS);
    await LocalBuildStore.collect(directory, environment);

    // retain every file the build put before its manifest
    const stored = await building.has(distributed.map((file) => file.digest));
    expect(stored).toEqual(distributed.map(() => true));
});

test("remove other versions' idle stores", async () => {
    // place two stores of other toolchains, one open, and a file of another tool
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.makeTemporaryDirectory("test-stores-");
    for (const version of ["v1.1", "v2.1"]) {
        await files.mkdir(join(root, version, "files"), { recursive: true });
        await files.writeFile(join(root, version, "files", "blob"), MARKER);
    }
    await using open = await files.lock(join(root, "v2.1", "store.lock"), "shared");
    await files.writeFile(join(root, "other"), MARKER);

    // collect this toolchain's store
    await LocalBuildStore.collect(root, environment);

    // remove only the idle store of another version
    const names = (await files.readDirectory(root)).map((entry) => entry.name).toSorted();
    expect(names).toEqual(
        [
            LocalBuildStore.version,
            `${LocalBuildStore.version}.lock`,
            "other",
            "v2.1",
            "v2.1.lock",
        ].toSorted(),
    );
});

test("collect unretained builds immediately when forced within the daily window", async () => {
    // collect once so the daily window has not passed
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await environment.files.makeTemporaryDirectory("test-stores-");
    await LocalBuildStore.collect(directory, environment);

    // write a retained build and enough unretained builds to leave sparse free pages on prune
    let kept: Digest;
    const dropped: Digest[] = [];
    {
        await using store = await LocalBuildStore.open(directory, environment);
        kept = await store.put(await written("export const answer = 42;\n", environment.crypto));
        await store.retain("warm", new Set([kept]));
        for (let index = 0; index < 40; index += 1) {
            const payload = `export const chunk = ${JSON.stringify("x".repeat(8192))};\n// ${index}\n`;
            dropped.push(await store.put(await written(payload, environment.crypto)));
        }
    }

    // force collection within the daily window and confirm only the retained build stays and vacuum runs
    await LocalBuildStore.collect(directory, environment, { maxBytes: 0, isForced: true });
    await using reopened = await LocalBuildStore.open(directory, environment);
    expect([
        (await reopened.find(kept)) !== undefined,
        await Promise.all(dropped.map((digest) => reopened.find(digest))),
    ]).toEqual([true, dropped.map(() => undefined)]);
});

test("open a store that a collection removes meanwhile", async () => {
    // hold the store's lock as a collection of another version does
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.makeTemporaryDirectory("test-stores-");
    const directory = join(root, LocalBuildStore.version);
    await files.mkdir(directory);
    const removing = await files.lock(`${directory}.lock`, "exclusive");

    // open the store meanwhile, then remove its directory and its lock, and release
    const opening = LocalBuildStore.open(root, environment);
    await files.remove(directory, { recursive: true });
    await files.remove(`${directory}.lock`);
    await removing.close();

    // open it in a new directory
    await using opened = await opening;
    expect(opened.directory).toBe(await files.realPath(directory));
});

test("delete dead processes' temp dirs", async () => {
    // write in a live store's temporary directory, and leave one behind as an ended process does
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    await using live = await LocalBuildStore.open(directory, environment);
    const created = await live.makeTemporaryDirectory("build-");
    const temporaries = dirname(dirname(created));
    await files.mkdir(join(temporaries, "ended", "build-1"), { recursive: true });
    await files.writeTextFile(join(temporaries, "ended.lock"), "");

    // open another store, which deletes the ended directory and keeps the live one
    {
        await using _opened = await LocalBuildStore.open(directory, environment);
    }
    expect({
        isLive: await files.exists(created),
        isEnded: await files.exists(join(temporaries, "ended")),
        isEndedLock: await files.exists(join(temporaries, "ended.lock")),
    }).toEqual({ isLive: true, isEnded: false, isEndedLock: false });
});

test("delete imageless temp dirs", async () => {
    // leave a directory without an image behind
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    const opened = await LocalBuildStore.open(directory, environment);
    await opened[Symbol.asyncDispose]();
    const temporaries = join(opened.directory, "tmp");
    await files.mkdir(join(temporaries, "unlocked", "build-1"), { recursive: true });

    // open the store again, which deletes it
    await using _store = await LocalBuildStore.open(directory, environment);
    expect(await files.exists(join(temporaries, "unlocked"))).toBe(false);
});

test("remove temp dirs on close", async () => {
    // write in the temporary directory, then close the store
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    const store = await LocalBuildStore.open(directory, environment);
    const temporary = dirname(await store.makeTemporaryDirectory("build-"));
    await store[Symbol.asyncDispose]();

    // find neither the directory nor its image
    expect({
        isTemporary: await files.exists(temporary),
        isLock: await files.exists(`${temporary}.lock`),
    }).toEqual({ isTemporary: false, isLock: false });
});

test("finish placements before close", async () => {
    // stage a root in the temporary directory, then close the store while it places
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    const store = await LocalBuildStore.open(directory, environment);
    const staged = await store.makeTemporaryDirectory("tree-");
    const root = join(store.trees, "root");
    const placed = Promise.withResolvers<void>();
    const placing = store.placeRoot(root, async () => {
        await placed.promise;
        await files.writeTextFile(join(staged, "file"), "placed");
        await files.rename(staged, root);
    });
    const closing = store[Symbol.asyncDispose]();
    placed.resolve();
    await Promise.all([placing, closing]);

    // find the root whole
    expect(await files.readTextFile(join(root, "file"))).toBe("placed");
});

test("collect unrooted builds weekly", async () => {
    // store a rooted build and an unrooted one with its tree
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    const { clock } = simulation;
    let rooted: Digest;
    let dropped: Digest;
    {
        await using store = await LocalBuildStore.open(directory, environment);
        rooted = await store.put(await written("export const answer = 42;\n", environment.crypto));
        dropped = await store.put(await written("export const answer = 43;\n", environment.crypto));
        await store.retain("answer", new Set([rooted]));
        await files.mkdir(join(store.trees, dropped, "node_modules"), { recursive: true });
        await files.mkdir(join(store.trees, rooted, "node_modules"), { recursive: true });
    }

    // keep the unrooted build through two collections within the week
    const contents = async () => {
        await LocalBuildStore.collect(directory, environment);
        await using store = await LocalBuildStore.open(directory, environment);

        return {
            rooted: await store.contains(rooted),
            dropped: await store.contains(dropped),
            rootedTree: await files.exists(join(store.trees, rooted)),
            droppedTree: await files.exists(join(store.trees, dropped)),
        };
    };
    const kept = [await contents(), await contents()];

    // keep it on an open past the week, then collect it with its tree on the first collection
    await simulation.jump(clock.now() + WEEK_MILLISECONDS);
    let opened: boolean;
    {
        await using store = await LocalBuildStore.open(directory, environment);
        opened = await store.contains(dropped);
    }
    const collected = await contents();
    const all = { rooted: true, dropped: true, rootedTree: true, droppedTree: true };
    expect({ kept, opened, collected }).toEqual({
        kept: [all, all],
        opened: true,
        collected: { rooted: true, dropped: false, rootedTree: true, droppedTree: false },
    });
});

test("collect cached layers and their blobs", async () => {
    // store a rooted build and an unrooted one, each in a cached layer of its own
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    const { clock } = simulation;
    let rooted: { readonly build: Digest; readonly layer: string };
    let dropped: { readonly build: Digest; readonly layer: string };
    {
        await using store = await LocalBuildStore.open(directory, environment);
        const put = async (source: string) => {
            const build = await store.put(await written(source, environment.crypto));

            return {
                build,
                layer: await store.cacheLayer([await imageAlone(store, build)], []),
            };
        };
        rooted = await put("export const answer = 42;\n");
        dropped = await put("export const answer = 43;\n");
        await store.retain("answer", new Set([rooted.build]));
    }

    // read which builds and layers the store keeps after a collection
    const contents = async () => {
        await LocalBuildStore.collect(directory, environment);
        await using store = await LocalBuildStore.open(directory, environment);
        const layered = (build: Digest) =>
            files.exists(join(store.directory, "layer-blobs", build));

        return {
            rooted: [await layered(rooted.build), await files.exists(rooted.layer)],
            dropped: [await layered(dropped.build), await files.exists(dropped.layer)],
        };
    };
    const kept = await contents();

    // collect the unrooted build's layer and its manifest's shared blob on the first collection past the week
    await simulation.jump(clock.now() + WEEK_MILLISECONDS);
    expect({ kept, collected: await contents() }).toEqual({
        kept: { rooted: [true, true], dropped: [true, true] },
        collected: { rooted: [true, true], dropped: [false, false] },
    });
});

test("collect a linked layer unused for a week", async () => {
    // link a path to a build's cached layer
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const { clock } = simulation;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    const linked = join(await files.makeTemporaryDirectory("test-links-"), "releases");
    let image: Digest;
    let layer: string;
    {
        await using store = await LocalBuildStore.open(directory, environment);
        const build = await store.put(
            await written("export const answer = 45;\n", environment.crypto),
        );
        image = await imageAlone(store, build);
        layer = await store.linkLayer([image], [], linked);
    }

    // link it again six days on, then collect two days and a week after that
    await simulation.jump(clock.now() + DAY_MILLISECONDS * 6);
    {
        await using store = await LocalBuildStore.open(directory, environment);
        await store.linkLayer([image], [], linked);
    }
    const collected = async () => {
        await LocalBuildStore.collect(directory, environment);

        return await files.exists(layer);
    };
    await simulation.jump(clock.now() + DAY_MILLISECONDS * 2);
    const used = await collected();
    await simulation.jump(clock.now() + WEEK_MILLISECONDS);
    expect({ used, unused: await collected() }).toEqual({ used: true, unused: false });
});

test("keep a served layer without its builds", async () => {
    // cache a layer in this version's store and in another version's, and serve both
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.makeTemporaryDirectory("test-stores-");
    const other = join(root, "v1.1");
    const layers: string[] = [];
    for (const answer of [1, 2]) {
        await using store = await LocalBuildStore.open(root, environment);
        const text = `export const answer = ${answer};`;
        const build = await store.put(await written(text, environment.crypto));
        const layer = await store.cacheLayer([await imageAlone(store, build)], []);
        layers.push(answer === 1 ? join(other, "layers", basename(layer)) : layer);
        if (answer === 1) {
            await store[Symbol.asyncDispose]();
            await files.rename(store.directory, other);
        }
    }
    const locks = await Promise.all(layers.map((layer) => BuildLayer.lock(layer, files)));

    // collect two weeks later, then a day after neither is served
    const collected = async () => {
        await LocalBuildStore.collect(root, environment);

        return await Promise.all(
            layers.map(async (layer) => {
                const exists = await files.exists(layer);

                return exists && (await BuildLayer.open(layer, environment)).digest !== undefined;
            }),
        );
    };
    await simulation.jump(testHost().clock.now() + WEEK_MILLISECONDS * 2);
    const served = await collected();
    for (const lock of locks) {
        await present(lock, "the lock of a layer").close();
    }
    await simulation.jump(simulation.clock.now() + DAY_MILLISECONDS);
    const stopped = await collected();
    const again = await Promise.all(layers.map((layer) => BuildLayer.lock(layer, files)));
    expect({ served, stopped, again }).toEqual({
        served: [true, true],
        stopped: [false, false],
        again: [undefined, undefined],
    });
});

test("retain recently used builds", async () => {
    // store an unrooted build, and use it six days later
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    const { clock } = simulation;
    let used: Digest;
    {
        await using store = await LocalBuildStore.open(directory, environment);
        used = await store.put(await written("export const answer = 44;\n", environment.crypto));
    }
    await simulation.jump(clock.now() + DAY_MILLISECONDS * 6);
    {
        await using store = await LocalBuildStore.open(directory, environment);
        await store.contents(used);
    }

    // read whether two collections a day apart keep it
    const contains = async () => {
        await LocalBuildStore.collect(directory, environment);
        await using store = await LocalBuildStore.open(directory, environment);

        return await store.contains(used);
    };
    const opens = async () => {
        const first = await contains();
        await simulation.jump(clock.now() + DAY_MILLISECONDS);

        return [first, await contains()];
    };

    // retain it past the week after storing it, then collect it a week after its use
    await simulation.jump(clock.now() + DAY_MILLISECONDS * 2);
    const kept = await opens();
    await simulation.jump(clock.now() + WEEK_MILLISECONDS);
    const dropped = await opens();
    expect({ kept, dropped }).toEqual({ kept: [true, true], dropped: [false, false] });
});

test("renew builds after views", async () => {
    // store an unrooted build, and use it six days later through a view another node opens
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await environment.files.makeTemporaryDirectory("test-stores-");
    const { clock } = simulation;
    let used: Digest;
    {
        await using store = await LocalBuildStore.open(directory, environment);
        used = await store.put(await written("export const answer = 45;\n", environment.crypto));
    }
    await simulation.jump(clock.now() + DAY_MILLISECONDS * 6);
    {
        const host = await LocalBuildStore.open(directory, environment);
        await using view = await host.view(simulation.environment("world"));
        await view.contents(used);
    }

    // read whether a collection keeps it past the week after storing it, then a week after its use
    const contains = async () => {
        await LocalBuildStore.collect(directory, environment);
        await using store = await LocalBuildStore.open(directory, environment);

        return await store.contains(used);
    };
    await simulation.jump(clock.now() + DAY_MILLISECONDS * 2);
    const kept = await contains();
    await simulation.jump(clock.now() + WEEK_MILLISECONDS);
    const dropped = await contains();
    expect({ kept, dropped }).toEqual({ kept: true, dropped: false });
});

test("refuse empty cache directories", async () => {
    // run in a world whose cache directory variable is empty
    const host = testHost();
    const simulation = testSimulation({
        seed: 1,
        start: TEST_START,
        host: host.host,
        process: {
            arguments: [],
            variables: { DESTACK_CACHE_DIRECTORY: "" },
            workingDirectory: "/",
            id: 1,
            userId: host.process.userId,
            executable: host.process.executable,
            script: host.process.script,
            runtime: host.process.runtime,
        },
    });
    const environment = simulation.environment("test");

    // refuse to open the store
    expect(await refusal(LocalBuildStore.user(environment))).toEqual([
        "BAD_REQUEST",
        "CACHE_DIRECTORY_INVALID",
        "DESTACK_CACHE_DIRECTORY is invalid: empty",
    ]);
});

test("pool a moved build once", async () => {
    // move the same build from two written directories
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    await using store = await LocalBuildStore.temporary(environment);
    const reader = await written("export const answer = 7;", environment.crypto);
    const first = await writtenDirectory(store, reader);
    const second = await writtenDirectory(store, reader);
    const digest = await store.move(first);
    const again = await store.move(second);

    // pool the first tree, remove the second, and locate each file once in the pool
    const references = await reader.references();
    const rows = await store.database
        .select({ build: buildLocation.build, path: buildLocation.path })
        .from(buildLocation);
    const module = await (await store.contents(digest)).file("src/answer.ts");
    const destination = join(await store.makeTemporaryDirectory("placed-"), "answer.ts");
    await store.place([{ file: module, destination }]);
    expect({
        again,
        written: [await files.exists(first), await files.exists(second)],
        pooled: (await files.readDirectory(store.pooled)).map((entry) => entry.name),
        rows: rows.map((row) => `${row.build}/${row.path}`).toSorted(),
        placed: await files.readTextFile(destination),
    }).toEqual({
        again: digest,
        written: [false, false],
        pooled: [digest],
        rows: references.map((file) => `${digest}/${file.path}`).toSorted(),
        placed: "export const answer = 7;",
    });
});

test("drop a pooled build's files with its tree", async () => {
    // move a build into the pool
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    await using store = await LocalBuildStore.temporary(environment);
    const reader = await written("export const answer = 7;", environment.crypto);
    const digest = await store.move(await writtenDirectory(store, reader));
    const module = await (await store.contents(digest)).file("src/answer.ts");
    const before = await store.has([module.digest]);

    // evict everything, then refuse to place the dropped file
    await store.cache.evict(0);
    const destination = join(await store.makeTemporaryDirectory("placed-"), "answer.ts");
    const refused = await refusal(store.place([{ file: module, destination }]));
    expect({
        before,
        after: await store.has([module.digest]),
        isPooled: await files.exists(join(store.pooled, digest)),
        rows: await store.database.select().from(buildLocation),
        refused,
    }).toEqual({
        before: [true],
        after: [false],
        isPooled: false,
        rows: [],
        refused: [
            "NOT_FOUND",
            "BLOB_NOT_FOUND",
            `package file 'src/answer.ts' not found: blob '${module.digest}' is missing`,
        ],
    });
});

test("remove other versions' stores past the size and past a week", async () => {
    // write stores of two other versions, the second one later by the machine's clock
    const host = testHost();
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.makeTemporaryDirectory("test-stores-");
    for (const [version, size] of Object.entries({ "v1.1": 60, "v2.1": 30 })) {
        await files.mkdir(join(root, version), { recursive: true });
        await files.writeFile(join(root, version, "store.db"), MARKER);
        const collection = { collectedAt: 0, size };
        await files.writeTextFile(
            join(root, version, "collection.json"),
            JSON.stringify(collection),
        );
        await host.clock.sleep(MTIME_MILLISECONDS);
    }

    // collect within the day, after a day at a size for both and for one, and after a week
    const collect = async (now: number, maxBytes: number) => {
        await simulation.jump(now);
        await LocalBuildStore.collect(root, environment, { maxBytes });
        const names = (await files.readDirectory(root)).map((entry) => entry.name);

        return names.filter((name) => /^v[12]\.1$/u.test(name)).toSorted();
    };
    const start = host.clock.now();
    expect({
        today: await collect(start, 0),
        both: await collect(start + DAY_MILLISECONDS * 2, 90),
        one: await collect(start + DAY_MILLISECONDS * 2, 70),
        week: await collect(start + WEEK_MILLISECONDS * 2, 90),
    }).toEqual({
        today: ["v1.1", "v2.1"],
        both: ["v1.1", "v2.1"],
        one: ["v2.1"],
        week: [],
    });

    // remove an idle other version's store at once when forced past the size
    await files.mkdir(join(root, "v3.1"), { recursive: true });
    await files.writeFile(join(root, "v3.1", "store.db"), MARKER);
    await files.writeTextFile(
        join(root, "v3.1", "collection.json"),
        JSON.stringify({ collectedAt: 0, size: 60 }),
    );
    await LocalBuildStore.collect(root, environment, { maxBytes: 0, isForced: true });
    expect(await files.exists(join(root, "v3.1"))).toBe(false);
});

test("collect a store past its size within the day", async () => {
    // collect a new store, then write three builds an hour apart
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await environment.files.makeTemporaryDirectory("test-stores-");
    await LocalBuildStore.collect(directory, environment);
    const builds: Digest[] = [];
    let size = 0;
    for (const answer of [1, 2, 3]) {
        await using store = await LocalBuildStore.open(directory, environment);
        const build = await written(`export const answer = ${answer};`, environment.crypto);
        size = answer === 2 ? await store.size() : size;
        builds.push(await store.put(build));
        await simulation.jump(simulation.clock.now() + HOUR_MILLISECONDS);
    }

    // skip the store while a process has it open, then fit half of a limit of two builds
    const collect = () => LocalBuildStore.collect(directory, environment, { maxBytes: size * 2 });
    const contains = async () => {
        await using store = await LocalBuildStore.open(directory, environment);

        return await Promise.all(builds.map((build) => store.contains(build)));
    };
    {
        await using _open = await LocalBuildStore.open(directory, environment);
        await collect();
    }
    const open = await contains();
    await collect();
    const busy = simulation.telemetry.logs.filter(
        (record) => record.eventName === "destack.build.store.busy",
    );
    expect({ open, busy: busy.length, idle: await contains() }).toEqual({
        open: [true, true, true],
        busy: 1,
        idle: [false, false, true],
    });
});

test("log layer and blob deletions with path and reason", async () => {
    // write an unlisted blob into a standalone layer and prune it
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("test-stores-");
    const standalone = await files.makeTemporaryDirectory("test-layer-");
    const unlisted = join(standalone, LAYER_BLOBS, "stray");
    let cachedLayer: string;
    let buildDigest: Digest;
    {
        await using store = await LocalBuildStore.open(directory, environment);
        buildDigest = await store.put(
            await written("export const answer = 47;\n", environment.crypto),
        );
        const image = await imageAlone(store, buildDigest);
        await store.writeLayer([image], [], standalone, "computer");
        await files.writeFile(unlisted, MARKER);
        await store.pruneLayer(standalone);
        cachedLayer = await store.cacheLayer([image], []);
    }

    // collect past the week to drop the unrooted cached layer and its shared blobs
    await simulation.jump(simulation.clock.now() + WEEK_MILLISECONDS);
    await LocalBuildStore.collect(directory, environment);
    const sharedBlob = join(
        await files.realPath(join(directory, LocalBuildStore.version)),
        "layer-blobs",
        buildDigest,
    );
    const removed = simulation.telemetry.logs
        .filter((record) => record.eventName === "destack.build.store.removed")
        .map((record) => ({
            path: record.attributes["destack.build.path"],
            reason: record.attributes["destack.build.reason"],
        }));
    expect(removed).toContainEqual({ path: unlisted, reason: "unlisted_layer_blob" });
    expect(removed).toContainEqual({ path: cachedLayer, reason: "missing_layer_build" });
    expect(removed).toContainEqual({ path: sharedBlob, reason: "unlisted_shared_blob" });
});

test("open a new store concurrently without conflicting scopes", async () => {
    // open four handles on the same empty directory concurrently
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await environment.files.makeTemporaryDirectory("destack-store-race-");
    try {
        const opened = await Promise.all(
            Array.from({ length: 4 }, () => LocalBuildStore.open(directory, environment)),
        );
        try {
            const scopes = await Promise.all(opened.map((store) => store.database.log.scope()));
            expect(new Set(scopes).size).toBe(1);
        } finally {
            for (const store of opened) {
                await store[Symbol.asyncDispose]();
            }
        }
    } finally {
        await environment.files.remove(directory, { recursive: true, force: true });
    }
});

test("sync the database at checkpoints alone", async () => {
    // open a store, as its builds can be made again
    await using simulation = testSimulation();
    const environment = simulation.environment("host");
    const directory = await environment.files.makeTemporaryDirectory("synchronous-");
    await using store = await LocalBuildStore.open(directory, environment);

    // expect 1, SQLite's number for NORMAL
    expect(await store.blobs.database.all(sql`PRAGMA synchronous`)).toEqual([{ synchronous: 1 }]);
});

test("copy up builds referenced through a lower layer across three releases", async () => {
    // write three release layers: first with two builds, second and third without them
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-lower-layer-");
    const other = { id: "package-00000000-0000-7000-8000-00000000a003", name: "@example/other" };
    await using distributor = await LocalBuildStore.temporary(environment);
    const referenced = await distributor.put(
        await written("export const library = 1;", crypto, LIBRARY),
    );
    const unreferenced = await distributor.put(
        await written("export const other = 1;", crypto, other),
    );
    const secondBuild = await distributor.put(
        await written("export const library = 2;", crypto, LIBRARY),
    );
    const thirdBuild = await distributor.put(
        await written("export const library = 3;", crypto, LIBRARY),
    );
    const layers = {
        first: join(directory, "layer-1"),
        second: join(directory, "layer-2"),
        third: join(directory, "layer-3"),
    };
    await distributor.writeLayer(
        [await imageAlone(distributor, referenced), await imageAlone(distributor, unreferenced)],
        [],
        layers.first,
        "computer",
    );
    await distributor.writeLayer(
        [await imageAlone(distributor, secondBuild)],
        [],
        layers.second,
        "computer",
    );
    await distributor.writeLayer(
        [await imageAlone(distributor, thirdBuild)],
        [],
        layers.third,
        "computer",
    );
    const firstLayer = await BuildLayer.open(layers.first, environment);
    const secondLayer = await BuildLayer.open(layers.second, environment);
    const thirdLayer = await BuildLayer.open(layers.third, environment);

    // install an app image over the first layer, referencing the first layer's library build
    const storePath = join(directory, "store");
    const machinePath = join(directory, "machine");
    await using blobs = await LocalBuildStore.open(storePath, environment);
    const appBuild = await written("export const app = 1;", crypto, ANSWER, {
        [LIBRARY.name]: "2026.9.0",
    });
    let appImage: Digest;
    {
        await using first = await LocalBuildStore.of({
            blobs: blobs.blobs,
            directory: machinePath,
            trees: LocalBuildStore.ownedTrees(machinePath),
            environment,
            layer: firstLayer,
        });
        const built = await first.put(appBuild);
        appImage = await first.putImage(
            BuildImage.of(built, {
                [referenced]: {},
                [built]: { [LIBRARY.name]: referenced },
            }),
        );
        await first.retain("space:test", new Set([appImage]));
    }

    // open over the second layer composed over the first, verify loadable before copy-up, then copy up
    let isLoadableBeforeCopyUp: boolean;
    {
        await using second = await LocalBuildStore.of({
            blobs: blobs.blobs,
            directory: machinePath,
            trees: LocalBuildStore.ownedTrees(machinePath),
            environment,
            layer: secondLayer.over(firstLayer),
        });
        isLoadableBeforeCopyUp = await second.isLoadable({ kind: "image", digest: appImage }, [
            "bun",
        ]);
        await second.copyUpLower();
    }

    // open over the third layer alone: referenced survived, unreferenced was not copied
    await using third = await LocalBuildStore.of({
        blobs: blobs.blobs,
        directory: machinePath,
        trees: LocalBuildStore.ownedTrees(machinePath),
        environment,
        layer: thirdLayer,
    });
    const onThird = {
        isLoadable: await third.isLoadable({ kind: "image", digest: appImage }, ["bun"]),
        isImageComplete: await third.contains(appImage),
        isReferencedComplete: await third.contains(referenced),
        isUnreferencedComplete: await third.contains(unreferenced),
    };

    // survive lease expiry while retained by the space, then vanish after forget and prune
    await simulation.jump(simulation.clock.now() + WEEK_MILLISECONDS);
    await third.prune();
    const afterEvictWhileRetained = {
        isImageComplete: await third.contains(appImage),
        isReferencedComplete: await third.contains(referenced),
    };
    await third.forget("space:test");
    await third.prune();
    const afterForgetAndEvict = {
        isImageComplete: await third.contains(appImage),
        isReferencedComplete: await third.contains(referenced),
    };

    expect({
        isLoadableBeforeCopyUp,
        onThird,
        afterEvictWhileRetained,
        afterForgetAndEvict,
    }).toEqual({
        isLoadableBeforeCopyUp: true,
        onThird: {
            isLoadable: true,
            isImageComplete: true,
            isReferencedComplete: true,
            isUnreferencedComplete: false,
        },
        afterEvictWhileRetained: {
            isImageComplete: true,
            isReferencedComplete: true,
        },
        afterForgetAndEvict: {
            isImageComplete: false,
            isReferencedComplete: false,
        },
    });
});

test("copy up a lower layer's external toolchain file", async () => {
    // write an application layer whose build has an external file in its toolchain
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-lower-external-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const referenced = await distributor.put(
        await written("export const library = 1;", crypto, LIBRARY, {}, { "notes.md": "notes" }),
    );
    const secondBuild = await distributor.put(
        await written("export const library = 2;", crypto, LIBRARY),
    );
    const firstPath = join(directory, "layer-1");
    const secondPath = join(directory, "layer-2");
    await distributor.writeLayer(
        [await imageAlone(distributor, referenced)],
        [],
        firstPath,
        "application",
    );
    await distributor.writeLayer(
        [await imageAlone(distributor, secondBuild)],
        [],
        secondPath,
        "application",
    );

    // stage the lower layer's external files in its toolchain directory
    const rawFirst = await BuildLayer.open(firstPath, environment);
    const toolchain = join(directory, "toolchain");
    await files.mkdir(toolchain);
    for (const { digest } of rawFirst.external()) {
        await files.writeFile(join(toolchain, digest), await distributor.bytes(digest));
    }
    const firstLayer = await BuildLayer.open(firstPath, environment, async () => ({
        file: (digest) => join(toolchain, digest),
    }));
    const secondLayer = await BuildLayer.open(secondPath, environment);

    // retain an app image over the first layer, then copy up on the second layer
    const storePath = join(directory, "store");
    const machinePath = join(directory, "machine");
    await using blobs = await LocalBuildStore.open(storePath, environment);
    const appBuild = await written("export const app = 1;", crypto, ANSWER, {
        [LIBRARY.name]: "2026.9.0",
    });
    let appImage: Digest;
    {
        await using first = await LocalBuildStore.of({
            blobs: blobs.blobs,
            directory: machinePath,
            trees: LocalBuildStore.ownedTrees(machinePath),
            environment,
            layer: firstLayer,
        });
        const built = await first.put(appBuild);
        appImage = await first.putImage(
            BuildImage.of(built, {
                [referenced]: {},
                [built]: { [LIBRARY.name]: referenced },
            }),
        );
        await first.retain("space:test", new Set([appImage]));
    }
    {
        await using second = await LocalBuildStore.of({
            blobs: blobs.blobs,
            directory: machinePath,
            trees: LocalBuildStore.ownedTrees(machinePath),
            environment,
            layer: secondLayer.over(firstLayer),
        });
        await second.copyUpLower();
    }

    // read the external file with no layer mounted
    await using reopened = await LocalBuildStore.of({
        blobs: blobs.blobs,
        directory: machinePath,
        trees: LocalBuildStore.ownedTrees(machinePath),
        environment,
    });
    const reader = await reopened.contents(referenced);

    expect(new TextDecoder().decode(await reader.load("notes.md"))).toBe("notes");
});

test("copy up a lower layer with duplicates and large files", async () => {
    // write two builds in a lower layer sharing a duplicate file and exceeding PACK_BYTES in total
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-lower-copyup-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const sharedText = "shared-duplicate-content-".repeat(64);
    const alreadyStoredText = "already-stored-content-".repeat(64);
    const firstLarge = "a".repeat(1_200_000);
    const secondLarge = "b".repeat(1_200_000);
    const thirdLarge = "c".repeat(1_200_000);
    const libraryOne = await distributor.put(
        await written(
            "export const one = 1;",
            crypto,
            LIBRARY,
            {},
            {
                "shared.txt": sharedText,
                "stored.txt": alreadyStoredText,
                "first.txt": firstLarge,
                "second.txt": secondLarge,
            },
        ),
    );
    const libraryTwo = await distributor.put(
        await written(
            "export const two = 2;",
            crypto,
            { id: "package-00000000-0000-7000-8000-00000000a003", name: "@example/extra" },
            {},
            {
                "shared.txt": sharedText,
                "third.txt": thirdLarge,
            },
        ),
    );
    const secondBuild = await distributor.put(
        await written("export const library = 3;", crypto, LIBRARY),
    );
    const firstPath = join(directory, "layer-1");
    const secondPath = join(directory, "layer-2");
    await distributor.writeLayer(
        [await imageAlone(distributor, libraryOne), await imageAlone(distributor, libraryTwo)],
        [],
        firstPath,
        "computer",
    );
    await distributor.writeLayer(
        [await imageAlone(distributor, secondBuild)],
        [],
        secondPath,
        "computer",
    );
    const firstLayer = await BuildLayer.open(firstPath, environment);
    const secondLayer = await BuildLayer.open(secondPath, environment);

    // retain an app referencing both lower-layer builds and pre-store one file in the blob store
    const storePath = join(directory, "store");
    const machinePath = join(directory, "machine");
    await using blobs = await LocalBuildStore.open(storePath, environment);
    const appBuild = await written("export const app = 1;", crypto, ANSWER, {
        [LIBRARY.name]: "2026.9.0",
        "@example/extra": "2026.9.0",
    });
    let appImage: Digest;
    {
        await using first = await LocalBuildStore.of({
            blobs: blobs.blobs,
            directory: machinePath,
            trees: LocalBuildStore.ownedTrees(machinePath),
            environment,
            layer: firstLayer,
        });
        const built = await first.put(appBuild);
        appImage = await first.putImage(
            BuildImage.of(built, {
                [libraryOne]: {},
                [libraryTwo]: {},
                [built]: { [LIBRARY.name]: libraryOne, "@example/extra": libraryTwo },
            }),
        );
        await first.retain("space:test", new Set([appImage]));
    }
    const storedBytes = new TextEncoder().encode(alreadyStoredText);
    const storedDigest = await Digest.of(storedBytes, crypto);
    await blobs.blobs.put([
        {
            digest: storedDigest,
            size: storedBytes.byteLength,
            open: async () =>
                (async function* () {
                    yield storedBytes;
                })(),
        },
    ]);

    // copy up the lower layer over the second layer, then drop the lower layer
    {
        await using second = await LocalBuildStore.of({
            blobs: blobs.blobs,
            directory: machinePath,
            trees: LocalBuildStore.ownedTrees(machinePath),
            environment,
            layer: secondLayer.over(firstLayer),
        });
        await second.copyUpLower();
    }

    // read every copied file with no lower layer mounted
    await using reopened = await LocalBuildStore.of({
        blobs: blobs.blobs,
        directory: machinePath,
        trees: LocalBuildStore.ownedTrees(machinePath),
        environment,
        layer: secondLayer,
    });
    const oneReader = await reopened.contents(libraryOne);
    const twoReader = await reopened.contents(libraryTwo);
    const decoder = new TextDecoder();

    expect({
        sharedOne: decoder.decode(await oneReader.load("shared.txt")),
        sharedTwo: decoder.decode(await twoReader.load("shared.txt")),
        stored: decoder.decode(await oneReader.load("stored.txt")),
        firstLength: (await oneReader.load("first.txt")).byteLength,
        secondLength: (await oneReader.load("second.txt")).byteLength,
        thirdLength: (await twoReader.load("third.txt")).byteLength,
    }).toEqual({
        sharedOne: sharedText,
        sharedTwo: sharedText,
        stored: alreadyStoredText,
        firstLength: firstLarge.length,
        secondLength: secondLarge.length,
        thirdLength: thirdLarge.length,
    });
});

test("refuse to record an image with a missing build", async () => {
    // write an image blob referencing a build absent from both blobs and any layer
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await environment.files.makeTemporaryDirectory("test-record-missing-");
    await using store = await LocalBuildStore.open(directory, environment);
    const bytes = BuildImage.serialize(BuildImage.of(MISSING_BUILD));
    const image = await Digest.of(bytes, environment.crypto);
    await store.blobs.put(
        [{ digest: image, size: bytes.byteLength, open: async () => new Blob([bytes]).stream() }],
        { until: simulation.clock.now() + HOUR_MILLISECONDS, isLocked: false },
    );

    await expect(store.record(image)).rejects.toThrow(
        new TypeError(`'blob ${MISSING_BUILD}' is missing`),
    );
});
