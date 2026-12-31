import { TaskGroup } from "@destack/environment";
import { Simulation } from "@destack/environment/simulation";
import { blob, blobMap, blobs, json, text, integer } from "../table/column.ts";
import { defineTable, TABLE } from "../table/table.ts";
import { DATABASE_MANAGER, STAMP, STATE } from "../log/format.ts";
import { DatabaseHandle } from "../database/handle.ts";
import { declareState } from "../migration/state.ts";
import { sql } from "../sql/sql.ts";
import { eq } from "../sql/operator.ts";
import { TestDatabase } from "../test/index.ts";
import { MemoryBlobStorage } from "@destack/resource";
import { Digest, present, schema } from "@destack/schema";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import { BlobStore, BlobUpload, gathered } from "./store.ts";
import { BLOB_TABLES, blobPackTable, blobTable } from "./table.ts";
import { testSimulation } from "@destack/test/world";
import { asc } from "../sql/index.ts";
import { ControlLoop } from "../control/control.ts";
import { lock } from "../index.ts";

/** When every blob store test starts: 1 October 2026, UTC. */
const START = Date.UTC(2026, 9, 1);

/** How long the store leases a write: half an hour. */
const LEASE_MILLISECONDS = 30 * 60_000;

/** How long an unreferenced blob stays before deletion: BlobStore's hour of grace. */
const GRACE_MILLISECONDS = 60 * 60_000;

/** How long the log keeps a changed row: a week. */
const WEEK_MILLISECONDS = 7 * 24 * 60 * 60_000;

/** The cascade levels a test collects through, each waiting a grace. */
const CASCADE_LEVELS = 4;

/** A blob with its name. */
const Named = schema.object({
    /** The name, which may look like anything. */
    name: schema.string(),
    /** The blob, or those of its parts. */
    blob: schema.union([Digest, schema.array(Digest)]),
});

/** Attachments whose file and renditions are blobs of the partition. */
const attachment = defineTable("attachment", {
    /** The attachment. */
    id: text("id").primaryKey(),
    /** The file's blob. */
    file: blob("file").notNull(),
    /** The renditions' blobs, such as thumbnails. */
    renditions: blobs("renditions").notNull().default([]),
    /** The captions' blobs by language. */
    captions: blobMap("captions").notNull().default({}),
    /** The cover: a blob with its name. */
    cover: json("cover", Named, { blobs: "blob" }),
    /** The pages in order, several blobs with one name. */
    pages: json("pages", Named, { blobs: "blob" }),
    /** The icon: an emoji, or a blob with its name inside. */
    icon: json(
        "icon",
        schema.union([schema.object({ emoji: schema.string() }), schema.object({ file: Named })]),
        { blobs: "file.blob" },
    ),
});

/** Bundles of blobs, each record describing its bundle's own blob and going with it. */
const bundle = defineTable("bundle", {
    /** The bundle's blob. */
    digest: blob("digest", { onDelete: "cascade" }).primaryKey(),
});

/** The blobs each bundle lists: files, or other bundles. */
const member = defineTable("member", {
    /** The listing bundle, whose deletion takes the row. */
    bundle: blob("bundle", { onDelete: "cascade" }).primaryKey(),
    /** The listed blob, kept while the row lasts. */
    digest: blob("digest").primaryKey(),
});

/** Notes whose cover undo can restore for a week. */
const note = defineTable(
    "note",
    {
        /** The note. */
        id: text("id").primaryKey(),
        /** The folder the note lives in. */
        scope: text("scope").notNull(),
        /** The cover: a blob with its name. */
        cover: json("cover", Named, { blobs: "blob" }),
    },
    { log: {} },
);

/** Notes of a later release, which has no cover. */
const coverless = defineTable(
    "note",
    {
        /** The note. */
        id: text("id").primaryKey(),
        /** The folder the note lives in. */
        scope: text("scope").notNull(),
    },
    { log: {} },
);

/** Open a blob store over memory storage and a test database with attachments and bundles. */
async function openBlobs(options: { readonly graceMilliseconds?: number } = {}) {
    const simulation = testSimulation({ seed: 1, start: START });
    const environment = simulation.environment("bucket");
    const opened = await TestDatabase.create(
        [attachment, note, bundle, member, lock, ...BLOB_TABLES],
        {
            environment,
            isMigrated: true,
        },
    );
    onTestFinished(() => opened.close());
    const storage = new MemoryBlobStorage(environment.crypto);
    const store = new BlobStore({
        storage,
        database: opened.database,
        environment,
        ...(options.graceMilliseconds === undefined
            ? {}
            : { graceMilliseconds: options.graceMilliseconds }),
    });

    return { simulation, environment, store, storage, database: opened.database };
}

/** Memory storage recording the length of each pack read. */
class RecordingStorage extends MemoryBlobStorage {
    /** The lengths of the pack reads so far. */
    readonly sliced: number[] = [];

    /** Read a range of a pack, recording its length. */
    override slice(pack: string, offset: number, length: number): AsyncIterable<Uint8Array> {
        this.sliced.push(length);

        return super.slice(pack, offset, length);
    }
}

/** Collect until settled, each pass a grace after the last, as each cascade level waits one. */
async function settle(simulation: Simulation, store: BlobStore): Promise<void> {
    for (let level = 0; level < CASCADE_LEVELS; level++) {
        await store.collect();
        await simulation.jump(simulation.clock.now() + GRACE_MILLISECONDS);
    }
    await store.collect();
}

/** Run a store's controller deleting ended locks until the test ends. */
function collectingPacks(store: BlobStore): void {
    // run the pack controller alone, leaving leases to the test's collections
    const controllers = store
        .controllers()
        .filter((controller) => controller.name === "destack.blob.pack");
    const tasks = new TaskGroup();
    tasks.run((signal) =>
        new ControlLoop(store.database, [{ controllers, projections: [], cursors: [] }]).run(
            signal,
        ),
    );
    onTestFinished(async () => {
        await tasks.close();
    });
}

/** Put some text as a blob of a store, answering its digest. */
async function put(store: BlobStore, content: string, crypto: Parameters<typeof Digest.of>[1]) {
    const bytes = new TextEncoder().encode(content);
    const digest = await Digest.of(bytes, crypto);
    await store.put([
        {
            digest,
            size: bytes.byteLength,
            open: async () =>
                (async function* () {
                    yield bytes;
                })(),
        },
    ]);

    return digest;
}

test("read empty blobs without packs", async () => {
    // put an empty blob and a non-empty one, recording each pack read
    const { environment, database } = await openBlobs();
    const recording = new RecordingStorage(environment.crypto);
    const store = new BlobStore({ storage: recording, database, environment });
    const empty = await put(store, "", environment.crypto);
    const full = await put(store, "notes", environment.crypto);

    // read both whole, then the empty one in a batch
    const decoder = new TextDecoder();
    const read = [
        decoder.decode(await store.bytes(empty)),
        decoder.decode(await store.bytes(full)),
    ];
    const batched: string[] = [];
    for await (const entry of store.batch([empty])) {
        batched.push(decoder.decode(await gathered(entry.body)));
    }

    // answer the empty blob without a pack read both ways, and read the other's five bytes
    expect({ read, batched, sliced: recording.sliced }).toEqual({
        read: ["", "notes"],
        batched: [""],
        sliced: [5],
    });
});

test("read scattered blobs a window ahead", async () => {
    // put 601 blobs of 20 KiB in one pack, more bytes than a batch reads ahead
    const { environment, database } = await openBlobs();
    const storage = new RecordingStorage(environment.crypto);
    const store = new BlobStore({ storage, database, environment });
    const uploads = await Promise.all(
        Array.from({ length: 601 }, (_, index) =>
            BlobUpload.bytes(
                new Uint8Array(new Uint32Array(5120).fill(index).buffer),
                environment.crypto,
            ),
        ),
    );
    await store.put(uploads);

    // read every third in turn, as an archive by path reads them, and one of them again
    const order = [...Array.from({ length: 601 }, (_, index) => (index * 3) % 601), 0];
    const asked = order.map((index) => present(uploads[index], "an uploaded blob").digest);
    const read: Digest[] = [];
    const passed: Record<number, number> = {};
    for await (const { body } of store.batch(asked)) {
        read.push(await Digest.of(await gathered(body), environment.crypto));
        passed[storage.sliced.length] = (passed[storage.sliced.length] ?? 0) + 1;
    }

    // read the 409 blobs that fit 8 MiB at once, then the first blob and the rest, far from it
    expect({ read, passed, sliced: storage.sliced }).toEqual({
        read: asked,
        passed: { 1: 409, 3: 193 },
        sliced: [12_308_480, 20_480, 11_755_520],
    });
});

test("write a stored JSON value without a pack write", async () => {
    // write one value twice, counting the storage's writes
    const { environment, database } = await openBlobs();
    const storage = new MemoryBlobStorage(environment.crypto);
    const writes: number[] = [];
    const write = storage.write.bind(storage);
    storage.write = (bodies, lockedUntil) => {
        writes.push(bodies.length);

        return write(bodies, lockedUntil);
    };
    const store = new BlobStore({ storage, database, environment });
    const value = { tables: ["note"], replicated: true };
    const digests = [await store.writeJson(value), await store.writeJson(value)];

    // write its pack once, leasing the stored blob the second time
    const upload = await BlobUpload.json(value, environment.crypto);
    expect({ digests, writes }).toEqual({ digests: [upload.digest, upload.digest], writes: [1] });
});

test("retain referenced or leased blobs", async () => {
    // put a referenced blob and an unreferenced one
    const { simulation, environment, store, database } = await openBlobs();
    const kept = await put(store, "kept", environment.crypto);
    const dropped = await put(store, "dropped", environment.crypto);
    await database.transaction(async (transaction) => {
        await transaction.insert(attachment).values({ id: "a", file: kept });
    });

    // collect within the leases, after them, past the unreferenced blob's grace, and after the row's deletion retires its blob
    const within = await store.collect();
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    const after = await store.collect();
    const graced = await store.missing([kept, dropped]);
    await settle(simulation, store);
    const remaining = [...(await store.missing([kept, dropped]))];
    await database.transaction(async (transaction) => {
        await transaction.delete(attachment).where(eq(attachment.id, "a"));
    });
    await settle(simulation, store);
    const retired = await store.collect();
    expect({
        within: within === undefined ? undefined : within - START,
        after: after === undefined ? undefined : after - START,
        graced,
        missing: remaining,
        retired,
        left: [...(await store.missing([kept, dropped]))],
    }).toEqual({
        within: LEASE_MILLISECONDS,
        after: LEASE_MILLISECONDS + GRACE_MILLISECONDS,
        graced: [],
        missing: [dropped],
        retired: undefined,
        left: [kept, dropped],
    });
});

test("retain blobs of undeclared tables and columns", async () => {
    // attach one blob to a file, one to a cover, and one to a bundle that goes with it
    const simulation = testSimulation({ seed: 1, start: START });
    const environment = simulation.environment("bucket");
    const opened = await TestDatabase.create([], { environment, storage: "file" });
    onTestFinished(() => opened.close());
    const storage = new MemoryBlobStorage(environment.crypto);
    const { database } = opened;
    await database.migrate([attachment, note, bundle, ...BLOB_TABLES], { scope: "test" });
    const store = new BlobStore({ storage, database, environment });
    const file = await put(store, "file", environment.crypto);
    const cover = await put(store, "cover", environment.crypto);
    const bundled = await put(store, "bundled", environment.crypto);
    await database.transaction(async (transaction) => {
        await transaction.insert(attachment).values({ id: "a", file });
        await transaction.insert(bundle).values({ digest: bundled });
        await transaction
            .insert(note)
            .values({ id: "b", scope: "c", cover: { name: "d", blob: cover } });
    });

    // open it with a release without the attachments, the bundles and the cover
    const later = [coverless, ...BLOB_TABLES];
    const reopened = await opened.connect(later);
    const desired = [declareState(later, database.dialect)];
    const plan = await DatabaseHandle.plan(reopened, desired, DATABASE_MANAGER);
    await reopened.apply(plan, DATABASE_MANAGER, "test");
    const kept = new BlobStore({ storage, database: reopened, environment });
    await simulation.sleep(LEASE_MILLISECONDS);
    await kept.collect(0);

    // expect the attached ones alone
    expect({
        listed: (await kept.list()).toSorted(),
        missing: await kept.missing([file, cover, bundled]),
        bundles: await database.select().from(bundle),
    }).toEqual({
        listed: [file, cover].toSorted(),
        missing: [bundled],
        bundles: [],
    });
});

test("refuse to collect without recorded blob columns", async () => {
    // attach a blob, and forget the blob columns, as an engine without them applied the tables
    const simulation = testSimulation({ seed: 1, start: START });
    const environment = simulation.environment("bucket");
    const opened = await TestDatabase.create([], { environment, storage: "file" });
    onTestFinished(() => opened.close());
    const storage = new MemoryBlobStorage(environment.crypto);
    const { database } = opened;
    const app = { states: [], manager: "app", scope: "test" };
    await database.migrate(BLOB_TABLES, { scope: "test" });
    await database.migrate([attachment], app);
    const file = await put(
        new BlobStore({ storage, database, environment }),
        "file",
        environment.crypto,
    );
    await database.insert(attachment).values({ id: "a", file });
    await database.run(sql`UPDATE ${sql.relation(STATE)} SET blobs = NULL`);
    await database.run(sql`DELETE FROM ${sql.relation(STAMP)}`);

    // apply every table but the attachments, which the connection does not declare
    const reopened = await opened.connect(BLOB_TABLES);
    await reopened.migrate(BLOB_TABLES, { scope: "test" });
    const store = new BlobStore({ storage, database: reopened, environment });
    await simulation.sleep(LEASE_MILLISECONDS);
    const refused = await refusal(store.collect(0));
    const missing = await store.missing([file]);

    // apply the attachments too, which allows a collection
    await reopened.migrate([attachment], app);
    await store.collect(0);
    expect({ refused, missing, later: await store.missing([file]) }).toEqual({
        refused: [
            "INTERNAL_SERVER_ERROR",
            "MIGRATION_BROKEN",
            `cannot read the referenced blobs: the blob columns of table '${attachment[TABLE].sqlName}' are not recorded`,
        ],
        missing: [],
        later: [],
    });
});

test("retain packs while referenced", async () => {
    // put two blobs in one pack
    const { simulation, environment, store, storage, database } = await openBlobs();
    const upload = async (content: string) => ({
        digest: await Digest.of(new TextEncoder().encode(content), environment.crypto),
        size: new TextEncoder().encode(content).byteLength,
        open: async () =>
            (async function* () {
                yield new TextEncoder().encode(content);
            })(),
    });
    const [kept, dropped] = await Promise.all([upload("kept"), upload("dropped")]);
    await store.put([kept, dropped]);
    await database.transaction(async (transaction) => {
        await transaction.insert(attachment).values({ id: "a", file: kept.digest });
    });

    // collect past the leases and graces
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await settle(simulation, store);
    const shared = {
        packs: storage.size,
        missing: await store.missing([kept.digest, dropped.digest]),
        kept: new TextDecoder().decode(await store.bytes(kept.digest)),
    };
    await database.transaction(async (transaction) => {
        await transaction.delete(attachment).where(eq(attachment.id, "a"));
    });
    await settle(simulation, store);

    expect({ shared, packs: storage.size }).toEqual({
        shared: { packs: 1, missing: [dropped.digest], kept: "kept" },
        packs: 0,
    });
});

test("delete packs after their rows", async () => {
    // put an unreferenced blob, and read what the store finds as each pack goes
    const { simulation, environment, store, storage } = await openBlobs();
    const digest = await put(store, "gone", environment.crypto);
    const found: Digest[][] = [];
    const remove = storage.delete.bind(storage);
    storage.delete = async (pack) => {
        found.push(await store.missing([digest]));
        await remove(pack);
    };

    // collect past the lease and the grace
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await settle(simulation, store);

    // find the row gone before its pack
    expect({ found, packs: storage.size }).toEqual({ found: [[digest]], packs: 0 });
});

test("lock blobs under a locked lease", async () => {
    // put a blob unlocked, then it and another under a lease locked for two hours
    const { simulation, environment, store, storage, database } = await openBlobs();
    collectingPacks(store);
    const upload = (content: string) =>
        BlobUpload.bytes(new TextEncoder().encode(content), environment.crypto);
    const [shared, audit] = await Promise.all([upload("shared"), upload("audit")]);
    await store.put([shared]);
    const until = simulation.clock.now() + 2 * GRACE_MILLISECONDS;
    await store.put([shared, audit], { until, isLocked: true });
    const placed = await store.placements([shared.digest, audit.digest]);
    const locked = await Array.fromAsync(storage.packs());

    // lease again under a shorter lock, then move it into a fresh pack under a longer one
    await store.put([shared], { until: until - GRACE_MILLISECONDS, isLocked: true });
    const shorter = await Array.fromAsync(storage.packs());
    const longer = until + GRACE_MILLISECONDS;
    await store.put([shared], { until: longer, isLocked: true });

    // collect just before the first lock ends, then past both once the controller deletes the ended locks
    await simulation.jump(until - 1);
    await store.collect();
    const kept = await stateOf(database, storage);
    await simulation.jump(longer);
    await settle(simulation, store);
    await simulation.until(async () => (await stateOf(database, storage)).stored.length === 0);
    expect({
        packs: placed.map(({ pack }) => pack),
        locked: locked.toSorted(),
        shorter: shorter.toSorted(),
        kept,
        left: await stateOf(database, storage),
    }).toEqual({
        packs: ["pack-2", "pack-2"],
        locked: ["pack-1", "pack-2"],
        shorter: ["pack-1", "pack-2"],
        kept: {
            stored: ["pack-2", "pack-3"],
            blobs: [
                { digest: audit.digest, pack: "pack-2" },
                { digest: shared.digest, pack: "pack-3" },
            ].toSorted((first, second) => first.digest.localeCompare(second.digest)),
            locks: [
                { pack: "pack-2", until },
                { pack: "pack-3", until: longer },
            ],
        },
        left: { stored: [], blobs: [], locks: [] },
    });
});

test("keep retired blobs and moved packs for a custom grace window", async () => {
    // open a blob store with a 25-hour grace window matching snapshot retention
    const graceMilliseconds = 25 * GRACE_MILLISECONDS;
    const { simulation, environment, store, storage, database } = await openBlobs({
        graceMilliseconds,
    });
    collectingPacks(store);

    // upload a blob unlocked, then move it into a locked pack so the old pack is left behind
    const upload = await BlobUpload.bytes(new TextEncoder().encode("moved"), environment.crypto);
    await store.put([upload]);
    const lockedUntil = simulation.clock.now() + GRACE_MILLISECONDS;
    await store.put([upload], { until: lockedUntil, isLocked: true });

    // jump past the 1-hour lock: the moved-from pack stays until the 25-hour grace expires
    await simulation.jump(lockedUntil + 1_000);
    await store.collect();
    const duringGrace = (await Array.fromAsync(storage.packs())).toSorted();

    // jump past the full custom grace window: both moved-from and locked packs are collected
    await simulation.jump(simulation.clock.now() + graceMilliseconds + 1_000);
    await settle(simulation, store);
    await simulation.until(async () => (await stateOf(database, storage)).stored.length === 0);

    expect({ duringGrace, afterGrace: await stateOf(database, storage) }).toEqual({
        duringGrace: ["pack-1", "pack-2"],
        afterGrace: { stored: [], blobs: [], locks: [] },
    });
});

test("keep a locked pack a move emptied until its lock ends", async () => {
    // lock a blob for an hour, then move it into a pack locked for two
    const { simulation, environment, store, storage, database } = await openBlobs();
    collectingPacks(store);
    const audit = await BlobUpload.bytes(new TextEncoder().encode("audit"), environment.crypto);
    const until = simulation.clock.now() + GRACE_MILLISECONDS;
    const longer = until + GRACE_MILLISECONDS;
    await store.put([audit], { until, isLocked: true });
    await store.put([audit], { until: longer, isLocked: true });

    // collect just before the emptied pack's lock ends, then wait for the controller to delete it as it ends
    await simulation.jump(until - 1);
    await store.collect();
    const kept = await stateOf(database, storage);
    await simulation.jump(until);
    await simulation.until(async () => (await stateOf(database, storage)).locks.length === 1);
    expect({ kept, unlocked: await stateOf(database, storage) }).toEqual({
        kept: {
            stored: ["pack-1", "pack-2"],
            blobs: [{ digest: audit.digest, pack: "pack-2" }],
            locks: [
                { pack: "pack-1", until },
                { pack: "pack-2", until: longer },
            ],
        },
        unlocked: {
            stored: ["pack-2"],
            blobs: [{ digest: audit.digest, pack: "pack-2" }],
            locks: [{ pack: "pack-2", until: longer }],
        },
    });
});

test("clear blobs and leave locked packs", async () => {
    // put a blob unlocked and another under a lease locked for an hour
    const { simulation, environment, store, storage, database } = await openBlobs();
    const upload = (content: string) =>
        BlobUpload.bytes(new TextEncoder().encode(content), environment.crypto);
    const [open, audit] = await Promise.all([upload("open"), upload("audit")]);
    await store.put([open]);
    const until = simulation.clock.now() + GRACE_MILLISECONDS;
    await store.put([audit], { until, isLocked: true });
    const [locked] = await store.placements([audit.digest]);

    // clear the store, leaving only the locked pack with its row
    await store.clear();
    const pack = present(locked, "the locked placement").pack;
    expect(await stateOf(database, storage)).toEqual({
        stored: [pack],
        blobs: [],
        locks: [{ pack, until }],
    });
});

/** Read the stored packs, the blob rows by digest, and the pack locks. */
async function stateOf(
    database: Awaited<ReturnType<typeof openBlobs>>["database"],
    storage: MemoryBlobStorage,
) {
    return {
        stored: (await Array.fromAsync(storage.packs())).toSorted(),
        blobs: await database
            .select({ digest: blobTable.digest, pack: blobTable.pack })
            .from(blobTable)
            .orderBy(asc(blobTable.digest)),
        locks: await database
            .select({ pack: blobPackTable.pack, until: blobPackTable.until })
            .from(blobPackTable)
            .orderBy(asc(blobPackTable.pack)),
    };
}

test("rescue releasing blobs by lease", async () => {
    // let a blob go with its row, then lease it again for a new row before collecting
    const { simulation, environment, store, database } = await openBlobs();
    const digest = await put(store, "shared", environment.crypto);
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await database.transaction(async (transaction) => {
        await transaction.insert(attachment).values({ id: "a", file: digest });
    });
    await database.transaction(async (transaction) => {
        await transaction.delete(attachment).where(eq(attachment.id, "a"));
    });
    await store.put([
        { digest, size: 6, open: () => Promise.reject(new TypeError("the blob is stored")) },
    ]);
    await database.transaction(async (transaction) => {
        await transaction.insert(attachment).values({ id: "b", file: digest });
    });

    // keep it through a collection and past the new lease
    await settle(simulation, store);
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await settle(simulation, store);
    expect(await store.missing([digest])).toEqual([]);
});

test("retain JSON array blobs", async () => {
    // list two renditions on a row, past their writes' leases
    const { simulation, environment, store, database } = await openBlobs();
    const file = await put(store, "file", environment.crypto);
    const small = await put(store, "small", environment.crypto);
    const large = await put(store, "large", environment.crypto);
    await database.transaction(async (transaction) => {
        await transaction.insert(attachment).values({ id: "c", file, renditions: [small, large] });
    });
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await settle(simulation, store);
    const kept = [...(await store.missing([file, small, large]))];

    // drop the large rendition from the row, and collect
    await database.transaction(async (transaction) => {
        await transaction
            .update(attachment)
            .set({ renditions: [small] })
            .where(eq(attachment.id, "c"));
    });
    await settle(simulation, store);
    expect({ kept, missing: [...(await store.missing([file, small, large]))] }).toEqual({
        kept: [],
        missing: [large],
    });
});

test("retain JSON object blobs", async () => {
    // put a cover and two pages on a row, named like other blobs, past their writes' leases
    const { simulation, environment, store, database } = await openBlobs();
    const [file, cover, first, second, icon] = await Promise.all(
        ["file", "cover", "first", "second", "icon"].map((each) =>
            put(store, each, environment.crypto),
        ),
    );
    if (
        file === undefined ||
        cover === undefined ||
        first === undefined ||
        second === undefined ||
        icon === undefined
    ) {
        throw new TypeError("a blob was not stored");
    }
    await database.transaction(async (transaction) => {
        await transaction.insert(attachment).values({
            id: "c",
            file,
            cover: { name: "cover.png", blob: cover },
            icon: { file: { name: "icon.png", blob: icon } },
            pages: { name: "pages", blob: [first, second, file] },
        });
    });
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await settle(simulation, store);
    const all = [file, cover, first, second, icon];
    const kept = [...(await store.missing(all))];
    const listed = (await store.list()).toSorted();

    // drop the cover and the first page, whose digest stays as the pages' name
    await database.transaction(async (transaction) => {
        await transaction
            .update(attachment)
            .set({ cover: null, icon: { emoji: "🐢" }, pages: { name: first, blob: [second] } })
            .where(eq(attachment.id, "c"));
    });
    await settle(simulation, store);

    expect({ kept, listed, missing: [...(await store.missing(all))] }).toEqual({
        kept: [],
        listed: all.toSorted(),
        missing: [cover, first, icon],
    });
});

test("retain logged blobs for a week", async () => {
    // put a cover on a note, and take it off again past its write's lease
    const { simulation, environment, store, database } = await openBlobs();
    const [kept, lost] = [
        await put(store, "kept", environment.crypto),
        await put(store, "lost", environment.crypto),
    ];
    const covered = { id: "a", scope: "inbox", cover: { name: "a.png", blob: kept } };
    const bare = { ...covered, cover: null };
    const other = { id: "b", scope: "inbox", cover: { name: "b.png", blob: lost } };
    const write = (before: typeof covered | typeof bare | null, after: typeof before) =>
        database.commit((transaction) => transaction.write({ table: note, before, after }));
    await write(null, covered);
    await write(null, other);
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await write(covered, bare);
    await write(other, null);

    // collect for hours, restore one within the week, and collect past it
    await settle(simulation, store);
    const within = [...(await store.missing([kept, lost]))];
    await write(bare, covered);
    await simulation.jump(simulation.clock.now() + WEEK_MILLISECONDS);
    await settle(simulation, store);

    expect({ within, after: [...(await store.missing([kept, lost]))] }).toEqual({
        within: [],
        after: [lost],
    });
});

test("retain map column blobs", async () => {
    // list two captions on a row, past their writes' leases
    const { simulation, environment, store, database } = await openBlobs();
    const file = await put(store, "file", environment.crypto);
    const english = await put(store, "english", environment.crypto);
    const german = await put(store, "german", environment.crypto);
    await database.transaction(async (transaction) => {
        await transaction
            .insert(attachment)
            .values({ id: "c", file, captions: { en: english, de: german } });
    });
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await settle(simulation, store);
    const kept = [...(await store.missing([file, english, german]))];

    // drop the German caption from the row, and collect
    await database.transaction(async (transaction) => {
        await transaction
            .update(attachment)
            .set({ captions: { en: english } })
            .where(eq(attachment.id, "c"));
    });
    await settle(simulation, store);
    expect({ kept, missing: [...(await store.missing([file, english, german]))] }).toEqual({
        kept: [],
        missing: [german],
    });
});

test("collect bundles level by level", async () => {
    // record an outer bundle listing a file and an inner bundle, which lists itself and a file an attachment shares
    const { simulation, environment, store, database } = await openBlobs();
    const [outer, inner, own, shared] = [
        await put(store, "outer", environment.crypto),
        await put(store, "inner", environment.crypto),
        await put(store, "own", environment.crypto),
        await put(store, "shared", environment.crypto),
    ];
    await database.transaction(async (transaction) => {
        await transaction.insert(bundle).values([{ digest: outer }, { digest: inner }]);
        await transaction.insert(member).values([
            { bundle: outer, digest: own },
            { bundle: outer, digest: inner },
            { bundle: inner, digest: shared },
            { bundle: inner, digest: inner },
        ]);
        await transaction.insert(attachment).values({ id: "a", file: shared });
    });

    // collect past the leases, where only the attachment and the bundles' own leases kept anything
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await settle(simulation, store);
    const digests = [outer, inner, own, shared];
    expect({
        missing: await store.missing(digests),
        bundles: await database.select().from(bundle),
        members: await database.select().from(member),
    }).toEqual({ missing: [outer, inner, own], bundles: [], members: [] });
});

/** Documents whose body, renditions and expiring archive are blobs of the partition. */
const document = defineTable(
    "content_document",
    {
        /** The document. */
        id: text("id").primaryKey(),
        /** The folder the document lives in. */
        scope: text("scope").notNull(),
        /** The body's blob. */
        body: blob("body").notNull(),
        /** The renditions' blobs. */
        renditions: blobs("renditions").notNull(),
        /** The archive's blob, kept while the document is unexpired. */
        archive: blob("archive", { while: { expiredAt: { isNull: true } } }),
        /** When the document expired, absent while live. */
        expiredAt: integer("expired_at"),
    },
    { log: {} },
);

/** A digest of one repeated hex character, as a test stands for a blob. */
function digestOf(character: string): Digest {
    return Digest.parse(character.repeat(64));
}

test("retire released blobs", async () => {
    // keep a document with a body, two renditions and an archive
    const storage = await TestDatabase.create([document, ...BLOB_TABLES], {
        environment: testSimulation().environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const live = {
        id: "a",
        scope: "inbox",
        body: digestOf("1"),
        renditions: [digestOf("2"), digestOf("3")],
        archive: digestOf("4"),
        expiredAt: null,
    };
    await database.insert(blobTable).values(
        ["1", "2", "3", "4", "5"].map((each) => ({
            digest: digestOf(each),
            pack: digestOf(each),
            offset: 0,
            size: 1,
            leasedUntil: 0,
            isRetired: false,
        })),
    );
    const retired = async () => {
        const rows = await database
            .select({ digest: blobTable.digest })
            .from(blobTable)
            .where(eq(blobTable.isRetired, true))
            .orderBy(asc(blobTable.digest));
        await database.update(blobTable).set({ isRetired: false });

        return rows;
    };
    await database.commit((transaction) =>
        transaction.write({ table: document, before: null, after: live }),
    );
    const created = await retired();

    // replace the body and drop a rendition, then expire it, then delete it
    const edited = { ...live, body: digestOf("5"), renditions: [digestOf("2")] };
    await database.commit((transaction) =>
        transaction.write({ table: document, before: live, after: edited }),
    );
    const replaced = await retired();
    const expired = { ...edited, expiredAt: 1 };
    await database.commit((transaction) =>
        transaction.write({ table: document, before: edited, after: expired }),
    );
    const flipped = await retired();
    await database.commit((transaction) =>
        transaction.write({ table: document, before: expired, after: null }),
    );
    const deleted = await retired();
    // refuse a raw deletion outside a transaction, which could lose its retirements
    const refused = await refusal(() => database.delete(document).execute());

    // retire what a collection then checks for references, kept ones included
    expect({ created, replaced, flipped, deleted, refused }).toEqual({
        created: [],
        replaced: [digestOf("1"), digestOf("2"), digestOf("3"), digestOf("4")].map((digest) => ({
            digest,
        })),
        flipped: [{ digest: digestOf("4") }],
        deleted: [digestOf("2"), digestOf("4"), digestOf("5")].map((digest) => ({ digest })),
        refused: [
            "BAD_REQUEST",
            "QUERY_INVALID",
            "'delete' of 'content_document' is invalid: lets blobs go, so it runs in a transaction",
        ],
    });
});

test("close read-ahead bodies when a write fails", async () => {
    // refuse the second blob in storage while later blobs are already open in the window
    const { environment, storage, store } = await openBlobs();
    storage.write = async (entries) => {
        for (const [index, entry] of entries.entries()) {
            if (index === 1) {
                throw new Error("storage refused the second blob");
            }
            for await (const chunk of entry.body) {
                void chunk;
            }
        }

        return { placements: [], lockedUntil: null };
    };
    const active = new Set<string>();
    const closed = new Set<string>();
    const uploads = await Promise.all(
        ["first", "second", "third", "fourth"].map(async (label) => {
            const bytes = new TextEncoder().encode(label);
            const digest = await Digest.of(bytes, environment.crypto);

            return {
                digest,
                size: bytes.byteLength,
                open: async (): Promise<AsyncIterable<Uint8Array>> => {
                    active.add(label);

                    return {
                        [Symbol.asyncIterator]() {
                            let isDone = false;

                            return {
                                next: async () => {
                                    if (isDone) {
                                        closed.add(label);

                                        return { done: true, value: undefined };
                                    }
                                    isDone = true;

                                    return { done: false, value: bytes };
                                },
                                return: async () => {
                                    closed.add(label);

                                    return { done: true, value: undefined };
                                },
                            };
                        },
                    };
                },
            };
        }),
    );

    // expect the write to fail and every opened body to end
    const failure = await store
        .put(uploads)
        .then(() => undefined)
        .catch((error: unknown) => (error instanceof Error ? error.message : String(error)));

    expect({
        failure,
        active: [...active].toSorted(),
        closed: [...closed].toSorted(),
    }).toEqual({
        failure: "storage refused the second blob",
        active: ["first", "fourth", "second", "third"],
        closed: ["first", "fourth", "second", "third"],
    });
});
