import { testSimulation } from "@destack/test/world";
import { SimulatedRandom } from "@destack/environment/simulation";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { expect, refusal, test } from "@destack/test";
import { Digest, nth, present } from "@destack/schema";
import { BlobUpload } from "@destack/db";
import { BlobStore, gathered } from "@destack/db/database";
import { BLOB_TABLES, blobTable } from "@destack/db";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import type { FileHandle, FileSyncTarget, OpenOptions } from "@destack/environment";
import type { BlobPlacement, BlobStorage } from "@destack/resource";
import { LocalBlobStorage } from "./store.ts";
import { exerciseBlobStorage } from "../../tests/scenario/store.ts";
import { CatalogueBucket } from "../catalogue/index.ts";
import { BucketBlobStorage } from "../blob/index.ts";

/** How long a test locks a pack: an hour. */
const LOCK_MILLISECONDS = 60 * 60_000;

/** The sync of a bucket's blobs: fully. */
const SYNCED = { synchronous: "full" } as const;

/** Yield text as one chunk of bytes. */
async function* bytesOf(content: string): AsyncIterable<Uint8Array> {
    yield new TextEncoder().encode(content);
}

/** Store some bytes as one blob, answering where they lie. */
async function written(
    store: LocalBlobStorage,
    body: AsyncIterable<Uint8Array>,
): Promise<BlobPlacement> {
    const {
        placements: [placement],
    } = await store.write([{ body }], null);

    return present(placement, "the written blob's placement");
}

test("store each body in a pack of its own", async () => {
    // store two blobs, write one's bytes again and delete the other twice
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("blobs-");
    const store = await LocalBlobStorage.open(directory, world, SYNCED);
    const kept = await written(store, bytesOf("kept"));
    const dropped = await written(store, bytesOf("dropped"));
    const again = await written(store, bytesOf("kept"));
    await store.delete(dropped.pack);
    await store.delete(dropped.pack);

    // list both files of the same digest, with no temporary file left
    const packs = [kept.pack, again.pack].toSorted();
    expect({
        isSame: kept.digest === again.digest,
        count: new Set(packs).size,
        listed: (await Array.fromAsync(store.packs())).toSorted(),
        files: (await world.files.readDirectory(directory)).map((entry) => entry.name).toSorted(),
    }).toEqual({ isSame: true, count: 2, listed: packs, files: packs });
});

test("store bytes again as their pack goes", async () => {
    // store in files and in a bucket
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("again-");
    await using bucket = await CatalogueBucket.open(join(directory, "bucket"), "space-test", world);
    const storages = [
        await LocalBlobStorage.open(join(directory, "files"), world, SYNCED),
        new BucketBlobStorage(bucket, "space-1/blobs/", world, { kind: "file" }),
    ];

    // collect an unused blob, storing its bytes again right before its pack is deleted
    const bytes = new TextEncoder().encode("again");
    const upload = await BlobUpload.bytes(bytes, world.crypto);
    const read = async (storage: BlobStorage) => {
        await using database = await connectBunSqlite(":memory:", BLOB_TABLES, {
            environment: world,
        });
        await database.migrate(BLOB_TABLES, { scope: "space-test" });
        const store: BlobStore = new BlobStore({
            storage: {
                write: (bodies, lockedUntil) => storage.write(bodies, lockedUntil),
                slice: (pack, offset, length) => storage.slice(pack, offset, length),
                packs: () => storage.packs(),
                clean: () => storage.clean(),
                delete: async (pack) => {
                    await store.put([upload]);
                    await storage.delete(pack);
                },
            },
            database,
            environment: world,
        });
        await store.put([upload]);
        await store.release([upload.digest]);
        await store.collect(0);

        return new TextDecoder().decode(await store.bytes(upload.digest));
    };

    // read the bytes of the later write from both
    const texts: string[] = [];
    for (const storage of storages) {
        texts.push(await read(storage));
    }
    expect(texts).toEqual(["again", "again"]);
});

test("leave a stored pack of the same key", async () => {
    // write to one directory from two storages that draw the same keys
    await using simulation = testSimulation();
    const { files, telemetry } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("drawn-");
    const open = () =>
        LocalBlobStorage.open(
            directory,
            { files, telemetry, random: new SimulatedRandom(1) },
            SYNCED,
        );
    const first = await written(await open(), bytesOf("first"));
    const store = await open();
    const second = await written(store, bytesOf("second"));

    // read both under keys of their own
    const read = async ({ pack, size }: BlobPlacement) =>
        new TextDecoder().decode(await gathered(store.slice(pack, 0, size)));
    expect({
        isSame: first.pack === second.pack,
        read: [await read(first), await read(second)],
        listed: (await Array.fromAsync(store.packs())).toSorted(),
    }).toEqual({
        isSame: false,
        read: ["first", "second"],
        listed: [first.pack, second.pack].toSorted(),
    });
});

test("write a blob to the device before its row", async () => {
    // record each sync and rename with the rows at that moment
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("order-");
    await using database = await connectBunSqlite(":memory:", BLOB_TABLES, { environment: world });
    await database.migrate(BLOB_TABLES, { scope: "space-test" });
    const steps: { readonly step: string; readonly rows: number }[] = [];
    const record = async (step: string) => {
        steps.push({ step, rows: (await database.select().from(blobTable)).length });
    };
    const files = new Proxy(world.files, {
        get: (target, name): unknown => {
            // record a flush of a directory
            if (name === "sync") {
                return async (path: string, to?: FileSyncTarget) => {
                    await record(`sync ${path === directory ? "directory" : path} to ${to}`);
                    await target.sync(path, to);
                };
            }
            // record a flush of an open file
            else if (name === "open") {
                return async (path: string, options: OpenOptions): Promise<FileHandle> => {
                    const file = await target.open(path, options);

                    return {
                        ...file,
                        sync: async (to) => {
                            await record(`sync file to ${to}`);
                            await file.sync(to);
                        },
                    };
                };
            }
            // record a file taking its name
            else if (name === "rename") {
                return async (from: string, to: string) => {
                    await record("rename file");
                    await target.rename(from, to);
                };
            }
            // pass on everything else
            else {
                return Reflect.get(target, name);
            }
        },
    });

    // write a blob through a store over that directory
    const environment = { ...world, files };
    const storage = await LocalBlobStorage.open(directory, environment, SYNCED);
    const store = new BlobStore({ storage, database, environment });
    await store.write(bytesOf("photo"));
    await record("end");

    expect(steps).toEqual([
        { step: "sync file to device", rows: 0 },
        { step: "rename file", rows: 0 },
        { step: "sync directory to device", rows: 0 },
        { step: "end", rows: 1 },
    ]);
});

test("read unaligned ranges", async () => {
    // keep a blob of two and a half read sizes
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const store = await LocalBlobStorage.open(
        await world.files.makeTemporaryDirectory("slice-"),
        world,
        SYNCED,
    );
    const bytes = new Uint8Array(160 * 1024).map((_, index) => index % 251);
    const { pack } = await written(
        store,
        (async function* () {
            yield bytes;
        })(),
    );

    // read a range starting mid-chunk and ending past the second chunk, and an empty one
    const chunks = await Array.fromAsync(store.slice(pack, 1000, 70_000));
    const empty = await Array.fromAsync(store.slice(pack, 1000, 0));
    const joined = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.length;
    }

    expect({
        sizes: chunks.map((chunk) => chunk.length),
        isExact: joined.every((byte, index) => byte === bytes[1000 + index]),
        empty: empty.length,
    }).toEqual({ sizes: [65_536, 4464], isExact: true, empty: 0 });
});

test("pack a write's bodies", async () => {
    // write two bodies
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const { files } = world;
    const directory = await files.makeTemporaryDirectory("packed-");
    const store = await LocalBlobStorage.open(join(directory, "blobs"), world, {
        synchronous: "full",
    });
    const { placements: packed } = await store.write(
        [{ body: bytesOf("first") }, { body: bytesOf("second") }],
        null,
    );
    const first = present(packed[0], "the first packed blob");
    const second = present(packed[1], "the second packed blob");
    const alone = present(
        (await store.write([{ body: bytesOf("alone") }], null)).placements[0],
        "the lone blob",
    );
    const placements = [first, second, alone];

    // read each blob's range
    const read = await Promise.all(
        placements.map(async ({ pack, offset, size }) => {
            const chunks = await Array.fromAsync(store.slice(pack, offset, size));

            return await new Blob(chunks.map((chunk) => new Uint8Array(chunk))).text();
        }),
    );
    await store.copy(second, join(directory, "second"));
    await store.copy(alone, join(directory, "alone"));

    // keep the two packs
    const listed = await Array.fromAsync(store.packs());
    await store.delete(first.pack);
    expect({
        placements: placements.map(({ pack, offset, size }) => [pack, offset, size]),
        read,
        copied: [
            await files.readTextFile(join(directory, "second")),
            await files.readTextFile(join(directory, "alone")),
        ],
        listed: listed.toSorted(),
        left: await Array.fromAsync(store.packs()),
    }).toEqual({
        placements: [
            [first.pack, 0, 5],
            [first.pack, 5, 6],
            [alone.pack, 0, 5],
        ],
        read: ["first", "second", "alone"],
        copied: ["second", "alone"],
        listed: [first.pack, alone.pack].toSorted(),
        left: [alone.pack],
    });
});

test("copy whole files and ranges", async () => {
    // write an empty body before two others in one pack, then one alone
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const { files } = world;
    const directory = await files.makeTemporaryDirectory("copied-");
    const store = await LocalBlobStorage.open(join(directory, "blobs"), world, SYNCED);
    const { placements: packed } = await store.write(
        ["", "first", "second"].map((text) => ({ body: bytesOf(text) })),
        null,
    );
    const { placements: alone } = await store.write([{ body: bytesOf("alone") }], null);

    // store a pack keyed by its digest, as an earlier engine did
    const digest = Digest.parse(createHash("sha256").update("earlier").digest("hex"));
    await files.writeTextFile(store.path(digest), "earlier");
    const earlier = { digest, pack: digest, offset: 0, size: "earlier".length };

    // copy each one, noting which files are cloned whole
    const cloned: string[] = [];
    const copyFile = files.copyFile.bind(files);
    Object.assign(files, {
        copyFile: async (source: string, target: string) => {
            cloned.push(basename(target));
            await copyFile(source, target);
        },
    });
    const names = ["empty", "first", "second", "alone", "earlier"];
    const copied: string[] = [];
    for (const [index, placement] of [...packed, ...alone, earlier].entries()) {
        const destination = join(directory, nth(names, index));
        await store.copy(placement, destination);
        copied.push(await files.readTextFile(destination));
    }

    expect({ copied, cloned }).toEqual({
        copied: ["", "first", "second", "alone", "earlier"],
        cloned: ["alone", "earlier"],
    });
});

test("store large bodies alone", async () => {
    // write one body of a mebibyte between two small ones, then two small ones
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("sized-");
    const store = await LocalBlobStorage.open(directory, world, SYNCED);
    const large = new Uint8Array(1024 * 1024).map((_, index) => index % 251);
    const { placements: around } = await store.write(
        [
            { body: bytesOf("small") },
            {
                body: (async function* () {
                    yield large;
                })(),
                size: large.byteLength,
            },
            { body: bytesOf("other") },
        ],
        null,
    );
    const { placements: together } = await store.write(
        [{ body: bytesOf("first") }, { body: bytesOf("second") }],
        null,
    );

    // place the large body alone, and each run of small bodies back to back in a pack
    const [first, second] = together.map((placement) => present(placement, "a placement"));
    expect({
        order: around.map((placement) => placement.size),
        packs: new Set(around.map((placement) => placement.pack)).size,
        isShared: first?.pack === second?.pack,
        offsets: [first?.offset, second?.offset],
    }).toEqual({
        order: [5, 1024 * 1024, 5],
        packs: 3,
        isShared: true,
        offsets: [0, 5],
    });
});

test("store under prefixes", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("store-");
    await using local = await CatalogueBucket.open(join(directory, "local"), "space-test", world);
    await exerciseBlobStorage(local, world);
});

test("lock packs below their class's prefix", async () => {
    // write a blob leased 395 days, as a flush five days late does, and one leased 20 days
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-classes-");
    await using bucket = await CatalogueBucket.open(join(directory, "local"), "space-test", world);
    const store = new BucketBlobStorage(bucket, "space-1/blobs/", world, {
        kind: "prefix",
        days: [30, 400],
    });
    const now = world.clock.now();
    const day = 86_400_000;
    const late = await store.write([{ body: bytesOf("late") }], now + 395 * day);
    const short = await store.write([{ body: bytesOf("short") }], now + 20 * day);
    const placed = [late, short].map((each) => present(each.placements[0], "a placement"));

    // place each below the shortest class locking past its lease, and refuse a lease past every class
    const read = async ({ pack, size }: BlobPlacement) =>
        new TextDecoder().decode(await gathered(store.slice(pack, 0, size)));
    expect({
        keys: (await bucket.list()).files.map((file) => file.key),
        locks: [late.lockedUntil, short.lockedUntil],
        read: await Promise.all(placed.map(read)),
        listed: await Array.fromAsync(store.packs()),
        refused: await refusal(store.write([{ body: bytesOf("long") }], now + 401 * day)),
    }).toEqual({
        keys: [
            `locked/30d/space-1/blobs/${placed[1]?.pack}`,
            `locked/400d/space-1/blobs/${placed[0]?.pack}`,
        ],
        locks: [now + 400 * day, now + 30 * day],
        read: ["late", "short"],
        listed: [],
        refused: [
            "BAD_REQUEST",
            "ARGUMENT_INVALID",
            `lock until '${new Date(now + 401 * day).toISOString()}' is invalid: past every lock class`,
        ],
    });
});

test("lock bucket packs until a moment", async () => {
    // write a blob locked for an hour into a bucket
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-locks-");
    await using bucket = await CatalogueBucket.open(join(directory, "local"), "space-test", world);
    const store = new BucketBlobStorage(bucket, "bucket-source/", world, { kind: "file" });
    const until = simulation.clock.now() + LOCK_MILLISECONDS;
    const {
        placements: [locked],
    } = await store.write([{ body: bytesOf("audit") }], until);
    const pack = present(locked, "the locked placement").pack;

    // refuse deleting the locked pack before its lock ends, then delete it after
    const refused = await refusal(store.delete(pack));
    await simulation.jump(until);
    await store.delete(pack);
    expect({ refused, packs: await Array.fromAsync(store.packs()) }).toEqual({
        refused: [
            "FORBIDDEN",
            "DELETION_DENIED",
            `pack '${pack}' is forbidden: locked until '${new Date(until).toISOString()}'`,
        ],
        packs: [],
    });
});

test("delete a leased pack in a bucket without locks", async () => {
    // write a blob leased for an hour
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-unlocked-");
    await using bucket = await CatalogueBucket.open(join(directory, "local"), "space-test", world);
    const store = new BucketBlobStorage(bucket, "bucket-source/", world, { kind: "none" });
    const until = simulation.clock.now() + LOCK_MILLISECONDS;
    const { placements, lockedUntil } = await store.write([{ body: bytesOf("audit") }], until);

    // delete its pack before the lease ends
    await store.delete(present(placements[0], "the leased placement").pack);
    expect({ lockedUntil, packs: await Array.fromAsync(store.packs()) }).toEqual({
        lockedUntil: until,
        packs: [],
    });
});
