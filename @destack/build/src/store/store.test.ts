import { Tarball, TarballEntry } from "@destack/package/archive";
import { testSimulation } from "../test/world.ts";
import type { Crypto, Environment, FileSystem } from "@destack/environment";
import { expect, refusal, test } from "@destack/test";
import { join } from "node:path";
import { LocalBlobStorage } from "@destack/bucket/file";
import { BlobStore } from "@destack/db/database";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { graph, PackageId } from "@destack/package";
import { PackageFile } from "@destack/package/file";
import {
    BuildReader,
    BuildWriter,
    type PackageOutput,
    BuildImage,
    BuildManifest,
    BuildFileCache,
    MANIFEST_FORMAT,
} from "@destack/package/manifest";
import { CallError } from "@destack/object";
import type { Runtime } from "@destack/package/runtime";
import { canonicalize, Digest, found, present, schema } from "@destack/schema";
import {
    BuildObject,
    type BuildPull,
    BuildStore,
    FileParts,
    BuildStoreServer,
    type PackageAccess,
    RemoteBuildStore,
    BuildOrigin,
} from "./index.ts";
import { buildManifest } from "./table.ts";

/** The mount the tests serve stores below. */
const MOUNT = new URL("https://packages.test/packages/");
/** The source files of the fixture build. */
const SOURCES = {
    "src/answer.ts": "export const answer = 42;\n",
    "src/index.ts": 'export * from "./answer.ts";\n',
};

/** How long a store leases what it stores for a root to retain: half an hour. */
const LEASE_MILLISECONDS = 30 * 60_000;

/** A week, as long as a use leases a build. */
const WEEK_MILLISECONDS = 7 * 24 * 60 * 60_000;

/** How long a cache entry retains what it references past its last use: a week. */
const CACHE_MILLISECONDS = 7 * 24 * 60 * 60_000;

/** A day, in milliseconds. */
const DAY_MILLISECONDS = 24 * 60 * 60_000;

/** A minute, in milliseconds. */
const MINUTE_MILLISECONDS = 60_000;

/** The builds the many-builds collection test stores, half of them retained. */
const STRESS_BUILDS = 20;

/** A host granting every pull and every push. */
const PUSHING: PackageAccess = {
    pull: async () => {},
    push: async () => BuildOrigin.account("example"),
};

/** A host granting every pull at a read-only endpoint. */
const PULLING: PackageAccess = { pull: async () => {} };

/** Create a temporary directory in a world. */
async function temporary(files: FileSystem): Promise<string> {
    return await files.makeTemporaryDirectory("store-");
}

/** The package the stored builds build, unless one names another. */
const ANSWER: BuildManifest["package"] = {
    id: PackageId.parse("package-00000000-0000-7000-8000-00000000a001"),
    name: "@example/answer",
    version: "2026.9.0",
};

/** The npm release the tiny package builds. */
const TINY: BuildManifest["package"] = {
    name: "tiny",
    version: "1.0.0",
    integrity: "sha512-tiny",
};

/** Write a build of some source files in memory, as a builder writes one. */
async function written(
    sources: Readonly<Record<string, string>>,
    crypto: Crypto,
    outputs: Readonly<Record<string, PackageOutput>> = {},
    built: BuildManifest["package"] = ANSWER,
): Promise<BuildReader> {
    // write each source file, then the lists and the manifest
    const bytes = new Map<string, Uint8Array<ArrayBuffer>>();
    const writer = new BuildWriter(
        { write: async (path, contents) => void bytes.set(path, contents) },
        crypto,
    );
    for (const [path, text] of Object.entries(sources)) {
        await writer.write(path, new TextEncoder().encode(text));
    }
    const manifestBytes = await writer.finish({
        destack: "2026.11.0",
        role: "app",
        sideEffects: true,
        singletons: [],
        package: built,
        outputs,
    });

    return new BuildReader(
        manifestBytes,
        async (path) => new Blob([found(bytes, path)]).stream(),
        crypto,
        new BuildFileCache(),
    );
}

/** Describe a build's Bun output: its exports' imports and its workloads. */
function bunOutputs(
    imports: Readonly<Record<string, readonly string[]>>,
    entries: readonly string[] = [],
): Readonly<Record<string, PackageOutput>> {
    // export each subpath at a file of its own, and run each entry as a workload
    const exports = Object.fromEntries(
        Object.entries(imports).map(([subpath, specifiers]) => [
            subpath,
            {
                path: `bun/${subpath.slice(2) || "index"}.js`,
                imports: [...specifiers],
                stylesheets: [],
                assets: [],
            },
        ]),
    );
    const workloads = Object.fromEntries(
        entries.map((entrypoint) => [
            entrypoint.slice(2),
            {
                kind: "call" as const,
                entrypoint,
                packages: [],
                resources: [],
                secrets: [],
                compute: {},
                sandbox: {},
            },
        ]),
    );

    return {
        bun: {
            runtime: "bun",
            emit: true,
            workloads,
            views: {},
            directory: "bun",
            exports,
            peers: {},
        },
    };
}

/** Make an image of a root build linking each package's build it runs with, which link none. */
function imageOf(root: Digest, builds: Readonly<Record<string, Digest>>): BuildImage {
    const leaves = Object.values(builds).map((build) => [build, {}] as const);

    return BuildImage.of(root, { ...Object.fromEntries(leaves), [root]: builds });
}

/** Read a stream's bytes. */
async function read(stream: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A store over blobs and a database in a directory, closing its database on disposal. */
interface OpenedStore extends AsyncDisposable {
    /** The store. */
    readonly store: BuildStore;
}

/** Open a store over the blobs and the database in a directory, created once. */
async function openStore(
    directory: string,
    environment: Environment<"files" | "process">,
): Promise<OpenedStore> {
    const storage = await LocalBlobStorage.open(join(directory, "files"), environment, {
        synchronous: "off",
    });
    const database = await connectBunSqlite(join(directory, "store.db"), BuildStore.database, {
        environment,
    });
    await database.migrate(BuildStore.database.tables, { scope: "test" });

    return {
        store: new BuildStore({
            blobs: new BlobStore({ storage, database, environment }),
            environment,
        }),
        [Symbol.asyncDispose]: () => database.close(),
    };
}

/** List which of some blobs the store has, in order. */
async function listing(store: BuildStore, digests: readonly Digest[]): Promise<Digest[]> {
    const stored = await store.has(digests);

    return digests.filter((_digest, index) => stored[index] === true).toSorted();
}

/** Count the bytes of some stored builds' blobs, each blob once. */
async function blobsSize(
    store: BuildStore,
    manifests: readonly (Digest | undefined)[],
): Promise<number> {
    const digests = await blobsOf(
        store,
        manifests.map((digest) => present(digest, "a build")),
    );
    const sizes = await Promise.all(
        digests.map(async (digest) => (await store.blobs.bytes(Digest.parse(digest))).byteLength),
    );

    return sizes.reduce((total, size) => total + size, 0);
}

/** List the blobs of some stored builds: their manifests and every file they list. */
async function blobsOf(store: BuildStore, manifests: readonly Digest[]): Promise<Digest[]> {
    const files = await Promise.all(
        manifests.map(async (digest) => (await store.contents(digest)).references()),
    );

    return [...new Set([...manifests, ...files.flat().map((file) => file.digest)])].toSorted();
}

test("store and verify builds", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await temporary(files);
    const build = await written(SOURCES, environment.crypto);
    const list = await build.references();
    const answer = present(
        list.find((file) => file.path === "src/answer.ts"),
        "the answer module",
    );

    // store the build twice, which writes every file once under its digest beside its manifest
    let digest: Digest;
    {
        await using opened = await openStore(directory, environment);
        const { store } = opened;
        digest = await store.put(build);
        const blobs = [...new Set([...list.map((file) => file.digest), digest])].toSorted();
        expect([await store.put(build), await listing(store, blobs)]).toEqual([digest, blobs]);
    }

    // read the same build after reopening the store
    await using opened = await openStore(directory, environment);
    const { store } = opened;
    expect([await store.get(digest), await store.file(answer)]).toEqual([
        build.manifest,
        new TextEncoder().encode(SOURCES["src/answer.ts"]),
    ]);

    // fail reads of stored corruption, and take the stored build by its manifest without rewriting it
    const packs = await files.readDirectory(join(directory, "files"));
    for (const pack of packs.filter((entry) => entry.kind === "file")) {
        await files.writeFile(
            join(directory, "files", pack.name),
            new TextEncoder().encode("broken"),
        );
    }
    const corrupt = [
        "BAD_REQUEST",
        "FILE_INVALID",
        "file 'src/answer.ts' is invalid: its size does not match",
    ];
    expect([
        await refusal(store.file(answer)),
        await store.put(build),
        await refusal(store.file(answer)),
    ]).toEqual([corrupt, digest, corrupt]);
});

test("collect unretained builds", async () => {
    // store a rooted build and a dropped one sharing the index module, each cached by a key
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const live = await store.put(await written(SOURCES, environment.crypto));
    const dropped = await store.put(
        await written(
            { ...SOURCES, "src/answer.ts": "export const answer = 43;\n" },
            environment.crypto,
        ),
    );
    const keys = { live: Digest.parse("a".repeat(64)), dropped: Digest.parse("b".repeat(64)) };
    await store.cache.set(keys.live, { kind: "build", manifest: live });
    await store.cache.set(keys.dropped, { kind: "build", manifest: dropped });
    await store.retain("space-a", new Set([live]));
    const both = await blobsOf(store, [live, dropped]);

    // collect while the stores' leases and the cache entries retain everything
    const leased = await collect(store);
    const before = await listing(store, both);

    // collect once the leases end, then use the live entry a day on, and collect once the other went unused for a week
    const start = simulation.clock.now();
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    const cached = await collect(store);
    await simulation.jump(simulation.clock.now() + DAY_MILLISECONDS - LEASE_MILLISECONDS);
    await store.cache.get(keys.live);
    await simulation.jump(simulation.clock.now() + CACHE_MILLISECONDS - MINUTE_MILLISECONDS);
    const unused = await collect(store);

    // keep exactly the live build's blobs, answering when each collection could delete more
    expect({
        leased,
        before,
        cached,
        unused,
        after: await listing(store, both),
        entries: [await store.cache.get(keys.live), await store.cache.get(keys.dropped)],
    }).toEqual({
        leased: { manifests: [], next: start + LEASE_MILLISECONDS },
        before: both,
        cached: { manifests: [], next: start + CACHE_MILLISECONDS },
        unused: { manifests: [dropped], next: start + DAY_MILLISECONDS + CACHE_MILLISECONDS },
        after: await blobsOf(store, [live]),
        entries: [{ kind: "build", manifest: live }, undefined],
    });
});

test("split pushes by write limit", () => {
    // describe 70 files of 1 MiB each and a manifest with one attachment, past the 64 MiB an upload holds
    const files = Array.from({ length: 70 }, (_, index) => ({
        kind: "file" as const,
        digest: numberedDigest(index),
        size: 1024 * 1024,
    }));
    const manifest = { kind: "manifest" as const, digest: numberedDigest(70), size: 100 };
    const attached = PackageFile.parse({
        path: "attachment.txt",
        digest: numberedDigest(71),
        size: 5,
        mediaType: "text/plain",
    });
    const uploads = RemoteBuildStore.uploads(
        [...files, manifest],
        new Map([[manifest.digest, [attached]]]),
    );

    // keep the order, and fill the first upload with the 63 files whose archived bytes fit 64 MiB
    expect(uploads).toEqual([
        { objects: files.slice(0, 63), attachments: [] },
        {
            objects: [...files.slice(63), manifest],
            attachments: [{ subject: manifest.digest, file: attached }],
        },
    ]);
});

test("split a build's attachments by write limit", () => {
    // attach 100,000 files to one manifest, whose records pass the 64 MiB an upload holds
    const manifest = { kind: "manifest" as const, digest: numberedDigest(0), size: 100 };
    const attached = Array.from({ length: 100_000 }, (_, index) =>
        PackageFile.parse({
            path: `bundle/${String(index)}.js`,
            digest: numberedDigest(index + 1),
            size: 5,
            mediaType: "text/javascript",
        }),
    );
    const uploads = RemoteBuildStore.uploads([manifest], new Map([[manifest.digest, attached]]));

    // send the manifest again with each upload of its attachments, every attachment once in order
    const lengths = uploads.map((each) => each.attachments.length);
    expect({
        objects: uploads.map((each) => each.objects),
        attachments: uploads.flatMap((each) => each.attachments.map(({ file }) => file)),
        isSplit: uploads.length > 1 && lengths.every((length) => length > 0),
    }).toEqual({
        objects: uploads.map(() => [manifest]),
        attachments: attached,
        isSplit: true,
    });
});

test("attach and collect files", async () => {
    // store two builds, each with a separate file attached, rooting the first
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const attached = async (sources: Readonly<Record<string, string>>, index: string) => {
        const manifest = await store.put(await written(sources, environment.crypto));
        const bytes = new TextEncoder().encode(index);
        const file = await PackageFile.describe(
            "code.json",
            "application/json",
            bytes,
            environment.crypto,
        );
        await store.write(BuildObject.files([{ digest: file.digest, bytes }]), BuildOrigin.machine);
        await store.attach(manifest, [file]);

        return { manifest, file };
    };
    const live = await attached(SOURCES, "[]");
    const dropped = await attached(
        { ...SOURCES, "src/answer.ts": "export const answer = 43;\n" },
        "[ ]",
    );
    await store.retain("space-a", new Set([live.manifest]));
    const builds = await blobsOf(store, [live.manifest, dropped.manifest]);
    const all = [...new Set([...builds, live.file.digest, dropped.file.digest])];

    // refuse a file the store lacks, and read each attached index back
    const missing = { ...live.file, digest: Digest.parse("c".repeat(64)) };
    await expect(store.attach(live.manifest, [missing])).rejects.toThrow(
        `build '${live.manifest}' is invalid: lists 'code.json', which was not uploaded`,
    );
    expect([
        await store.attachment(live.manifest, "code.json"),
        await store.attachment(dropped.manifest, "code.json"),
        await store.attachment(live.manifest, "other.json"),
    ]).toEqual([live.file, dropped.file, undefined]);

    // collect the dropped build once the leases end, its index and its attachment with it
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await collect(store);
    expect({
        blobs: await listing(store, all),
        attachments: [
            await store.attachment(live.manifest, "code.json"),
            await store.attachment(dropped.manifest, "code.json"),
        ],
    }).toEqual({
        blobs: [
            ...new Set([...(await blobsOf(store, [live.manifest])), live.file.digest]),
        ].toSorted(),
        attachments: [live.file, undefined],
    });
});

test("read builds through a source", async () => {
    // store a build with an image and an attached index in a source, and open an empty store over it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using kept = await openStore(await temporary(environment.files), environment);
    await using empty = await openStore(await temporary(environment.files), environment);
    const source = kept.store;
    const manifest = await source.put(await written(SOURCES, environment.crypto));
    const image = await source.putImage(BuildImage.of(manifest));
    const bytes = new TextEncoder().encode("[]");
    const index = await PackageFile.describe(
        "code.json",
        "application/json",
        bytes,
        environment.crypto,
    );
    await source.write(BuildObject.files([{ digest: index.digest, bytes }]), BuildOrigin.machine);
    await source.attach(manifest, [index]);
    const store = new BuildStore({ blobs: empty.store.blobs, environment, sources: [source] });

    // read the build, its root through the image, a file, the index and which store keeps it
    const reader = await store.contents(manifest);
    const root = await store.root(image);
    const file = await reader.file("src/answer.ts");
    expect({
        manifest: reader.manifest,
        root: root.manifest,
        file: new TextDecoder().decode(await store.file(file)),
        attachment: await store.attachment(manifest, "code.json"),
        isKeeper: (await store.storeOf({ kind: "manifest", digest: manifest })) === source,
        contains: [await store.contains(manifest), await source.contains(manifest)],
    }).toEqual({
        manifest: (await source.contents(manifest)).manifest,
        root: (await source.contents(manifest)).manifest,
        file: SOURCES["src/answer.ts"],
        attachment: index,
        isKeeper: true,
        contains: [false, true],
    });
});

test("pull graphs once", async () => {
    // store a build with its graph at a forge, and the build alone here, pulling attachments from the forge
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using forge = await openStore(await temporary(environment.files), environment);
    await using local = await openStore(await temporary(environment.files), environment);
    const build = await written(SOURCES, environment.crypto);
    const manifest = await forge.store.put(build);
    await local.store.put(build);
    const module = answerModule("a");
    await forge.store.attachGraph(manifest, [module]);
    const pulls: Digest[] = [];
    const store = new BuildStore({
        blobs: local.store.blobs,
        environment,
        pull: async (_packageId, digest) => {
            pulls.push(digest);
            const files = await forge.store.attachments(digest);
            if (files.length === 0) {
                return;
            }
            const objects = files.map((file) => ({ kind: "file", digest: file.digest }) as const);
            await local.store.write(forge.store.read(objects), BuildOrigin.machine);
            await local.store.attach(digest, files);
        },
    });

    // read the graph twice, pulling it once, and refuse a build its forge attached none to
    const other = await store.put(
        await written(
            { ...SOURCES, "src/answer.ts": "export const answer = 43;\n" },
            environment.crypto,
        ),
    );
    expect({
        isIndexed: await store.isIndexed(manifest),
        first: await store.graph(manifest),
        second: await store.graph(manifest),
        pulls,
        refused: await refusal(store.graph(other)),
    }).toEqual({
        isIndexed: false,
        first: [module],
        second: [module],
        pulls: [manifest, other],
        refused: ["NOT_FOUND", "GRAPH_NOT_FOUND", `graph of build '${other}' not found`],
    });
});

/** Describe the module `src/answer.ts` with a digest of one repeated character. */
function answerModule(character: string): graph.Module {
    return graph.Module.of({
        path: "src/answer.ts",
        digest: Digest.parse(character.repeat(64)),
        imports: [],
        exports: [],
        declarations: [],
        symbols: [],
        edges: [],
    });
}

test("attach the first graph and maps of a build", async () => {
    // store a build, and describe its module from two sources that make it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const manifest = await store.put(await written(SOURCES, environment.crypto));
    const first = answerModule("a");

    // attach both graphs and both source maps, then two files at one other path
    await store.attachGraph(manifest, [first]);
    await store.attachGraph(manifest, [answerModule("b")]);
    const attachMap = (text: string) =>
        store.attachMaps(manifest, new Map([["answer.js", new TextEncoder().encode(text)]]));
    await attachMap("first map");
    await attachMap("second map");
    const attach = (text: string) =>
        store.attachBytes(manifest, [
            { path: "note.txt", bytes: new TextEncoder().encode(text), mediaType: "text/plain" },
        ]);
    await attach("first");
    const refused = await refusal(attach("second"));

    // expect the first graph and map, and the second file refused
    const maps = await store.maps(manifest);
    const map = new TextDecoder().decode(await maps.get("answer.js")?.());
    expect({ graph: await store.graph(manifest), map, refused }).toEqual({
        graph: [first],
        map: "first map",
        refused: [
            "CONFLICT",
            "ATTACHMENT_CONFLICT",
            `cannot attach attachment 'note.txt' to build '${manifest}': another file is attached there`,
        ],
    });
});

test("open builds at once, here and through a source", async () => {
    // store one build in a source and another in a store over it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using kept = await openStore(await temporary(environment.files), environment);
    await using empty = await openStore(await temporary(environment.files), environment);
    const source = kept.store;
    const sourced = await source.put(await written(SOURCES, environment.crypto));
    const store = new BuildStore({ blobs: empty.store.blobs, environment, sources: [source] });
    const changed = { ...SOURCES, "src/answer.ts": "export const answer = 43;\n" };
    const local = await store.put(await written(changed, environment.crypto));

    // open both at once, the local one twice, then read a file of each
    const readers = await store.readers([local, sourced, local]);
    const answer = async (digest: Digest) => {
        const reader = found(readers, digest);
        const file = await reader.file("src/answer.ts");

        return {
            manifest: reader.manifest,
            answer: new TextDecoder().decode(await store.file(file)),
        };
    };
    const missing = await refusal(store.readers([await Digest.of("missing", environment.crypto)]));

    // expect each opened as alone, and a missing build refused
    expect({
        keys: [...readers.keys()],
        local: await answer(local),
        sourced: await answer(sourced),
        missing: missing === "done" ? missing : missing.slice(1),
    }).toEqual({
        keys: [local, sourced],
        local: {
            manifest: (await store.contents(local)).manifest,
            answer: changed["src/answer.ts"],
        },
        sourced: {
            manifest: (await source.contents(sourced)).manifest,
            answer: SOURCES["src/answer.ts"],
        },
        missing: [
            "MANIFEST_NOT_FOUND",
            `package manifest '${await Digest.of("missing", environment.crypto)}' not found`,
        ],
    });
});

test("open and refuse collected builds", async () => {
    // store a build and open it twice, each time with a reader of its own
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const digest = await store.put(await written(SOURCES, environment.crypto));
    const [first, second] = [await store.contents(digest), await store.contents(digest)];
    const manifest = (await store.find(digest))?.manifest;

    // collect it once its lease ends, then open it again
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await collect(store);
    const reopened = await store.contents(digest).then(
        () => "opened",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    const collected = await store.find(digest);

    // read the same manifest through each reader while the build is stored, and none once collected
    expect({
        isShared: first === second,
        manifests: [first.manifest, second.manifest],
        reopened,
        collected,
    }).toEqual({
        isShared: false,
        manifests: [manifest, manifest],
        reopened: `package manifest '${digest}' not found`,
        collected: undefined,
    });
});

test("retain leased builds", async () => {
    // store a build and lease it for a day
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const stored = simulation.clock.now();
    const digest = await store.put(await written(SOURCES, environment.crypto));
    const build = await blobsOf(store, [digest]);
    const until = stored + DAY_MILLISECONDS;
    await store.lease(digest, new Date(until));

    // collect within the lease, and once it ends
    const within = await collect(store);
    const kept = await listing(store, build);
    await simulation.jump(simulation.clock.now() + until - simulation.clock.now());
    const ended = await collect(store);
    expect({ within, kept, ended, after: await listing(store, build) }).toEqual({
        within: { manifests: [], next: stored + LEASE_MILLISECONDS },
        kept: build,
        ended: { manifests: [digest], next: undefined },
        after: [],
    });
});

test("store concurrent puts once", async () => {
    // put one build three times at once, one caller aborting while the storing goes on
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const build = await written(SOURCES, environment.crypto);
    const aborting = new AbortController();
    const first = store.put(build);
    const left = store.put(build, aborting.signal).then(
        () => "stored",
        (error: unknown) => (error instanceof Error ? error.message : error),
    );
    const last = store.put(build);
    aborting.abort(new Error("caller left"));

    // answer the others with the one digest and its stored files, the aborted caller with its reason
    const digest = await first;
    const blobs = await blobsOf(store, [digest]);
    expect({ last: await last, left: await left, stored: await listing(store, blobs) }).toEqual({
        last: digest,
        left: "caller left",
        stored: blobs,
    });
});

test("rescue leased garbage", async () => {
    // collect an unrooted build down to garbage rows, its blobs not deleted yet
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const build = await written(SOURCES, environment.crypto);
    const digest = await store.put(build);
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await collect(store);

    // store the same build again after the collection, which writes every blob back
    const again = await store.put(build);
    const blobs = await blobsOf(store, [again]);
    await store.retain("space-a", new Set([again]));
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await collect(store);
    expect({
        again,
        isStored: await store.contains(digest),
        blobs: await listing(store, blobs),
        manifest: await store.get(digest),
    }).toEqual({
        again: digest,
        isStored: true,
        blobs,
        manifest: build.manifest,
    });
});

test("collect shared modules exactly", async () => {
    // store builds sharing the index module, each with a separate answer, rooting the first half
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const digests = [];
    for (let index = 0; index < STRESS_BUILDS; index++) {
        const answer = `export const answer = ${String(index)};\n`;
        digests.push(
            await store.put(
                await written({ ...SOURCES, "src/answer.ts": answer }, environment.crypto),
            ),
        );
    }
    const live = digests.slice(0, STRESS_BUILDS / 2);
    const all = await blobsOf(store, digests);
    await store.retain("space-a", new Set(live));

    // collect once the leases end, keeping exactly the live manifests and the files they list
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    const collected = await collect(store);
    expect({
        manifests: [...collected.manifests].toSorted(),
        blobs: await listing(store, all),
    }).toEqual({
        manifests: digests.slice(STRESS_BUILDS / 2).toSorted(),
        blobs: await blobsOf(store, live),
    });
});

test("serve builds over HTTP", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await temporary(files);
    await using opened = await openStore(join(directory, "store"), environment);
    const { store } = opened;
    const build = await written(SOURCES, environment.crypto);
    const digest = await store.put(build);
    const answer = present(
        (await build.references()).find((file) => file.path === "src/answer.ts"),
        "the answer module",
    );
    const bytes = new TextEncoder().encode(SOURCES["src/answer.ts"]);

    // grant bearers of the allowed token reads of the stored build
    const access = {
        async pull(request: Request, selected: string) {
            if (request.headers.get("authorization") !== "Bearer allowed" || selected !== digest) {
                throw CallError.http("UNAUTHORIZED", { message: "package access denied" });
            }
        },
    };
    const url = `https://packages.test/packages/${digest}/`;
    const fetchPackage = async (input: string | URL, options?: RequestInit) => {
        const request = new Request(String(input), options);
        request.headers.set("authorization", "Bearer allowed");

        return new BuildStoreServer(store, MOUNT, access).fetch(request);
    };

    // open the build as a remote package, refusing another manifest digest
    const reader = await BuildReader.open(
        { manifest: digest, url },
        fetchPackage,
        environment.crypto,
        new BuildFileCache(),
    );
    expect([reader.manifest, await reader.files()]).toEqual([build.manifest, await build.files()]);
    expect(
        await refusal(
            BuildReader.open(
                { manifest: Digest.parse("0".repeat(64)), url },
                fetchPackage,
                environment.crypto,
                new BuildFileCache(),
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "FILE_INVALID",
        "file 'manifest.json' is invalid: its digest does not match",
    ]);

    // authorize before serving partial bodies or answering cache conditions
    const path = `${url}files/src/answer.ts`;
    const full = await fetchPackage(path);
    const partial = await fetchPackage(path, { headers: { range: "bytes=7-11" } });
    const cached = await fetchPackage(path, { headers: { "if-none-match": `"${answer.digest}"` } });
    const denied = await new BuildStoreServer(store, MOUNT, access).fetch(
        new Request(path, { headers: { "if-none-match": `"${answer.digest}"` } }),
    );
    const head = await fetchPackage(path, { method: "HEAD" });
    const missing = await fetchPackage(`${url}files/missing.ts`);
    expect({
        full: await read(present(full.body, "the full body")),
        partial: [partial.status, partial.headers.get("content-range"), await partial.text()],
        cached: cached.status,
        denied: [denied.status, await denied.json()],
        missing: missing.status,
        head: [head.status, head.headers.get("content-length"), await head.text()],
    }).toEqual({
        full: bytes,
        partial: [206, `bytes 7-11/${bytes.length}`, SOURCES["src/answer.ts"].slice(7, 12)],
        cached: 304,
        denied: [
            401,
            {
                defined: true,
                code: "UNAUTHORIZED",
                status: 401,
                message: "package access denied",
                reason: "UNAUTHORIZED",
                domain: "http",
            },
        ],
        missing: 404,
        head: [200, String(bytes.length), ""],
    });

    // release streamed reads when clients disconnect
    await present((await fetchPackage(path)).body, "the file body").cancel();
});

test("identify images by content, not by release version", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;

    // store one npm unit and the same package at two versions, then a changed source at the first
    const tiny = await store.put(await written({ "index.js": "1" }, environment.crypto, {}, TINY));
    const imageAt = async (sources: Readonly<Record<string, string>>, version: string) => {
        const built = await written(sources, environment.crypto, {}, { ...ANSWER, version });

        return await store.putImage(imageOf(await store.put(built), { tiny }));
    };
    const images = [
        await imageAt(SOURCES, "2026.9.0"),
        await imageAt(SOURCES, "2026.9.1"),
        await imageAt({ ...SOURCES, "src/answer.ts": "export const answer = 43;" }, "2026.9.0"),
    ];

    // identify the versions alike and the changed source apart, the same in every order
    const [first, second, changed] = await Promise.all(images.map((each) => store.identify(each)));
    expect([first === second, first === changed]).toEqual([true, false]);
});

test("open a served image's root build", async () => {
    // serve a stored image of the fixture build to every reader
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const build = await written(SOURCES, environment.crypto);
    const image = await store.putImage(imageOf(await store.put(build), {}));
    const serving = (request: Request) =>
        new BuildStoreServer(store, MOUNT, PUSHING).fetch(request);

    // open the image's root build below the mount
    const reader = await RemoteBuildStore.open(MOUNT.href, serving, image, environment.crypto);
    expect([reader.manifest, await reader.files()]).toEqual([build.manifest, await build.files()]);
});

test("serve attachments", async () => {
    // serve a stored build with a file attached to it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const manifest = await store.put(await written(SOURCES, environment.crypto));
    const bytes = new TextEncoder().encode("[]");
    const file = await PackageFile.describe(
        "code.json",
        "application/json",
        bytes,
        environment.crypto,
    );
    await store.write(BuildObject.files([{ digest: file.digest, bytes }]), BuildOrigin.machine);
    await store.attach(manifest, [file]);

    // list and read them through a remote store rooted at the build, as a pull of the build does
    const serving = (request: Request) =>
        new BuildStoreServer(store, MOUNT, PUSHING).fetch(request);
    const root = BuildObject.path({ kind: "manifest", digest: manifest });
    const remote = new RemoteBuildStore(`${MOUNT.href}${root}/`, serving);
    const entries = await Array.fromAsync(remote.read([{ kind: "file", digest: file.digest }]));
    expect([await remote.attachments(), entries.map((entry) => entry.path)]).toEqual([
        [file],
        [BuildObject.path({ kind: "file", digest: file.digest })],
    ]);
});

test("push and serve an image's attachments", async () => {
    // store an image with an attachment
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await temporary(environment.files);
    await using live = await openStore(join(directory, "live"), environment);
    await using received = await openStore(join(directory, "received"), environment);
    const source = live.store;
    const target = received.store;
    const image = await source.putImage(
        BuildImage.of(await source.put(await written(SOURCES, environment.crypto))),
    );
    const bytes = new TextEncoder().encode("{}");
    const file = await PackageFile.describe(
        "bundle/manifest.json",
        "application/json",
        bytes,
        environment.crypto,
    );
    await source.write(BuildObject.files([{ digest: file.digest, bytes }]), BuildOrigin.machine);
    await source.attach(image, [file]);

    // push it, then read the attachment back
    const accepting = (request: Request) =>
        new BuildStoreServer(target, MOUNT, PUSHING).fetch(request);
    await new RemoteBuildStore(MOUNT.href, accepting).push(source, [image]);
    const root = BuildObject.path({ kind: "image", digest: image });
    const remote = new RemoteBuildStore(`${MOUNT.href}${root}/`, accepting);
    const entries = await Array.fromAsync(remote.read([{ kind: "file", digest: file.digest }]));
    expect([await remote.attachments(), entries.map((entry) => entry.path)]).toEqual([
        [file],
        [BuildObject.path({ kind: "file", digest: file.digest })],
    ]);
});

test("refuse to read a file outside an image by name", async () => {
    // store an image without attachments
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const image = await store.putImage(
        BuildImage.of(await store.put(await written(SOURCES, environment.crypto))),
    );
    const bytes = new TextEncoder().encode("{}");
    const file = await PackageFile.describe(
        "other.json",
        "application/json",
        bytes,
        environment.crypto,
    );
    await store.write(BuildObject.files([{ digest: file.digest, bytes }]), BuildOrigin.machine);

    // read a stored file the image does not list through the image's remote store
    const serving = (request: Request) =>
        new BuildStoreServer(store, MOUNT, PUSHING).fetch(request);
    const root = BuildObject.path({ kind: "image", digest: image });
    const remote = new RemoteBuildStore(`${MOUNT.href}${root}/`, serving);
    const refused = await refusal(
        Array.fromAsync(remote.read([{ kind: "file", digest: file.digest }])),
    );

    // expect the file and its image named
    expect(refused).toEqual([
        "NOT_FOUND",
        "BLOB_NOT_FOUND",
        `file '${file.digest}' of image '${image}' not found`,
    ]);
});

test("push the attachments of an image the server has", async () => {
    // push an image, then attach a file to it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await temporary(environment.files);
    await using live = await openStore(join(directory, "live"), environment);
    await using received = await openStore(join(directory, "received"), environment);
    const source = live.store;
    const image = await source.putImage(
        BuildImage.of(await source.put(await written(SOURCES, environment.crypto))),
    );
    const accepting = (request: Request) =>
        new BuildStoreServer(received.store, MOUNT, PUSHING).fetch(request);
    await new RemoteBuildStore(MOUNT.href, accepting).push(source, [image]);
    const bytes = new TextEncoder().encode("{}");
    const file = await PackageFile.describe(
        "bundle/manifest.json",
        "application/json",
        bytes,
        environment.crypto,
    );
    await source.write(BuildObject.files([{ digest: file.digest, bytes }]), BuildOrigin.machine);
    await source.attach(image, [file]);

    // push the image again, then read the file back
    await new RemoteBuildStore(MOUNT.href, accepting).push(source, [image]);
    const root = BuildObject.path({ kind: "image", digest: image });
    const remote = new RemoteBuildStore(`${MOUNT.href}${root}/`, accepting);
    const entries = await Array.fromAsync(remote.read([{ kind: "file", digest: file.digest }]));
    expect([await remote.attachments(), entries.map((entry) => entry.path)]).toEqual([
        [file],
        [BuildObject.path({ kind: "file", digest: file.digest })],
    ]);
});

test("refuse mismatched images", async () => {
    // serve a stored image, answering a read of another image with its bytes, as a mixed up server does
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const image = await store.putImage(
        imageOf(await store.put(await written(SOURCES, environment.crypto)), {}),
    );
    const other = Digest.parse("0".repeat(64));
    const mixing = async (request: Request) => {
        const body = (await request.text()).replaceAll(other, image);
        const url = request.url.replace(other, image);

        return await new BuildStoreServer(store, MOUNT, PUSHING).fetch(
            new Request(url, { method: request.method, headers: request.headers, body }),
        );
    };

    // refuse to open the image read under the other digest
    expect(
        await refusal(RemoteBuildStore.open(MOUNT.href, mixing, other, environment.crypto)),
    ).toEqual([
        "BAD_REQUEST",
        "MANIFEST_INVALID",
        `image '${other}' is invalid: its bytes do not match its digest`,
    ]);
});

test("attach files to the builds of their origin", async () => {
    // serve a build with an attached file
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await temporary(environment.files);
    await using served = await openStore(join(directory, "served"), environment);
    const build = await written(SOURCES, environment.crypto);
    const digest = await served.store.put(build);
    const root = { kind: "manifest", digest } as const;
    const bytes = new TextEncoder().encode("a note");
    const file = await PackageFile.describe("note.txt", "text/plain", bytes, environment.crypto);
    await served.store.write(
        BuildObject.files([{ digest: file.digest, bytes }]),
        BuildOrigin.machine,
    );
    await served.store.attach(digest, [file]);
    const other = PackageId.parse("package-00000000-0000-7000-8000-00000000a0ff");
    const origins = {
        package: BuildOrigin.package(ANSWER.id),
        account: BuildOrigin.account("example"),
        machine: BuildOrigin.machine,
        otherPackage: BuildOrigin.package(other),
        otherAccount: BuildOrigin.account("other"),
    };

    // send it by an upload and by a pull, to a new store and to one that has the build
    const outcomes: Record<string, unknown> = {};
    for (const [name, origin] of Object.entries(origins)) {
        for (const isKnown of [false, true]) {
            for (const way of ["write", "pull"] as const) {
                const path = join(directory, `${name}-${way}-${String(isKnown)}`);
                await using opened = await openStore(path, environment);
                const { store } = opened;
                if (isKnown) {
                    await store.put(build);
                }
                const objects = await BuildObject.of(served.store, [root]);
                const send = async () =>
                    way === "pull"
                        ? await store.pull(served.store, root, "all", origin)
                        : await store.write(
                              (async function* () {
                                  yield* served.store.read([
                                      ...objects,
                                      { kind: "file", digest: file.digest },
                                  ]);
                                  yield* BuildObject.attachments(
                                      [{ subject: digest, file }],
                                      environment.crypto,
                                  );
                              })(),
                              origin,
                          );
                const refused = await refusal(send());
                outcomes[`${name} ${way} ${isKnown ? "known" : "new"}`] = [
                    Array.isArray(refused) ? refused[1] : refused,
                    await store.contains(digest),
                    (await store.attachments(digest)).length,
                ];
            }
        }
    }
    const own = ["done", true, 1];
    const added = ["ORIGIN_DENIED", false, 0];
    const known = ["ORIGIN_DENIED", true, 0];
    expect(outcomes).toEqual(
        Object.fromEntries(
            Object.keys(origins).flatMap((name) =>
                ["write", "pull"].flatMap((way) => [
                    [`${name} ${way} new`, name.startsWith("other") ? added : own],
                    [`${name} ${way} known`, name.startsWith("other") ? known : own],
                ]),
            ),
        ),
    );
});

test("pull in one read", async () => {
    // serve a stored build, recording each path read
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await temporary(files);
    await using served = await openStore(join(directory, "served"), environment);
    await using copied = await openStore(join(directory, "copied"), environment);
    const source = served.store;
    const target = copied.store;
    const build = await written(SOURCES, environment.crypto);
    const digest = await source.put(build);
    const root = { kind: "manifest", digest } as const;
    const prefix = `/packages/${BuildObject.path(root)}/`;
    const paths: string[] = [];
    const client = new RemoteBuildStore(`https://packages.test${prefix}`, async (request) => {
        paths.push(new URL(request.url).pathname.slice(prefix.length));

        return new BuildStoreServer(source, MOUNT, { pull: async () => {} }).fetch(request);
    });

    // pull the build twice
    const before = await target.contains(digest);
    await target.pull(client, root, "all", BuildOrigin.machine);
    const first = paths.splice(0);
    await target.pull(client, root, "all", BuildOrigin.machine);
    expect({
        before,
        after: await target.contains(digest),
        manifest: (await target.contents(digest)).manifest,
        first,
        second: paths,
    }).toEqual({
        before: false,
        after: true,
        manifest: build.manifest,
        first: ["read"],
        second: ["read"],
    });
});

test("skip already stored complete builds during full pulls", async () => {
    // store two images referencing the same dependency build
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await temporary(files);
    await using served = await openStore(join(directory, "served"), environment);
    await using copied = await openStore(join(directory, "copied"), environment);
    const source = served.store;
    const target = copied.store;
    const dependency = await source.put(
        await written({ "src/dep.ts": "export const dep = 1;\n" }, crypto),
    );
    const firstRoot = await source.put(
        await written({ "src/a.ts": "export const a = 1;\n" }, crypto),
    );
    const secondRoot = await source.put(
        await written({ "src/b.ts": "export const b = 2;\n" }, crypto),
    );
    const firstImage = await source.putImage(
        BuildImage.of(firstRoot, { [firstRoot]: { "@destack/dep": dependency }, [dependency]: {} }),
    );
    const secondImage = await source.putImage(
        BuildImage.of(secondRoot, {
            [secondRoot]: { "@destack/dep": dependency },
            [dependency]: {},
        }),
    );

    // pull the first image, then the second, counting objects read on the second pull
    await target.pull(source, { kind: "image", digest: firstImage }, "all", BuildOrigin.machine);
    const entries: string[] = [];
    const counted: Pick<BuildStore, "closure"> = {
        async *closure(root, pull) {
            for await (const entry of source.closure(root, pull)) {
                entries.push(entry.path);
                yield entry;
            }
        },
    };
    await target.pull(counted, { kind: "image", digest: secondImage }, "all", BuildOrigin.machine);

    // omit the dependency build and its files from the second pull
    const expected = [
        ...(await source.references(secondRoot)).map((file) => BuildObject.path(file)),
        BuildObject.path({ kind: "manifest", digest: secondRoot }),
        BuildObject.path({ kind: "image", digest: secondImage }),
    ];
    expect({
        contains: await target.contains(secondImage),
        entries: entries.toSorted(),
    }).toEqual({
        contains: true,
        entries: expected.toSorted(),
    });
});

test("pull an image and later attachments in one read each", async () => {
    // serve an image with one attachment
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await temporary(files);
    await using served = await openStore(join(directory, "served"), environment);
    await using copied = await openStore(join(directory, "copied"), environment);
    const source = served.store;
    const target = copied.store;
    const build = await source.put(await written(SOURCES, crypto));
    const image = await source.putImage(BuildImage.of(build));
    const attach = async (path: string, content: string) => {
        const bytes = new TextEncoder().encode(content);
        const file = await PackageFile.describe(path, "application/json", bytes, crypto);
        await source.write(
            BuildObject.files([{ digest: file.digest, bytes }]),
            BuildOrigin.machine,
        );
        await source.attach(image, [file]);

        return file;
    };
    const first = await attach("bundle/one.json", '{"v":1}');
    const root = { kind: "image", digest: image } as const;
    const prefix = `/packages/${BuildObject.path(root)}/`;
    const requests: string[] = [];
    const client = new RemoteBuildStore(`https://packages.test${prefix}`, async (request) => {
        requests.push(new URL(request.url).pathname.slice(prefix.length));

        return new BuildStoreServer(source, MOUNT, { pull: async () => {} }).fetch(request);
    });

    // pull the image with its first attachment, then pull a later attachment without resending earlier blobs
    await target.pull(client, root, "all", BuildOrigin.machine);
    const second = await attach("bundle/two.json", '{"v":2}');
    await target.pull(client, root, "all", BuildOrigin.machine);
    expect({
        requests,
        attachments: await target.attachments(image),
    }).toEqual({
        requests: ["read", "read"],
        attachments: [first, second],
    });
});

test("skip unchanged files on an update by naming the current image, ignoring unknown roots", async () => {
    // serve two releases of an app that share a 64 KB unchanged file and change one small file
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await temporary(files);
    await using served = await openStore(join(directory, "served"), environment);
    await using copied = await openStore(join(directory, "copied"), environment);
    const source = served.store;
    const target = copied.store;
    const large = "a".repeat(65_536);
    const firstBuild = await source.put(
        await written(
            {
                "package.json": "{}\n",
                "src/large.ts": large,
                "src/app.ts": "export const v = 1;\n",
            },
            crypto,
        ),
    );
    const firstImage = await source.putImage(BuildImage.of(firstBuild));
    const secondBuild = await source.put(
        await written(
            {
                "package.json": "{}\n",
                "src/large.ts": large,
                "src/app.ts": "export const v = 2;\n",
            },
            crypto,
        ),
    );
    const secondImage = await source.putImage(BuildImage.of(secondBuild));
    const unknown = { kind: "image" as const, digest: Digest.parse("0".repeat(64)) };

    // measure trips and tarball bytes for first install, 1-file update, and same version again
    const measure = async (
        image: Digest,
        have: readonly { readonly kind: "image" | "manifest"; readonly digest: Digest }[] = [],
    ) => {
        const root = { kind: "image", digest: image } as const;
        const prefix = `/packages/${BuildObject.path(root)}/`;
        let trips = 0;
        let bytes = 0;
        const client = new RemoteBuildStore(`https://packages.test${prefix}`, async (request) => {
            trips += 1;
            const response = await new BuildStoreServer(source, MOUNT, {
                pull: async () => {},
            }).fetch(request);
            const buffer = await response.arrayBuffer();
            bytes += buffer.byteLength;

            return new Response(buffer, { status: response.status, headers: response.headers });
        });
        await target.pull(client, root, "all", BuildOrigin.machine, have);

        return { trips, bytes };
    };
    const install = await measure(firstImage);
    const update = await measure(secondImage, [unknown, { kind: "image", digest: firstImage }]);
    const again = await measure(secondImage);

    // expect 1 trip each, update far smaller than install (skips the 64 KB file), and 0-entry repeat
    expect({
        trips: [install.trips, update.trips, again.trips],
        isUpdateSmall: update.bytes < 16_384 && install.bytes > 65_536,
        isRepeatEmpty: again.bytes <= 1024,
        hasSecond: await target.contains(secondImage),
    }).toEqual({
        trips: [1, 1, 1],
        isUpdateSmall: true,
        isRepeatEmpty: true,
        hasSecond: true,
    });
});

test("store an image with its attachments or not at all when a pull ends early", async () => {
    // serve an image with two attached files
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await temporary(files);
    await using served = await openStore(join(directory, "served"), environment);
    const source = served.store;
    const digest = await source.put(await written(SOURCES, crypto));
    const image = await source.putImage(BuildImage.of(digest));
    const attached = await Promise.all(
        ["bundle/one.json", "bundle/two.json"].map(async (path) => {
            const bytes = new TextEncoder().encode(JSON.stringify(path));
            const file = await PackageFile.describe(path, "application/json", bytes, crypto);
            await source.write(
                BuildObject.files([{ digest: file.digest, bytes }]),
                BuildOrigin.machine,
            );

            return file;
        }),
    );
    await source.attach(image, attached);
    const root = { kind: "image", digest: image } as const;

    // end a pull into a new store after each step, a step being a listing or an entry read
    const seen: [boolean, number][] = [];
    let isEnded = false;
    for (let steps = 0; !isEnded; steps += 1) {
        await using copied = await openStore(join(directory, `copied-${steps}`), environment);
        const target = copied.store;
        let left = steps;
        const step = () => {
            if (left === 0) {
                throw new Error("the pull ended");
            }
            left -= 1;
        };
        const ending = {
            closure: async function* (
                targetRoot: Parameters<typeof source.closure>[0],
                request: Parameters<typeof source.closure>[1],
            ) {
                for await (const entry of source.closure(targetRoot, request)) {
                    yield entry;
                    step();
                }
            },
        };
        isEnded = await target.pull(ending, root, "all", BuildOrigin.machine).then(
            () => true,
            () => false,
        );
        seen.push([await target.contains(image), (await target.attachments(image)).length]);

        // pull the rest
        await target.pull(source, root, "all", BuildOrigin.machine);
        expect([await target.contains(image), await target.attachments(image)]).toEqual([
            true,
            attached,
        ]);
    }

    // find nothing after each step but the last
    expect(seen).toEqual([...seen.slice(1).map(() => [false, 0]), [true, 2]]);
});

test("push only missing objects", async () => {
    // store a build, and serve another store that accepts uploads
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await temporary(files);
    await using live = await openStore(join(directory, "live"), environment);
    await using received = await openStore(join(directory, "received"), environment);
    const source = live.store;
    const target = received.store;
    const build = await written(SOURCES, environment.crypto);
    const digest = await source.put(build);
    const uploads: string[] = [];
    const accepting = async (request: Request) => {
        uploads.push(`${request.method} ${new URL(request.url).pathname}`);

        return new BuildStoreServer(target, MOUNT, PUSHING).fetch(request);
    };

    // push the build's image, then push it again, which asks what the store has and writes nothing
    const image = await source.putImage(BuildImage.of(digest));
    const client = new RemoteBuildStore("https://packages.test/packages/", accepting);
    await client.push(source, [image]);
    const first = uploads.splice(0);
    await client.push(source, [image]);
    const list = await build.references();
    expect({
        manifest: (await target.contents(digest)).manifest,
        stored: await target.has(list.map((file) => file.digest)),
        first,
        second: uploads,
    }).toEqual({
        manifest: build.manifest,
        stored: list.map(() => true),
        first: ["POST /packages/has", "POST /packages/write"],
        second: ["POST /packages/has"],
    });
});

test("push large files in parts", async () => {
    // store a build with a file of 20 MiB, and serve another store that accepts uploads
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await temporary(environment.files);
    await using live = await openStore(join(directory, "live"), environment);
    await using received = await openStore(join(directory, "received"), environment);
    const large = "x".repeat(20 * 1024 * 1024);
    const build = await written({ ...SOURCES, "src/large.txt": large }, environment.crypto);
    const digest = await live.store.put(build);
    const uploads: string[] = [];
    const accepting = async (request: Request) => {
        uploads.push(`${request.method} ${new URL(request.url).pathname}`);

        return new BuildStoreServer(received.store, MOUNT, PUSHING).fetch(request);
    };

    // push the build's image
    const image = await live.store.putImage(BuildImage.of(digest));
    await new RemoteBuildStore("https://packages.test/packages/", accepting).push(live.store, [
        image,
    ]);

    // expect the large file in one upload of its parts, then the build, every file stored whole
    const list = await build.references();
    const stored = await Promise.all(
        list.map(async (file) => {
            const bytes = await received.store.blobs.bytes(file.digest);

            return (await Digest.of(bytes, environment.crypto)) === file.digest;
        }),
    );
    expect({
        manifest: (await received.store.contents(digest)).manifest,
        stored,
        uploads,
    }).toEqual({
        manifest: build.manifest,
        stored: list.map(() => true),
        uploads: ["POST /packages/has", "POST /packages/write", "POST /packages/write"],
    });
});

test("refuse invalid pushes", async () => {
    // store a build, and serve an empty store
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await temporary(files);
    await using live = await openStore(join(directory, "live"), environment);
    await using empty = await openStore(join(directory, "empty"), environment);
    const source = live.store;
    const digest = await source.put(await written(SOURCES, environment.crypto));
    const receiving = empty.store;
    const manifest = await source.file(await source.head(digest));

    // send files of other bytes, small and large, parts never sent, and an oversized manifest
    const chunk = new Uint8Array(1024 * 1024);
    const claimed = await Digest.of(new Uint8Array([2]), environment.crypto);
    const sent = await Digest.of(new Uint8Array(9 * chunk.byteLength), environment.crypto);
    const streamed: TarballEntry = {
        path: BuildObject.path({ kind: "file", digest: claimed }),
        size: 9 * chunk.byteLength,
        body: (async function* () {
            for (let index = 0; index < 9; index++) {
                yield chunk;
            }
        })(),
    };
    const oversized: TarballEntry = {
        path: BuildObject.path({ kind: "manifest", digest }),
        size: 64 * chunk.byteLength + 1,
        body: (async function* () {
            for (let index = 0; index < 64; index++) {
                yield chunk;
            }
            yield new Uint8Array(1);
        })(),
    };

    // refuse each write with its status and error
    const write = (entry: TarballEntry, access: PackageAccess) =>
        upload(
            receiving,
            "POST",
            "write",
            Tarball.stream(
                (async function* () {
                    yield entry;
                })(),
            ),
            access,
        );
    expect([
        await write(
            TarballEntry.of(BuildObject.path({ kind: "manifest", digest }), manifest),
            PUSHING,
        ),
        await write(
            TarballEntry.of(BuildObject.path({ kind: "file", digest }), new Uint8Array([1])),
            PUSHING,
        ),
        await write(streamed, PUSHING),
        await write(
            TarballEntry.of(
                BuildObject.path({ kind: "parts", digest: claimed }),
                FileParts.bytes({ size: 1, parts: [claimed] }),
            ),
            PUSHING,
        ),
        await write(oversized, PUSHING),
        await upload(receiving, "PUT", "write/extra", new Uint8Array([1]), PUSHING),
        await write(
            TarballEntry.of(BuildObject.path({ kind: "manifest", digest }), manifest),
            PULLING,
        ),
    ]).toEqual([
        [
            400,
            {
                defined: false,
                code: "BAD_REQUEST",
                status: 400,
                message: `build '${digest}' is invalid: lists 'manifest/files.json', which was not uploaded`,
                reason: "MANIFEST_BLOB_INVALID",
                domain: "@destack/build",
            },
        ],
        [
            400,
            {
                defined: false,
                code: "BAD_REQUEST",
                status: 400,
                message: `object is invalid: does not match its digest '${digest}'`,
                reason: "DIGEST_INVALID",
                domain: "@destack/build",
            },
        ],
        [
            400,
            {
                defined: false,
                code: "BAD_REQUEST",
                status: 400,
                message: `blob '${sent}' is invalid: its digest must be '${claimed}'`,
                reason: "DIGEST_INVALID",
                domain: "@destack/resource",
            },
        ],
        [
            400,
            {
                defined: false,
                code: "BAD_REQUEST",
                status: 400,
                message: `file '${claimed}' is invalid: its part '${claimed}' was not uploaded`,
                reason: "OBJECT_INVALID",
                domain: "@destack/build",
            },
        ],
        [
            400,
            {
                defined: false,
                code: "BAD_REQUEST",
                status: 400,
                message: `object '${digest}' is invalid: exceeds ${64 * chunk.byteLength} bytes`,
                reason: "OBJECT_INVALID",
                domain: "@destack/build",
            },
        ],
        [405, null],
        [405, null],
    ]);
});

test("refuse manifests outside the schema", async () => {
    // store a build, and serve an empty store
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await temporary(environment.files);
    await using live = await openStore(join(directory, "live"), environment);
    await using empty = await openStore(join(directory, "empty"), environment);
    const stored = await live.store.put(await written(SOURCES, environment.crypto));
    const manifest = await live.store.file(await live.store.head(stored));
    const parsed = schema.jsonObject().parse(JSON.parse(new TextDecoder().decode(manifest)));

    // send a manifest of a newer format, then bytes that are not JSON
    const write = async (text: string) => {
        const bytes = new TextEncoder().encode(text);
        const digest = await Digest.of(bytes, environment.crypto);
        const path = BuildObject.path({ kind: "manifest", digest });
        const stream = Tarball.stream(
            (async function* () {
                yield TarballEntry.of(path, bytes);
            })(),
        );

        return { digest, written: await upload(empty.store, "POST", "write", stream, PUSHING) };
    };
    const future = `${MANIFEST_FORMAT.stem}/${MANIFEST_FORMAT.current + 1}`;
    const shaped = await write(JSON.stringify({ ...parsed, format: future }));
    const garbled = await write("{");

    // refuse both as invalid manifests, each by its digest
    expect([shaped.written, garbled.written]).toEqual([
        invalidManifest(
            shaped.digest,
            `'format: format '${future}' is not supported: this reads '${MANIFEST_FORMAT.stem}/${MANIFEST_FORMAT.oldest}' to '${MANIFEST_FORMAT.tag}''`,
        ),
        invalidManifest(garbled.digest, "not JSON"),
    ]);

    // hold the refused manifest's bytes, yet answer a push that it is incomplete, so it is sent again
    const reference = { kind: "manifest", digest: shaped.digest } as const;
    expect([
        await empty.store.has([shaped.digest]),
        await empty.store.complete([reference]),
    ]).toEqual([[true], [false]]);
});

/** The refusal of a write sending an invalid manifest. */
function invalidManifest(digest: Digest, detail: string): [number, unknown] {
    return [
        400,
        {
            defined: false,
            code: "BAD_REQUEST",
            status: 400,
            message: `build '${digest}' is invalid: ${detail}`,
            reason: "MANIFEST_INVALID",
            domain: "@destack/build",
        },
    ];
}

/** Upload a body to a store path as a host decides, returning the status and error. */
async function upload(
    store: BuildStore,
    method: "POST" | "PUT",
    path: string,
    body: BodyInit,
    access: PackageAccess,
): Promise<[number, unknown]> {
    const response = await new BuildStoreServer(store, MOUNT, access).fetch(
        new Request(`https://packages.test/packages/${path}`, {
            method,
            body,
            headers: { "content-type": "application/octet-stream" },
        }),
    );
    const text = await response.text();

    return [response.status, text === "" ? null : JSON.parse(text)];
}

test("stream large files", async () => {
    // write a file of 9 MiB, a mebibyte past a pack
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await temporary(environment.files);
    await using opened = await openStore(join(directory, "store"), environment);
    const bytes = new Uint8Array(9 * 1024 * 1024).map((_, index) => index % 251);
    const digest = await Digest.of(bytes, environment.crypto);
    await opened.store.write(BuildObject.files([{ digest, bytes }]), BuildOrigin.machine);

    // expect it stored whole under its digest
    const stored = await opened.store.blobs.bytes(digest);
    expect({
        size: stored.byteLength,
        digest: await Digest.of(stored, environment.crypto),
    }).toEqual({
        size: bytes.byteLength,
        digest,
    });
});

test("retain all roots' builds", async () => {
    // store two builds, each retained by a separate root, once their leases ended
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const first = await store.put(await written(SOURCES, environment.crypto));
    const second = await store.put(
        await written({ ...SOURCES, "src/extra.ts": "export {};\n" }, environment.crypto),
    );
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await store.retain("space-a", new Set([first]));
    await store.retain("space-b", new Set([second]));
    await collect(store);
    const both = await recorded(store);
    const all = await blobsOf(store, [first, second]);

    // forget one root and collect its build, leaving the other's retained
    await store.forget("space-a");
    await collect(store);
    expect({
        both: [...both].toSorted(),
        roots: [...(await store.roots()).keys()],
        isFirstStored: await store.contains(first),
        blobs: await listing(store, all),
    }).toEqual({
        both: [first, second].toSorted(),
        roots: ["space-b"],
        isFirstStored: false,
        blobs: await blobsOf(store, [second]),
    });
});

test("evict least recently used", async () => {
    // store three builds a minute apart, rooting the oldest and using the newest
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const builds: Digest[] = [];
    for (const extra of ["first", "second", "third"]) {
        const sources = { ...SOURCES, "src/extra.ts": `export const name = "${extra}";\n` };
        builds.push(await store.put(await written(sources, environment.crypto)));
        await simulation.jump(simulation.clock.now() + 60_000);
    }
    const [rooted, older, newer] = builds.map((digest) => present(digest, "a build"));
    await store.retain("space", new Set([present(rooted, "the rooted build")]));
    await store.lease(
        present(newer, "the newest build"),
        new Date(simulation.clock.now() + WEEK_MILLISECONDS),
    );

    // evict down to the size of the rooted and the newest build's blobs
    const fitting = (await blobsSize(store, [rooted, newer])) + 1;
    await store.cache.evict(fitting, 0);
    expect({
        stored: await Promise.all(builds.map((digest) => store.contains(digest))),
        isFitting: (await store.blobs.size()) <= fitting,
        isOlderStored: await store.contains(present(older, "the older build")),
    }).toEqual({ stored: [true, false, true], isFitting: true, isOlderStored: false });
});

test("retain rooted images", async () => {
    // store a library importing an npm package and another library
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const { crypto } = environment;
    const npmPackage = await store.put(
        await written({ "src/npmPackage.ts": "export {};\n" }, crypto, {}, TINY),
    );
    const heavy = await store.put(await written({ "src/heavy.ts": "export {};\n" }, crypto));
    const middle = await store.put(
        await written(
            { "src/middle.ts": "export {};\n" },
            crypto,
            bunOutputs({ "./client": ["tiny"], "./heavy": ["@example/heavy"] }),
        ),
    );

    // root the image of an application importing the library
    const application = await store.put(
        await written(
            SOURCES,
            crypto,
            bunOutputs({ "./serve": ["@example/middle/client"] }, ["./serve"]),
        ),
    );
    const image = await store.putImage(
        imageOf(application, {
            "@example/heavy": heavy,
            "@example/middle": middle,
            tiny: npmPackage,
        }),
    );
    await store.retain("space-a", new Set([image]));
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    const collected = await collect(store);

    // keep the image
    expect({
        collected,
        stored: await store.has([image, application, middle, heavy, npmPackage]),
    }).toEqual({
        collected: { manifests: [], next: undefined },
        stored: [true, true, true, true, true],
    });
});

test("pull one output", async () => {
    // serve a build whose Bun output has a module, a native addon and its types, beside its sources and a catalog
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await temporary(environment.files);
    await using served = await openStore(join(directory, "served"), environment);
    await using pulled = await openStore(join(directory, "pulled"), environment);
    const digest = await served.store.put(
        await written(
            {
                "package.json": "{}\n",
                "src/serve.ts": "export const served = true;\n",
                "locale/de.json": '{"locale":"de"}\n',
                "bun/serve.js": "export {};\n",
                "bun/addon.node": "addon\n",
                "bun/serve.d.ts": "export declare const served: boolean;\n",
            },
            environment.crypto,
            bunOutputs({ "./serve": [] }, ["./serve"]),
        ),
    );
    const root = { kind: "manifest", digest } as const;
    const prefix = `/packages/${BuildObject.path(root)}/`;
    const requested: string[] = [];
    const client = new RemoteBuildStore(`https://packages.test${prefix}`, async (request) => {
        requested.push(new URL(request.url).pathname.slice(prefix.length));

        return new BuildStoreServer(served.store, MOUNT, { pull: async () => {} }).fetch(request);
    });

    // pull the Bun output twice, the second reading nothing, and read which files arrived
    await pulled.store.pull(client, root, ["bun"], BuildOrigin.machine);
    await pulled.store.pull(client, root, ["bun"], BuildOrigin.machine);
    const reader = await pulled.store.contents(digest);
    const files = (await reader.files()).filter((file) => !file.path.startsWith("manifest/"));
    const stored = await pulled.store.has(files.map((file) => file.digest));
    expect({
        requested,
        isComplete: await pulled.store.contains(digest),
        hasOutput: await pulled.store.containsOutput(digest, "bun"),
        // report the build pulled for Bun, though not whole
        isLoadable: [
            await pulled.store.isLoadable(root, ["bun"]),
            await pulled.store.isLoadable(root, "all"),
        ],
        // hold the manifest's bytes, yet answer an upload that it is incomplete, so a push sends it again
        uploaded: [
            await pulled.store.has([digest]),
            await pulled.store.complete([{ kind: "manifest", digest }]),
        ],
        arrived: files.filter((_, index) => stored[index] === true).map((file) => file.path),
    }).toEqual({
        requested: ["read", "read"],
        isComplete: false,
        hasOutput: true,
        isLoadable: [true, false],
        uploaded: [[true], [false]],
        arrived: ["bun/addon.node", "bun/serve.js", "locale/de.json", "package.json"],
    });
});

test("pull a dependency without the code a bundle links", async () => {
    // serve an app and a package it imports, both built for the browser and Bun, each with a catalog
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await temporary(environment.files);
    await using served = await openStore(join(directory, "served"), environment);
    await using pulled = await openStore(join(directory, "pulled"), environment);
    const put = async (
        name: string,
        imports: readonly string[],
        built: BuildManifest["package"],
    ): Promise<Digest> => {
        const { bun } = bunOutputs({ ".": imports });
        const { exports, ...output } = present(bun, "the Bun output");
        const entry = { ...present(exports["."], "the export"), path: "browser/index.js" };
        const browser = { ...output, runtime: "browser", directory: "browser" } as const;

        return await served.store.put(
            await written(
                {
                    "package.json": `{"name":"${name}"}\n`,
                    "locale/de.json": `{"name":"${name}"}\n`,
                    "bun/index.js": `export const bun = "${name}";\n`,
                    "browser/index.js": `export const browser = "${name}";\n`,
                },
                environment.crypto,
                { bun: { ...output, exports }, browser: { ...browser, exports: { ".": entry } } },
                built,
            ),
        );
    };
    const tiny = await put("tiny", [], TINY);
    const answer = await put("answer", ["tiny"], ANSWER);
    const digest = await served.store.putImage(imageOf(answer, { tiny }));
    const root = { kind: "image", digest } as const;
    const prefix = `/packages/${BuildObject.path(root)}/`;
    const client = new RemoteBuildStore(`https://packages.test${prefix}`, (request) =>
        new BuildStoreServer(served.store, MOUNT, { pull: async () => {} }).fetch(request),
    );

    // list the files that arrived of both
    const arrived = () =>
        Promise.all(
            [answer, tiny].map(async (build) => {
                const listed = await (await pulled.store.contents(build)).files();
                const stored = await pulled.store.has(listed.map((file) => file.digest));

                return listed
                    .filter((file, index) => stored[index] === true)
                    .map((file) => file.path)
                    .filter((path) => !path.startsWith("manifest/"));
            }),
        );

    // pull the image for the browser, delete garbage, then pull it for Bun
    await pulled.store.pull(client, root, ["browser"], BuildOrigin.machine);
    await pulled.store.retain("space", new Set([digest]));
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await collect(pulled.store);
    const browser = await arrived();
    await pulled.store.pull(client, root, ["bun"], BuildOrigin.machine);
    expect({
        browser,
        isLoadable: await pulled.store.isLoadable(root, ["browser", "bun"]),
        bun: await arrived(),
    }).toEqual({
        browser: [
            ["browser/index.js", "locale/de.json", "package.json"],
            ["locale/de.json", "package.json"],
        ],
        isLoadable: true,
        bun: [
            ["browser/index.js", "bun/index.js", "locale/de.json", "package.json"],
            ["bun/index.js", "locale/de.json", "package.json"],
        ],
    });
});

test("record later outputs", async () => {
    // serve two builds sharing their Bun output's files
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await temporary(environment.files);
    await using served = await openStore(join(directory, "served"), environment);
    await using pulled = await openStore(join(directory, "pulled"), environment);
    const put = async (name: string) =>
        served.store.put(
            await written(
                { "package.json": `{"name":"${name}"}\n`, "bun/serve.js": "export {};\n" },
                environment.crypto,
                bunOutputs({ "./serve": [] }, ["./serve"]),
            ),
        );
    const first = await put("first");
    const second = await put("second");
    const pull = async (digest: Digest, runtimes: readonly Runtime[]) => {
        const root = { kind: "manifest", digest } as const;
        const prefix = `/packages/${BuildObject.path(root)}/`;
        const client = new RemoteBuildStore(`https://packages.test${prefix}`, (request) =>
            new BuildStoreServer(served.store, MOUNT, { pull: async () => {} }).fetch(request),
        );
        await pulled.store.pull(client, root, runtimes, BuildOrigin.machine);
    };

    // pull the first build for the browser, the second for Bun, then the first for Bun
    await pull(first, ["browser"]);
    await pull(second, ["bun"]);
    await pull(first, ["bun"]);

    // hold the first build's Bun output, as its files are all here
    expect({
        hasOutput: await pulled.store.containsOutput(first, "bun"),
        isLoadable: await pulled.store.isLoadable({ kind: "manifest", digest: first }, ["bun"]),
    }).toEqual({ hasOutput: true, isLoadable: true });
});

test("refuse unknown builds in images", async () => {
    // store a build importing a library the store lacks
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const lacking = Digest.parse("f".repeat(64));
    const importing = await store.put(
        await written(
            { "bun/import.js": "export {};\n" },
            crypto,
            bunOutputs({ "./import": ["@example/lacking"] }, ["./import"]),
        ),
    );

    // refuse its image
    const image = imageOf(importing, { "@example/lacking": lacking });
    const digest = await BuildImage.digest(image, crypto);
    expect(await refusal(store.putImage(image))).toEqual([
        "NOT_FOUND",
        "MANIFEST_NOT_FOUND",
        `build '${lacking}' of image '${digest}' not found`,
    ]);
});

/** Expire the cache and collect blobs, answering the deleted builds and the next deadline. */
async function collect(
    store: BuildStore,
): Promise<{ readonly manifests: readonly Digest[]; readonly next: number | undefined }> {
    // expire and collect, looking again at the earlier deadline
    const before = await recorded(store);
    const expiring = await store.cache.expire();
    const leased = await store.blobs.collect(0);
    const after = new Set(await recorded(store));
    const ends = [expiring, leased].filter((end) => end !== undefined);

    return {
        manifests: before.filter((digest) => !after.has(digest)),
        next: ends.length === 0 ? undefined : Math.min(...ends),
    };
}

/** List the builds a store records. */
async function recorded(store: BuildStore): Promise<Digest[]> {
    const rows = await store.database.select({ digest: buildManifest.digest }).from(buildManifest);

    return rows.map(({ digest }) => digest).toSorted();
}

test("list files of whole builds", async () => {
    // serve an image of one build, and pull its Bun output alone into a source
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await temporary(environment.files);
    await using served = await openStore(join(directory, "served"), environment);
    await using pulled = await openStore(join(directory, "pulled"), environment);
    await using empty = await openStore(join(directory, "empty"), environment);
    const build = await written(
        { ...SOURCES, "bun/serve.js": "export {};\n" },
        environment.crypto,
        bunOutputs({ "./serve": [] }, ["./serve"]),
    );
    const digest = await served.store.put(build);
    const image = await served.store.putImage(imageOf(digest, {}));
    const root = { kind: "image", digest: image } as const;
    await pulled.store.pull(served.store, root, ["bun"], BuildOrigin.machine);

    // read the image through the source, then store the build whole beside it
    const store = new BuildStore({
        blobs: empty.store.blobs,
        environment,
        sources: [pulled.store],
    });
    await store.image(image);
    await store.put(build);

    // list every file of the whole build, and refuse the one the source has in part
    expect({
        listed: await store.references(digest),
        refused: await refusal(pulled.store.references(digest)),
    }).toEqual({
        listed: await served.store.references(digest),
        refused: ["NOT_FOUND", "MANIFEST_NOT_FOUND", `package manifest '${digest}' not found`],
    });
});

test("list objects from rows", async () => {
    // store a build
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const digest = await store.put(await written(SOURCES, environment.crypto));

    // list its objects through the store's index alone, which has no verb opening a build
    const index = {
        references: (build: Digest) => store.references(build),
        heads: (objects: readonly Digest[]) => store.heads(objects),
        image: (image: Digest) => store.image(image),
    };
    const listed = await BuildObject.of(index, [{ kind: "manifest", digest }]);
    const distributed = await (await store.contents(digest)).references();

    // expect each distinct distributed file's size by its digest, then the manifest
    expect({
        files: Object.fromEntries(
            listed
                .filter((object) => object.kind === "file")
                .map((object) => [object.digest, object.size]),
        ),
        manifests: listed.filter((object) => object.kind === "manifest").map((each) => each.digest),
    }).toEqual({
        files: Object.fromEntries(distributed.map((file) => [file.digest, file.size])),
        manifests: [digest],
    });
});

/** Make a distinct digest from a number, for objects whose bytes the test never reads. */
function numberedDigest(index: number): Digest {
    return Digest.parse(index.toString(16).padStart(64, "0"));
}

test("refuse a pulled file for a build of another origin", async () => {
    // store a build of another package, and one of the source's own package
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    const directory = await temporary(environment.files);
    await using source = await openStore(join(directory, "source"), environment);
    await using target = await openStore(join(directory, "target"), environment);
    const foreign = await written(SOURCES, crypto);
    const own = await written(
        { "src/index.ts": "export const own = 1;\n" },
        crypto,
        {},
        {
            ...ANSWER,
            id: PackageId.parse("package-00000000-0000-7000-8000-00000000a0ff"),
            name: "@other/own",
        },
    );
    const foreignDigest = await source.store.put(foreign);
    const ownDigest = await source.store.put(own);
    await target.store.put(foreign);
    await target.store.put(own);

    // answer a read of the own build's attached file with a file for the other build too
    const bytes = new TextEncoder().encode("a foreign note");
    const file = await PackageFile.describe("note.txt", "text/plain", bytes, crypto);
    await source.store.write(
        BuildObject.files([{ digest: file.digest, bytes }]),
        BuildOrigin.machine,
    );
    const sending = {
        closure: async function* (
            targetRoot: Parameters<typeof source.store.closure>[0],
            request: Parameters<typeof source.store.closure>[1],
        ) {
            yield* source.store.closure(targetRoot, request);
            yield* source.store.read([{ kind: "manifest", digest: foreignDigest }]);
            yield* BuildObject.attachments([{ subject: foreignDigest, file }], crypto);
        },
    };
    const outcome = await refusal(
        target.store.pull(
            sending,
            { kind: "manifest", digest: ownDigest },
            "all",
            BuildOrigin.package(PackageId.parse("package-00000000-0000-7000-8000-00000000a0ff")),
        ),
    );
    expect([outcome, await target.store.attachments(foreignDigest)]).toEqual([
        [
            "FORBIDDEN",
            "ORIGIN_DENIED",
            "build of '@example/answer' is forbidden: another origin than 'package-00000000-0000-7000-8000-00000000a0ff'",
        ],
        [],
    ]);
});

test("verify a manifest before its origin", async () => {
    // store a build of another package, and forge a manifest of the uploader's under its digest
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    const directory = await temporary(environment.files);
    await using opened = await openStore(join(directory, "store"), environment);
    const { store } = opened;
    const build = await written(SOURCES, crypto);
    const digest = await build.digest();
    const forged = { ...build.manifest, package: { ...ANSWER, name: "@other/answer" } };
    const bytes = new TextEncoder().encode("a note");
    const file = await PackageFile.describe("note.txt", "text/plain", bytes, crypto);

    // let the true build arrive while the upload is written
    const placements = store.blobs.placements.bind(store.blobs);
    store.blobs.placements = async (digests) => {
        const placed = await placements(digests);
        if (digests.includes(digest)) {
            store.blobs.placements = placements;
            await store.put(build);
        }

        return placed;
    };
    const entries = async function* () {
        yield TarballEntry.of(
            BuildObject.path({ kind: "manifest", digest }),
            new TextEncoder().encode(JSON.stringify(forged)),
        );
        yield* BuildObject.files([{ digest: file.digest, bytes }]);
        yield* BuildObject.attachments([{ subject: digest, file }], crypto);
    };
    const outcome = await refusal(store.write(entries(), BuildOrigin.account("other")));
    expect([outcome, await store.attachments(digest)]).toEqual([
        [
            "BAD_REQUEST",
            "DIGEST_INVALID",
            `object is invalid: does not match its digest '${digest}'`,
        ],
        [],
    ]);
});

test("read a closure in few storage reads", async () => {
    // build a 20-package dependency chain and write all builds and the image into one store
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    const directory = await temporary(environment.files);
    const storeDirectory = join(directory, "store");
    let imageDigest: Digest;
    const expectedPaths: string[] = [];
    {
        await using opened = await openStore(storeDirectory, environment);
        const builds: Record<Digest, Record<string, Digest>> = {};
        const readers: BuildReader[] = [];
        let previous: { readonly name: string; readonly digest: Digest } | undefined;
        for (let index = 0; index < STRESS_BUILDS; index += 1) {
            const name = `dep-${index}`;
            const imports = previous === undefined ? [] : [previous.name];
            const isRoot = index === STRESS_BUILDS - 1;
            const subpath = isRoot ? "./main" : ".";
            const file = isRoot ? "bun/main.js" : "bun/index.js";
            const reader = await written(
                { [file]: `export const value = ${index};\n` },
                crypto,
                bunOutputs({ [subpath]: imports }, isRoot ? [subpath] : []),
                { name, version: "1.0.0", integrity: `sha512-${name}` },
            );
            const digest = await reader.digest();
            builds[digest] = previous === undefined ? {} : { [previous.name]: previous.digest };
            readers.push(reader);
            previous = { name, digest };
        }
        const root = present(previous, "the root build").digest;
        const image = BuildImage.of(root, builds);
        imageDigest = await BuildImage.digest(image, crypto);

        // write every build and the image in one transfer so they land in one pack
        const entries = async function* () {
            for (const reader of readers) {
                for (const file of await reader.references()) {
                    const bytes = new Uint8Array(
                        await new Response(await reader.stream(file.path)).arrayBuffer(),
                    );
                    yield TarballEntry.of(
                        BuildObject.path({ kind: "file", digest: file.digest }),
                        bytes,
                    );
                }
            }
            for (const reader of readers) {
                yield TarballEntry.of(
                    BuildObject.path({ kind: "manifest", digest: await reader.digest() }),
                    reader.bytes,
                );
            }
            yield TarballEntry.of(
                BuildObject.path({ kind: "image", digest: imageDigest }),
                new TextEncoder().encode(canonicalize(image)),
            );
        };
        await opened.store.write(entries(), BuildOrigin.machine);

        // record the exact entries a runtime closure sends
        for await (const entry of opened.store.closure(
            { kind: "image", digest: imageDigest },
            { runtimes: ["bun"], has: [] },
        )) {
            await drainBody(entry.body);
            expectedPaths.push(entry.path);
        }
    }

    // open a cold store over the same database and count every read from blob storage
    const storage = await LocalBlobStorage.open(join(storeDirectory, "files"), environment, {
        synchronous: "off",
    });
    const counted = countStorageReads(storage);
    const database = await connectBunSqlite(join(storeDirectory, "store.db"), BuildStore.database, {
        environment,
    });
    try {
        const cold = new BuildStore({
            blobs: new BlobStore({ storage: counted.storage, database, environment }),
            environment,
        });
        const yielded: string[] = [];
        for await (const entry of cold.closure(
            { kind: "image", digest: imageDigest },
            { runtimes: ["bun"], has: [] },
        )) {
            await drainBody(entry.body);
            yielded.push(entry.path);
        }

        // expect the exact closure entries in six storage reads
        expect({ yielded, storageReads: counted.reads() }).toEqual({
            yielded: expectedPaths,
            storageReads: 6,
        });
    } finally {
        await database.close();
    }
});

test("skip unknown roots in closure", async () => {
    // store one build and pull its closure with and without an unknown root in has
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const build = await store.put(await written(SOURCES, crypto));
    const unknown = await Digest.of("unknown-root", crypto);
    const collectPaths = async (has: BuildPull["has"]) => {
        const paths: string[] = [];
        for await (const entry of store.closure(
            { kind: "manifest", digest: build },
            { runtimes: ["bun"], has },
        )) {
            await drainBody(entry.body);
            paths.push(entry.path);
        }

        return paths;
    };

    // expect the unknown root to be skipped without failing the pull
    const plain = await collectPaths([]);
    const withUnknown = await collectPaths([{ kind: "manifest", digest: unknown }]);
    expect(withUnknown).toEqual(plain);
});

test("report missing manifests as unloadable", async () => {
    // store an image whose dependency build is missing from the store
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using opened = await openStore(await temporary(environment.files), environment);
    const { store } = opened;
    const root = await store.put(
        await written(
            { "bun/main.js": "export const value = 1;\n" },
            crypto,
            bunOutputs({ "./main": [] }, ["./main"]),
            { name: "root", version: "1.0.0", integrity: "sha512-root" },
        ),
    );
    const missing = await Digest.of("missing-dep", crypto);
    const image = BuildImage.of(root, { [root]: { dep: missing }, [missing]: {} });
    const bytes = BuildImage.serialize(image);
    const digest = await Digest.of(bytes, crypto);
    await store.blobs.put(
        [
            {
                digest,
                size: bytes.byteLength,
                open: async () =>
                    (async function* () {
                        yield bytes;
                    })(),
            },
        ],
        { until: environment.clock.now() + LEASE_MILLISECONDS, isLocked: false },
    );
    await store.database.insert(buildManifest).values({
        digest,
        size: bytes.byteLength,
        isComplete: false,
        layer: null,
    });

    // expect isLoadable to answer false instead of throwing MANIFEST_NOT_FOUND
    expect(await store.isLoadable({ kind: "image", digest }, ["bun"])).toBe(false);
});

test("skip cached lists on repeated readers", async () => {
    // store two builds and wrap blob storage to count storage reads
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    const directory = await temporary(environment.files);
    const storage = await LocalBlobStorage.open(join(directory, "files"), environment, {
        synchronous: "off",
    });
    const counted = countStorageReads(storage);
    const database = await connectBunSqlite(join(directory, "store.db"), BuildStore.database, {
        environment,
    });
    await database.migrate(BuildStore.database.tables, { scope: "test" });
    try {
        const store = new BuildStore({
            blobs: new BlobStore({ storage: counted.storage, database, environment }),
            environment,
        });
        const first = await store.put(await written(SOURCES, crypto));
        const second = await store.put(
            await written({ ...SOURCES, "src/answer.ts": "export const answer = 43;\n" }, crypto),
        );

        // read lists through the first readers so the file cache populates
        const opened = await store.readers([first, second], ["files", "outputs", "exports"]);
        for (const reader of opened.values()) {
            await reader.files();
            await reader.outputs("bun");
            await reader.runFiles(["bun"]);
        }

        // expect a second readers call over the same builds to perform zero storage reads
        counted.reset();
        const again = await store.readers([first, second], ["files", "outputs", "exports"]);
        for (const reader of again.values()) {
            await reader.files();
            await reader.outputs("bun");
            await reader.runFiles(["bun"]);
        }
        expect(counted.reads()).toBe(0);
    } finally {
        await database.close();
    }
});

test("ignore source rows without bytes", async () => {
    // create a stale source with only a manifest row, and a second source holding the real build
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using staleOpened = await openStore(await temporary(environment.files), environment);
    await using goodOpened = await openStore(await temporary(environment.files), environment);
    await using childOpened = await openStore(await temporary(environment.files), environment);
    const reader = await written(SOURCES, crypto);
    const digest = await goodOpened.store.put(reader);
    await staleOpened.store.database.insert(buildManifest).values({
        digest,
        size: reader.bytes.byteLength,
        isComplete: true,
        layer: null,
    });

    // verify a store reading only the stale source reports unloadable and skips it in closure
    const staleOnly = new BuildStore({
        blobs: childOpened.store.blobs,
        environment,
        sources: [staleOpened.store],
    });
    const localBuild = await staleOnly.put(
        await written({ ...SOURCES, "src/answer.ts": "export const answer = 43;\n" }, crypto),
    );
    const collectPaths = async (has: BuildPull["has"]) => {
        const paths: string[] = [];
        for await (const entry of staleOnly.closure(
            { kind: "manifest", digest: localBuild },
            { runtimes: ["bun"], has },
        )) {
            await drainBody(entry.body);
            paths.push(entry.path);
        }

        return paths;
    };
    const isLoadableStale = await staleOnly.isLoadable({ kind: "manifest", digest }, ["bun"]);
    const plainClosure = await collectPaths([]);
    const staleHasClosure = await collectPaths([{ kind: "manifest", digest }]);

    // verify a second source with the real bytes still answers findHeads and readers
    const withFallback = new BuildStore({
        blobs: childOpened.store.blobs,
        environment,
        sources: [staleOpened.store, goodOpened.store],
    });
    const fallbackHeads = await withFallback.findHeads([digest]);
    const fallbackReaders = await withFallback.readers([digest]);
    expect({
        isLoadableStale,
        staleHasClosure,
        fallbackHasHead: fallbackHeads.has(digest),
        fallbackManifest: fallbackReaders.get(digest)?.manifest,
    }).toEqual({
        isLoadableStale: false,
        staleHasClosure: plainClosure,
        fallbackHasHead: true,
        fallbackManifest: reader.manifest,
    });
});

test("open sourced builds in few storage reads", async () => {
    // write 20 builds into one pack in a source store
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    const sourceDirectory = await temporary(environment.files);
    const childDirectory = await temporary(environment.files);
    const digests: Digest[] = [];
    {
        await using opened = await openStore(sourceDirectory, environment);
        const readers: BuildReader[] = [];
        for (let index = 0; index < STRESS_BUILDS; index += 1) {
            const name = `sourced-${index}`;
            const reader = await written(
                { "bun/main.js": `export const value = ${index};\n` },
                crypto,
                bunOutputs({ "./main": [] }, ["./main"]),
                { name, version: "1.0.0", integrity: `sha512-${name}` },
            );
            digests.push(await reader.digest());
            readers.push(reader);
        }
        const entries = async function* () {
            for (const reader of readers) {
                for (const file of await reader.references()) {
                    const bytes = new Uint8Array(
                        await new Response(await reader.stream(file.path)).arrayBuffer(),
                    );
                    yield TarballEntry.of(
                        BuildObject.path({ kind: "file", digest: file.digest }),
                        bytes,
                    );
                }
            }
            for (const reader of readers) {
                yield TarballEntry.of(
                    BuildObject.path({ kind: "manifest", digest: await reader.digest() }),
                    reader.bytes,
                );
            }
        };
        await opened.store.write(entries(), BuildOrigin.machine);
    }

    // open a cold source with read counting and an empty child store reading through it
    const storage = await LocalBlobStorage.open(join(sourceDirectory, "files"), environment, {
        synchronous: "off",
    });
    const counted = countStorageReads(storage);
    const sourceDatabase = await connectBunSqlite(
        join(sourceDirectory, "store.db"),
        BuildStore.database,
        { environment },
    );
    await using childOpened = await openStore(childDirectory, environment);
    try {
        const source = new BuildStore({
            blobs: new BlobStore({
                storage: counted.storage,
                database: sourceDatabase,
                environment,
            }),
            environment,
        });
        const child = new BuildStore({
            blobs: childOpened.store.blobs,
            environment,
            sources: [source],
        });

        // open all 20 builds with their outputs and exports in one batched pass through the source
        const opened = await child.readers(digests, ["outputs", "exports"]);
        for (const reader of opened.values()) {
            await reader.outputs("bun");
            await reader.runFiles(["bun"]);
        }
        expect({ openedCount: opened.size, storageReads: counted.reads() }).toEqual({
            openedCount: STRESS_BUILDS,
            storageReads: 2,
        });
    } finally {
        await sourceDatabase.close();
    }
});

/** Consume every chunk of a tarball entry body. */
async function drainBody(body: AsyncIterable<Uint8Array>): Promise<number> {
    let total = 0;
    for await (const chunk of body) {
        total += chunk.byteLength;
    }

    return total;
}

/** Wrap a blob storage to count its slice reads without proxying private fields. */
function countStorageReads(storage: LocalBlobStorage) {
    let count = 0;

    return {
        reads: () => count,
        reset: () => {
            count = 0;
        },
        storage: {
            write: (bodies: Parameters<LocalBlobStorage["write"]>[0], lockedUntil: number | null) =>
                storage.write(bodies, lockedUntil),
            slice: (pack: string, offset: number, length: number) => {
                count += 1;

                return storage.slice(pack, offset, length);
            },
            delete: (pack: string) => storage.delete(pack),
            packs: () => storage.packs(),
            clean: () => storage.clean(),
        },
    };
}
