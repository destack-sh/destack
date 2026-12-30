import { testSimulation } from "@destack/test/world";
import { join } from "node:path";
import { expect, refusal, test } from "@destack/test";
import { Digest, present } from "@destack/schema";
import { BlobStore, gathered } from "@destack/db/database";
import { BLOB_TABLES, blobTable } from "@destack/db";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import type { FileHandle, FileSyncTarget, OpenOptions } from "@destack/environment";
import type { BlobPlacement } from "@destack/resource";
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

/** Store some bytes as one blob, answering its digest. */
async function written(store: LocalBlobStorage, body: AsyncIterable<Uint8Array>): Promise<Digest> {
    const {
        placements: [placement],
    } = await store.write([{ body }], null);

    return present(placement, "the written blob's placement").digest;
}

test("store bodies once by digest", async () => {
    // store two blobs, write one's bytes again and delete the other twice
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("blobs-");
    const store = await LocalBlobStorage.open(directory, world, SYNCED);
    const kept = await written(store, bytesOf("kept"));
    const dropped = await written(store, bytesOf("dropped"));
    const again = await written(store, bytesOf("kept"));
    await store.delete(dropped);
    await store.delete(dropped);

    // list the one kept file, with no temporary file left
    expect({
        again,
        listed: await Array.fromAsync(store.packs()),
        files: (await world.files.readDirectory(directory)).map((entry) => entry.name),
    }).toEqual({ again: kept, listed: [kept], files: [kept] });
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
    const digest = await written(
        store,
        (async function* () {
            yield bytes;
        })(),
    );

    // read a range starting mid-chunk and ending past the second chunk, and an empty one
    const chunks = await Array.fromAsync(store.slice(digest, 1000, 70_000));
    const empty = await Array.fromAsync(store.slice(digest, 1000, 0));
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
            [alone.digest, 0, 5],
        ],
        read: ["first", "second", "alone"],
        copied: ["second", "alone"],
        listed: [first.pack, alone.digest].toSorted(),
        left: [alone.digest],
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

    // place the large body under its digest, and each run of small bodies back to back in a pack
    const [small, big, other] = around.map((placement) => present(placement, "a placement"));
    const [first, second] = together.map((placement) => present(placement, "a placement"));
    expect({
        order: around.map((placement) => placement.size),
        isAlone: big?.pack === big?.digest,
        isSplit: small?.pack !== other?.pack,
        isShared: first?.pack === second?.pack && first?.pack !== first?.digest,
        offsets: [first?.offset, second?.offset],
    }).toEqual({
        order: [5, 1024 * 1024, 5],
        isAlone: true,
        isSplit: true,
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
