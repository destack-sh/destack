import { Database } from "bun:sqlite";
import { join } from "node:path";
import { BucketError, MemoryBucket } from "@destack/bucket";
import { BucketBlobStorage } from "@destack/bucket/blob";
import { CatalogueBucket } from "@destack/bucket/catalogue";
import { defineDatabase, defineTable, integer, text } from "@destack/db";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { Simulation } from "@destack/environment/simulation";
import { schema } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { testSimulationOptions } from "@destack/test/world";
import {
    ARCHIVE_INTERVAL_MILLISECONDS,
    ARCHIVE_LEASE_MILLISECONDS,
    ARCHIVE_RETENTION_MILLISECONDS,
    checkpointDatabase,
    DELETED_RETENTION_MILLISECONDS,
    packSegments,
    SpaceArchive,
    type SpaceArchiveEntry,
    type SpaceArchiveIndex,
    SpaceArchiveStore,
    SpaceSource,
    unpackSegments,
} from "./archive/index.ts";
import { SpaceDatabase, spacePosition } from "./database.ts";

/** Space identifier used by the copy simulation tests. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000099");

/** Simple logged test table stored inside main.sqlite alongside `space_position`. */
const noteTable = defineTable(
    "note",
    {
        id: text("id").primaryKey(),
        body: text("body").notNull(),
        attachment: text("attachment"),
    },
    { log: {} },
);

/** Unlogged metadata table written outside `destack_log` to verify unlogged commit tracking. */
const metaTable = defineTable("meta", {
    key: text("key").primaryKey(),
    value: integer("value").notNull(),
});

/** Minimal space main database schema for real SQLite + SpaceCopy tests. */
const testMainDb = defineDatabase({
    name: "main",
    tables: [spacePosition, noteTable, metaTable],
});

/** Expected refusal message when both universe and bucket are unreachable past 15 s. */
const CUT_OFF_MESSAGE = `space '${SPACE_ID}' is unavailable: cut off from universe and bucket`;

/** Bucket wrapper that injects cut-offs, failed puts, lost answers, and mid-upload hooks. */
class FaultBucket extends MemoryBucket {
    /** Whether all bucket calls fail as unreachable. */
    isCutOff = false;
    /** Fail the next segment `.seg.zst` upload before writing. */
    shouldFailNextSegment = false;
    /** Fail the next base `.zst` upload before writing. */
    shouldFailNextBase = false;
    /** Execute the next `index.json` put, then throw as if the HTTP answer was lost. */
    shouldDropNextIndexAnswer = false;
    /** Optional hook invoked once during the next `put` to inject concurrent writes. */
    onNextPut: (() => Promise<void>) | undefined;

    /** Check cut-off before reading. */
    override async get(...arguments_: Parameters<MemoryBucket["get"]>) {
        if (this.isCutOff) {
            throw BucketError.of("BUCKET_UNAVAILABLE", "bucket 'region' is unavailable: cut off");
        }

        return await super.get(...arguments_);
    }

    /** Check cut-off before heading. */
    override async head(...arguments_: Parameters<MemoryBucket["head"]>) {
        if (this.isCutOff) {
            throw BucketError.of("BUCKET_UNAVAILABLE", "bucket 'region' is unavailable: cut off");
        }

        return await super.head(...arguments_);
    }

    /** Check cut-off before listing. */
    override async list(...arguments_: Parameters<MemoryBucket["list"]>) {
        if (this.isCutOff) {
            throw BucketError.of("BUCKET_UNAVAILABLE", "bucket 'region' is unavailable: cut off");
        }

        return await super.list(...arguments_);
    }

    /** Inject segment failure, mid-upload writes, or lost index answers. */
    override async put(...arguments_: Parameters<MemoryBucket["put"]>) {
        if (this.isCutOff) {
            throw BucketError.of("BUCKET_UNAVAILABLE", "bucket 'region' is unavailable: cut off");
        }
        const [key] = arguments_;
        if (this.shouldFailNextSegment && key.endsWith(".seg.zst")) {
            this.shouldFailNextSegment = false;
            throw BucketError.of(
                "BUCKET_UNAVAILABLE",
                "bucket 'region' is unavailable: segment upload failed",
            );
        }
        if (this.shouldFailNextBase && key.endsWith(".zst") && !key.endsWith(".seg.zst")) {
            this.shouldFailNextBase = false;
            throw BucketError.of(
                "BUCKET_UNAVAILABLE",
                "bucket 'region' is unavailable: base upload failed",
            );
        }
        if (this.onNextPut !== undefined && (key.endsWith(".seg.zst") || key.endsWith(".zst"))) {
            const hook = this.onNextPut;
            this.onNextPut = undefined;
            await hook();
        }
        const result = await super.put(...arguments_);
        if (this.shouldDropNextIndexAnswer && key.endsWith("/index.json")) {
            this.shouldDropNextIndexAnswer = false;
            throw BucketError.of(
                "BUCKET_UNAVAILABLE",
                "bucket 'region' is unavailable: answer lost after index write",
            );
        }

        return result;
    }
}

/** Build a synthetic `SpaceArchiveEntry` for `SpaceSource.of` table tests. */
function makeEntry(epoch: number, sequence: number, purgeAt?: number): SpaceArchiveEntry {
    return {
        position: { epoch, sequence },
        baseSequence: sequence,
        createdAt: 1000,
        ...(purgeAt === undefined ? {} : { purgeAt }),
        databases: [
            { name: "", base: `b-${epoch}-${sequence}`, bytes: 4096, sha256: "a".repeat(64) },
        ],
    };
}

/** Build a synthetic `SpaceCopyIndex` for `SpaceSource.of` table tests. */
function makeIndex(
    current: SpaceArchiveEntry | null,
    staged: SpaceArchiveEntry | null = null,
): SpaceArchiveIndex {
    return {
        format: 1,
        current,
        staged,
        history: [],
    };
}

test("decide space source from placement", () => {
    const entry = makeEntry;
    const index = makeIndex;

    const rows: readonly [string, Parameters<typeof SpaceSource.of>[0], string][] = [
        [
            "unplaced -> unavailable",
            { placement: null, file: null, index: null },
            "SPACE_UNAVAILABLE",
        ],
        [
            "non-primary without file -> unavailable",
            {
                placement: { epoch: 1, isPrimary: false, status: "starting", servedAt: null },
                file: null,
                index: null,
            },
            "SPACE_UNAVAILABLE",
        ],
        [
            "non-primary transfer target -> new",
            {
                placement: {
                    epoch: 1,
                    isPrimary: false,
                    isTarget: true,
                    status: "starting",
                    servedAt: null,
                },
                file: null,
                index: null,
            },
            "new",
        ],
        [
            "none, none, servedAt null -> new",
            {
                placement: { epoch: 1, isPrimary: true, status: "starting", servedAt: null },
                file: null,
                index: null,
            },
            "new",
        ],
        [
            "none, none, status serving without servedAt -> refuse",
            {
                placement: { epoch: 1, isPrimary: true, status: "serving", servedAt: null },
                file: null,
                index: null,
            },
            "ARCHIVE_BROKEN",
        ],
        [
            "none, none, already served -> refuse",
            {
                placement: { epoch: 1, isPrimary: true, status: "serving", servedAt: 100 },
                file: null,
                index: null,
            },
            "ARCHIVE_BROKEN",
        ],
        [
            "none, present -> archive",
            {
                placement: { epoch: 1, isPrimary: true, status: "serving", servedAt: 100 },
                file: null,
                index: index(entry(1, 3)),
            },
            "archive",
        ],
        [
            "file epoch > placement -> refuse",
            {
                placement: { epoch: 1, isPrimary: true, status: "serving", servedAt: 100 },
                file: { epoch: 2, sequence: 1 },
                index: null,
            },
            "ARCHIVE_BROKEN",
        ],
        [
            "archive epoch > placement -> refuse",
            {
                placement: { epoch: 1, isPrimary: true, status: "serving", servedAt: 100 },
                file: { epoch: 1, sequence: 1 },
                index: index(entry(2, 1)),
            },
            "ARCHIVE_BROKEN",
        ],
        [
            "file >= archive (same epoch) -> file",
            {
                placement: { epoch: 1, isPrimary: true, status: "serving", servedAt: 100 },
                file: { epoch: 1, sequence: 4 },
                index: index(entry(1, 3)),
            },
            "file",
        ],
        [
            "file == archive (same epoch) -> file",
            {
                placement: { epoch: 1, isPrimary: true, status: "serving", servedAt: 100 },
                file: { epoch: 1, sequence: 3 },
                index: index(entry(1, 3)),
            },
            "file",
        ],
        [
            "file < archive (older disk at same epoch) -> archive",
            {
                placement: { epoch: 1, isPrimary: true, status: "serving", servedAt: 100 },
                file: { epoch: 1, sequence: 2 },
                index: index(entry(1, 3)),
            },
            "archive",
        ],
        [
            "file < archive (older epoch) -> archive",
            {
                placement: { epoch: 2, isPrimary: true, status: "serving", servedAt: 100 },
                file: { epoch: 1, sequence: 9 },
                index: index(entry(2, 1)),
            },
            "archive",
        ],
        [
            "file > archive (older epoch, raised placement) -> archive:discarded",
            {
                placement: { epoch: 2, isPrimary: true, status: "serving", servedAt: 100 },
                file: { epoch: 1, sequence: 9 },
                index: index(entry(1, 5)),
            },
            "archive:discarded",
        ],
        [
            "pre-position file (epoch 0), no archive -> file",
            {
                placement: { epoch: 1, isPrimary: true, status: "serving", servedAt: 100 },
                file: { epoch: 0, sequence: 0 },
                index: null,
            },
            "file",
        ],
        [
            "staged matches exact epoch -> archive(staged)",
            {
                placement: { epoch: 2, isPrimary: true, status: "serving", servedAt: 100 },
                file: null,
                index: index(entry(1, 5), entry(2, 1)),
            },
            "archive:staged",
        ],
        [
            "staged at N+1 ignored when cancel moved to N+2 -> file",
            {
                placement: { epoch: 3, isPrimary: true, status: "serving", servedAt: 100 },
                file: { epoch: 3, sequence: 1 },
                index: index(entry(1, 5), entry(2, 1)),
            },
            "file",
        ],
        [
            "purging archive -> conflict",
            {
                placement: { epoch: 1, isPrimary: true, status: "serving", servedAt: 100 },
                file: null,
                index: index(entry(1, 3, 500)),
            },
            "ARCHIVE_CONFLICT",
        ],
    ];

    for (const [label, input, expected] of rows) {
        let actual: string;
        try {
            const result = SpaceSource.of(input);
            actual =
                result.kind === "archive" && result.isStaged
                    ? "archive:staged"
                    : result.kind === "archive" && result.discardedLocal !== undefined
                      ? "archive:discarded"
                      : result.kind;
        } catch (error) {
            actual =
                typeof error === "object" && error !== null && "reason" in error
                    ? String(error.reason)
                    : String(error);
        }
        expect({ label, actual }).toEqual({ label, actual: expected });
    }
});

test("round-trip packed multi-database WAL segments", () => {
    const input = [
        { name: "", walBytes: new Uint8Array([1, 2, 3, 4]) },
        { name: "buckets/b1/bucket.db", walBytes: new Uint8Array([9, 8, 7]) },
    ];
    const unpacked = unpackSegments(packSegments(input));
    expect(unpacked).toEqual(input);
});

/** Open a simulated server node running `SpaceCopy.start(log)` on `Simulation` clock. */
async function openSimulatedNode(options: {
    readonly directory: string;
    readonly bucket: FaultBucket;
    readonly simulation: Simulation;
    readonly files: ReturnType<typeof testHost>["files"];
    readonly epoch: number;
    readonly servedAt: number | null;
    readonly universeContactAt: () => number;
}) {
    const { directory, bucket, simulation, files, epoch, servedAt, universeContactAt } = options;
    const simulated = simulation.environment("server");
    const environment = { ...simulated, files };
    const mainPath = join(directory, "main.sqlite");
    const extraPath = join(directory, "buckets/b1/bucket.db");
    const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const store = new SpaceArchiveStore(bucket, environment, SPACE_ID);

    const filePosition = (await files.exists(mainPath))
        ? SpaceDatabase.readFilePosition(mainPath, SPACE_ID)
        : null;
    const initialArchiveRead = await store.read();
    const { source, archiveRead, canResumeDirectly } = await store.open({
        placement: {
            epoch,
            isPrimary: true,
            status: servedAt === null ? "starting" : "serving",
            servedAt,
        },
        file: filePosition,
        archiveRead: initialArchiveRead,
        mainPath,
        spaceDirectory: directory,
        extraDestination: (name) => join(directory, name),
        scope,
        prepare: async (stagedPath, entry) => {
            const staged = await connectBunSqlite(stagedPath, testMainDb, { environment });
            try {
                await staged.migrate(testMainDb.tables, { scope: SPACE_ID });
                await SpaceDatabase.writePosition(staged, SPACE_ID, {
                    epoch,
                    sequence: entry.position.sequence,
                });
            } finally {
                await staged.close();
            }
        },
    });

    await files.mkdir(directory, { recursive: true });
    const database = await connectBunSqlite(mainPath, testMainDb, { environment });
    await database.migrate(testMainDb.tables, { scope: SPACE_ID });
    let stored = await SpaceDatabase.readPosition(database, SPACE_ID);
    if (stored === undefined || stored.epoch < epoch) {
        stored = { epoch, sequence: stored?.sequence ?? 0 };
        await SpaceDatabase.writePosition(database, SPACE_ID, stored);
    }

    let isFenced = false;
    const archive = new SpaceArchive({
        bucket,
        environment,
        spaceId: SPACE_ID,
        database,
        epoch,
        sequence: stored.sequence,
        mainPath,
        databases: async () => [{ path: "buckets/b1/bucket.db", filePath: extraPath }],
        universeContactAt,
        scope,
        initial: archiveRead,
        canResumeDirectly,
        onFenced: () => {
            isFenced = true;
        },
    });
    archive.start(database.log);
    const appBucketDirectory = join(directory, "buckets/b1");
    await files.mkdir(appBucketDirectory, { recursive: true });
    let appBucket = await CatalogueBucket.open(appBucketDirectory, SPACE_ID, environment, {
        blobs: new BucketBlobStorage(bucket, `buckets/${SPACE_ID}/b1/`, environment, {
            kind: "file",
        }),
        onWrite: () => archive.notify("buckets/b1/bucket.db"),
        beforeWrite: () => archive.checkLease(),
    });

    return {
        source,
        mainPath,
        extraPath,
        database,
        get appBucket() {
            return appBucket;
        },
        archive,
        isFenced: () => isFenced,
        async writeNote(id: string, body: string, attachment?: string) {
            if (attachment !== undefined) {
                await appBucket.put(attachment, new TextEncoder().encode(`blob:${attachment}`));
            }
            await database.transaction(async (transaction) => {
                await transaction
                    .insert(noteTable)
                    .values({ id, body, attachment: attachment ?? null })
                    .onConflictDoUpdate({
                        target: noteTable.id,
                        set: { body, attachment: attachment ?? null },
                    });
            });
        },
        async writeUnloggedMeta(key: string, value: number) {
            await database.transaction(async (transaction) => {
                await transaction
                    .insert(metaTable)
                    .values({ key, value })
                    .onConflictDoUpdate({ target: metaTable.key, set: { value } });
            });
            archive.notify("");
        },
        async closeAppBucket() {
            await appBucket[Symbol.asyncDispose]();
        },
        async reopenAppBucket() {
            appBucket = await CatalogueBucket.open(appBucketDirectory, SPACE_ID, environment, {
                blobs: new BucketBlobStorage(bucket, `buckets/${SPACE_ID}/b1/`, environment, {
                    kind: "file",
                }),
                onWrite: () => archive.notify("buckets/b1/bucket.db"),
                beforeWrite: () => archive.checkLease(),
            });
        },
        async readState() {
            const notes = await database.select().from(noteTable);
            const metas = await database.select().from(metaTable);
            const listed = await appBucket.list();
            const items: { readonly key: string; readonly value: string }[] = [];
            for (const file of listed.files) {
                const body = await appBucket.get(file.key);
                if (body !== null) {
                    const textValue = await new Response(body.body).text();
                    items.push({ key: file.key, value: textValue });
                }
            }

            return {
                notes: notes.toSorted((left, right) => left.id.localeCompare(right.id)),
                metas: metas.toSorted((left, right) => left.key.localeCompare(right.key)),
                items: items.toSorted((left, right) => left.key.localeCompare(right.key)),
            };
        },
        async close(flush = true) {
            await archive.close(flush);
            await appBucket[Symbol.asyncDispose]().catch(() => {});
            await database.close();
        },
    };
}

/** Advance simulated clock in 5 s increments, yielding briefly to host I/O (zstd/SQLite). */
async function advanceClock(
    simulation: Simulation,
    host: ReturnType<typeof testHost>,
    milliseconds: number,
): Promise<void> {
    const stepMs = ARCHIVE_INTERVAL_MILLISECONDS;
    let remaining = milliseconds;
    while (remaining > 0) {
        const slice = Math.min(stepMs, remaining);
        await simulation.wait(simulation.clock.sleep(slice));
        await host.clock.sleep(10);
        remaining -= slice;
    }
}

test("retry failed segment upload", async () => {
    const host = testHost();
    const { files } = host;
    const root = await files.makeTemporaryDirectory("destack-fault-1-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));

    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 11,
        start: 1_700_000_000_000,
    });
    const bucket = new FaultBucket(simulation.environment("bucket"));
    const directoryA = join(root, "a");
    const directoryB = join(root, "b");

    // write n1 and let the background loop ship the initial base
    const nodeA = await openSimulatedNode({
        directory: directoryA,
        bucket,
        simulation,
        files,
        epoch: 1,
        servedAt: null,
        universeContactAt: () => simulation.clock.now(),
    });
    await nodeA.writeNote("n1", "base", "att-1");
    await nodeA.archive.sync();
    expect(nodeA.archive.hasArchived).toBe(true);

    // fail the next segment upload, write n2, let the loop fail and then retry after backoff
    bucket.shouldFailNextSegment = true;
    await nodeA.writeNote("n2", "must-survive-retry", "att-2");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS * 4 + 1000);
    await nodeA.close(false);

    // restore on server B and verify n2 and att-2 were NOT lost
    const nodeB = await openSimulatedNode({
        directory: directoryB,
        bucket,
        simulation,
        files,
        epoch: 2,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    const restored = await nodeB.readState();
    await nodeB.close(false);

    expect(restored).toEqual({
        notes: [
            { id: "n1", body: "base", attachment: "att-1" },
            { id: "n2", body: "must-survive-retry", attachment: "att-2" },
        ],
        metas: [],
        items: [
            { key: "att-1", value: "blob:att-1" },
            { key: "att-2", value: "blob:att-2" },
        ],
    });
});

test("archive concurrent write during upload", async () => {
    const host = testHost();
    const { files } = host;
    const root = await files.makeTemporaryDirectory("destack-fault-2-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));

    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 12,
        start: 1_700_000_000_000,
    });
    const bucket = new FaultBucket(simulation.environment("bucket"));
    const directoryA = join(root, "a");
    const directoryB = join(root, "b");

    const nodeA = await openSimulatedNode({
        directory: directoryA,
        bucket,
        simulation,
        files,
        epoch: 1,
        servedAt: null,
        universeContactAt: () => simulation.clock.now(),
    });
    await nodeA.writeNote("n1", "first");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);

    // inject n3 WHILE n2's segment upload is in flight, then wait until n3 is written and archived
    const injected = { isDone: false };
    bucket.onNextPut = async () => {
        injected.isDone = true;
        await nodeA.writeNote("n3", "during-upload", "att-3");
    };
    await nodeA.writeNote("n2", "trigger");
    for (let step = 0; step < 20 && (!injected.isDone || nodeA.archive.isDirty); step += 1) {
        await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);
    }
    await nodeA.close(false);

    // restore on server B and verify n3 + att-3 arrived without needing another write
    const nodeB = await openSimulatedNode({
        directory: directoryB,
        bucket,
        simulation,
        files,
        epoch: 2,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    const restored = await nodeB.readState();
    await nodeB.close(false);

    expect(restored.notes.map((note) => note.id)).toEqual(["n1", "n2", "n3"]);
    expect(restored.items.map((item) => item.key)).toEqual(["att-3"]);
});

test("flush on close after a failed upload in flight", async () => {
    // set up a node whose in-flight sync upload fails while close waits for it
    const host = testHost();
    const { files } = host;
    const root = await files.makeTemporaryDirectory("destack-close-after-fail-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));

    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 42,
        start: 1_700_000_000_000,
    });
    const bucket = new FaultBucket(simulation.environment("bucket"));
    const nodeA = await openSimulatedNode({
        directory: join(root, "a"),
        bucket,
        simulation,
        files,
        epoch: 1,
        servedAt: null,
        universeContactAt: () => simulation.clock.now(),
    });
    await nodeA.writeNote("n1", "first");
    await nodeA.archive.sync();

    // hold a failing upload in flight, call close concurrently, then release the failure
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    bucket.onNextPut = async () => {
        entered.resolve();
        await release.promise;
        throw BucketError.of(
            "BUCKET_UNAVAILABLE",
            "bucket 'test' is unavailable: simulated failure",
        );
    };
    await nodeA.writeNote("n2", "saved-by-final-flush");
    const failingSync = nodeA.archive.sync().catch(() => {});
    await entered.promise;
    const closing = nodeA.close(true);
    release.resolve();
    await Promise.all([failingSync, closing]);

    // restore on a fresh node: the final flush in close must have uploaded n2
    const nodeB = await openSimulatedNode({
        directory: join(root, "b"),
        bucket,
        simulation,
        files,
        epoch: 2,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    const restored = await nodeB.readState();
    await nodeB.close(false);

    expect(restored.notes.map((note) => note.id)).toEqual(["n1", "n2"]);
});

test("recover from lost index answer", async () => {
    const host = testHost();
    const { files } = host;
    const root = await files.makeTemporaryDirectory("destack-fault-3-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));

    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 13,
        start: 1_700_000_000_000,
    });
    const bucket = new FaultBucket(simulation.environment("bucket"));
    const directoryA = join(root, "a");
    const directoryB = join(root, "b");

    const nodeA = await openSimulatedNode({
        directory: directoryA,
        bucket,
        simulation,
        files,
        epoch: 1,
        servedAt: null,
        universeContactAt: () => simulation.clock.now(),
    });
    await nodeA.writeNote("n1", "first");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);

    // drop the answer of n2's index.json put (bucket updated, client has stale etag)
    bucket.shouldDropNextIndexAnswer = true;
    await nodeA.writeNote("n2", "answer-lost");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS * 3 + 1000);

    // subsequent write n3 must recover from stale etag without fencing or sticking
    await nodeA.writeNote("n3", "after-lost-answer");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS * 2 + 1000);
    expect(nodeA.isFenced()).toBe(false);
    await nodeA.close(false);

    const nodeB = await openSimulatedNode({
        directory: directoryB,
        bucket,
        simulation,
        files,
        epoch: 2,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    const restored = await nodeB.readState();
    await nodeB.close(false);

    expect(restored.notes.map((note) => note.id)).toEqual(["n1", "n2", "n3"]);
});

test("refuse writes when cut off", async () => {
    const host = testHost();
    const { files } = host;
    const root = await files.makeTemporaryDirectory("destack-fault-4-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));

    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 14,
        start: 1_700_000_000_000,
    });
    const bucket = new FaultBucket(simulation.environment("bucket"));
    let universeContactAt = simulation.clock.now();
    const node = await openSimulatedNode({
        directory: join(root, "a"),
        bucket,
        simulation,
        files,
        epoch: 1,
        servedAt: null,
        universeContactAt: () => universeContactAt,
    });

    // quiet space idle for 20 s with healthy bucket must NOT refuse its next write (probes HEAD)
    await node.writeNote("n0", "initial", "n0-att");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);
    await advanceClock(simulation, host, ARCHIVE_LEASE_MILLISECONDS + 5000);
    await node.writeNote("n0-quiet", "after-quiet-20s");

    // bucket cut off alone: universe is still reachable, so writes remain allowed past 15 s
    bucket.isCutOff = true;
    await simulation.wait(simulation.clock.sleep(ARCHIVE_LEASE_MILLISECONDS + 1000));
    universeContactAt = simulation.clock.now();
    await node.writeNote("n1", "universe-reachable");

    // transaction whose statement runs inside 15 s but commits past 15 s must be refused and rolled back
    let spanRefused = "";
    try {
        await node.database.transaction(async (transaction) => {
            await transaction.insert(noteTable).values({
                id: "spanning-lease",
                body: "must-roll-back",
                attachment: null,
            });
            await simulation.wait(simulation.clock.sleep(ARCHIVE_LEASE_MILLISECONDS + 1000));
        });
    } catch (error) {
        spanRefused = error instanceof Error ? error.message : String(error);
    }
    expect(spanRefused).toBe(CUT_OFF_MESSAGE);
    const afterSpan = await node.database.select().from(noteTable);
    expect(afterSpan.some((each) => each.id === "spanning-lease")).toBe(false);

    // both universe and bucket cut off for >= 15 s: main DB writes and bucket writes must be refused
    let refused = "";
    try {
        await node.writeNote("n2", "must-refuse");
    } catch (error) {
        refused = error instanceof Error ? error.message : String(error);
    }
    expect(refused).toBe(CUT_OFF_MESSAGE);

    let bucketRefused = "";
    try {
        await node.appBucket.copy("n0-att", "must-refuse-copy");
    } catch (error) {
        bucketRefused = error instanceof Error ? error.message : String(error);
    }
    expect(bucketRefused).toBe(CUT_OFF_MESSAGE);

    // concurrent user write during a flush while cut off must still be refused (only writePosition passes)
    let concurrentRefused = "";
    await Promise.all([
        node.archive.sync().catch(() => {}),
        node.writeNote("n2-concurrent", "must-refuse").catch((error: unknown) => {
            concurrentRefused = error instanceof Error ? error.message : String(error);
        }),
    ]);
    expect(concurrentRefused).toBe(CUT_OFF_MESSAGE);

    // bucket rejoins while universe stays cut off: HEAD probe succeeds and writes resume
    bucket.isCutOff = false;
    await node.writeNote("n3", "bucket-reachable");
    await node.close(false);
});

test("archive closed app bucket", async () => {
    const host = testHost();
    const { files } = host;
    const root = await files.makeTemporaryDirectory("destack-fault-3b-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));

    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 15,
        start: 1_700_000_000_000,
    });
    const bucket = new FaultBucket(simulation.environment("bucket"));
    const nodeA = await openSimulatedNode({
        directory: join(root, "a"),
        bucket,
        simulation,
        files,
        epoch: 1,
        servedAt: null,
        universeContactAt: () => simulation.clock.now(),
    });
    await nodeA.writeNote("n1", "base", "att-1");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);

    // write to the real CatalogueBucket and close it so SQLite checkpoints and deletes its -wal file
    await nodeA.appBucket.put("att-closed", new TextEncoder().encode("blob:att-closed"));
    await nodeA.closeAppBucket();
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS * 2 + 1000);
    await nodeA.archive.close(false);
    await nodeA.database.close();

    // restore on B and verify att-closed was NOT lost when extraDb's -wal disappeared
    const nodeB = await openSimulatedNode({
        directory: join(root, "b"),
        bucket,
        simulation,
        files,
        epoch: 2,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    const restored = await nodeB.readState();
    await nodeB.close(false);

    expect(restored.items).toEqual([
        { key: "att-1", value: "blob:att-1" },
        { key: "att-closed", value: "blob:att-closed" },
    ]);
});

test("verify restore integrity and history cleanup", async () => {
    const host = testHost();
    const { files } = host;
    const root = await files.makeTemporaryDirectory("destack-fault-45-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));

    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 16,
        start: 1_700_000_000_000,
    });
    const bucket = new FaultBucket(simulation.environment("bucket"));
    const nodeA = await openSimulatedNode({
        directory: join(root, "a"),
        bucket,
        simulation,
        files,
        epoch: 1,
        servedAt: null,
        universeContactAt: () => simulation.clock.now(),
    });
    await nodeA.writeNote("n1", "first");
    await nodeA.archive.sync({ forceBase: true });
    const firstBaseKeys = (await bucket.list({ prefix: `archives/${SPACE_ID}/1/1/` })).files.map(
        (file) => file.key,
    );

    // archive two segments (sequences 2 and 3)
    await nodeA.writeNote("n2", "second");
    await nodeA.archive.sync();
    await nodeA.writeNote("n3", "third");
    await nodeA.archive.sync();

    // fault 4a: strip segment 2 sha256 metadata -> restore MUST throw ARCHIVE_BROKEN
    const seg2Key = `archives/${SPACE_ID}/1/1/segments/0000000002.seg.zst`;
    const savedSeg2 = await bucket.get(seg2Key);
    const savedSeg2Bytes =
        savedSeg2 === null ? new Uint8Array() : new Uint8Array(await savedSeg2.arrayBuffer());
    await bucket.put(seg2Key, savedSeg2Bytes, { customMetadata: {} });
    let missingShaError = "";
    try {
        await openSimulatedNode({
            directory: join(root, "b-missing-sha"),
            bucket,
            simulation,
            files,
            epoch: 2,
            servedAt: 1,
            universeContactAt: () => simulation.clock.now(),
        });
    } catch (error) {
        missingShaError = error instanceof Error ? error.message : String(error);
    }

    // fault 4b: corrupt segment 2 bytes -> restore MUST throw ARCHIVE_BROKEN
    await bucket.put(seg2Key, new Uint8Array([1, 2, 3, 4]), {
        customMetadata: savedSeg2?.customMetadata ?? {},
    });
    let corruptError = "";
    try {
        await openSimulatedNode({
            directory: join(root, "b-corrupt"),
            bucket,
            simulation,
            files,
            epoch: 2,
            servedAt: 1,
            universeContactAt: () => simulation.clock.now(),
        });
    } catch (error) {
        corruptError = error instanceof Error ? error.message : String(error);
    }

    // fault 4c: delete segment 2 (leaving a gap between base 1 and segment 3) -> restore MUST throw ARCHIVE_BROKEN
    await bucket.delete(seg2Key);
    let gapError = "";
    try {
        await openSimulatedNode({
            directory: join(root, "b-gap"),
            bucket,
            simulation,
            files,
            epoch: 2,
            servedAt: 1,
            universeContactAt: () => simulation.clock.now(),
        });
    } catch (error) {
        gapError = error instanceof Error ? error.message : String(error);
    }

    // fault 5: advance 48 h (> 24 h) and push a fresh base -> old base #1 stays alive for 24 h after replacement
    await simulation.wait(simulation.clock.sleep(ARCHIVE_RETENTION_MILLISECONDS * 2));
    await nodeA.writeNote("n4", "after-48h");
    await nodeA.archive.sync({ forceBase: true });
    const keysRightAfterReplacement = (
        await bucket.list({ prefix: `archives/${SPACE_ID}/1/1/` })
    ).files.map((file) => file.key);

    // advance 24 h + 1 min AFTER replacement and push another base -> old base #1 is now deleted
    await simulation.wait(simulation.clock.sleep(ARCHIVE_RETENTION_MILLISECONDS + 60_000));
    await nodeA.writeNote("n5", "after-replacement-retention");
    await nodeA.archive.sync({ forceBase: true });
    await nodeA.close(false);
    const remainingOldKeys = (await bucket.list({ prefix: `archives/${SPACE_ID}/1/1/` })).files.map(
        (file) => file.key,
    );

    // restore over nodeA's existing directory at epoch 2 (archive has everything) -> zero .earlier-* left
    const replacedNode = await openSimulatedNode({
        directory: join(root, "a"),
        bucket,
        simulation,
        files,
        epoch: 2,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    const entriesAfterCleanSwap = (await files.readDirectory(join(root, "a")))
        .map((entry) => entry.name)
        .filter((name) => name.includes(".earlier-"));
    // advance local file ahead of archive at epoch 2 without flushing, then reopen at epoch 3 -> .earlier-* MUST stay
    await SpaceDatabase.writePosition(replacedNode.database, SPACE_ID, { epoch: 2, sequence: 99 });
    await replacedNode.close(false);
    const discardedNode = await openSimulatedNode({
        directory: join(root, "a"),
        bucket,
        simulation,
        files,
        epoch: 3,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    const entriesAfterDiscardedSwap = (await files.readDirectory(join(root, "a")))
        .map((entry) => entry.name)
        .filter((name) => name.includes(".earlier-"));
    await discardedNode.close(false);

    expect({
        hadFirstBase: firstBaseKeys.length > 0,
        missingShaError,
        corruptError,
        gapError,
        keptAfter48hReplacement: keysRightAfterReplacement.length > 0,
        remainingOldKeys,
        entriesAfterCleanSwap,
        keptEarlierOnDiscard: entriesAfterDiscardedSwap.length > 0,
    }).toEqual({
        hadFirstBase: true,
        missingShaError: `cannot restore space '${SPACE_ID}': segment '${seg2Key}' is missing sha256`,
        corruptError: `cannot restore space '${SPACE_ID}': segment '${seg2Key}' checksum mismatch`,
        gapError: `cannot restore space '${SPACE_ID}': missing segment '${seg2Key}'`,
        keptAfter48hReplacement: true,
        remainingOldKeys: [],
        entriesAfterCleanSwap: [],
        keptEarlierOnDiscard: true,
    });
});

test("fence stale owner and purge expired archives", async () => {
    const host = testHost();
    const { files } = host;
    const root = await files.makeTemporaryDirectory("destack-copy-sim-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));

    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: 1_700_000_000_000,
    });
    const bucket = new FaultBucket(simulation.environment("bucket"));
    const directoryA = join(root, "server-a");
    const directoryB = join(root, "server-b");
    const snapA = join(root, "snap-a");

    // 1. Create on A, write note + attachment, let background loop ship base
    const nodeA1 = await openSimulatedNode({
        directory: directoryA,
        bucket,
        simulation,
        files,
        epoch: 1,
        servedAt: null,
        universeContactAt: () => simulation.clock.now(),
    });
    expect(nodeA1.source.kind).toBe("new");
    await nodeA1.writeNote("n1", "hello", "att-1");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);
    await files.copy(directoryA, snapA);

    // write unlogged meta + second note with attachment and let loop ship segment
    await nodeA1.writeUnloggedMeta("cursor", 42);
    await nodeA1.writeNote("n2", "world", "att-2");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);
    await nodeA1.close(false);

    // 2. Restore older disk snapshot on A at the SAME epoch (1): must detect sequence lag and restore
    await files.remove(directoryA, { recursive: true, force: true });
    await files.copy(snapA, directoryA);
    const nodeA2 = await openSimulatedNode({
        directory: directoryA,
        bucket,
        simulation,
        files,
        epoch: 1,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    expect(nodeA2.source.kind).toBe("archive");
    expect(await nodeA2.readState()).toEqual({
        notes: [
            { id: "n1", body: "hello", attachment: "att-1" },
            { id: "n2", body: "world", attachment: "att-2" },
        ],
        metas: [{ key: "cursor", value: 42 }],
        items: [
            { key: "att-1", value: "blob:att-1" },
            { key: "att-2", value: "blob:att-2" },
        ],
    });

    // 3. Stage a transfer copy at epoch 2, then cancel to epoch 3: staged epoch 2 must NEVER count
    const store = new SpaceArchiveStore(
        bucket,
        { ...simulation.environment("client"), files },
        SPACE_ID,
    );
    const beforeStage = await store.read();
    if (beforeStage === null) {
        throw new Error("missing archive index before staging");
    }
    await store.base({
        position: { epoch: 2, sequence: 1 },
        databases: [{ name: "", filePath: nodeA2.mainPath }],
        mode: "staged",
        expectedEtag: beforeStage.etag,
    });
    await SpaceDatabase.writePosition(nodeA2.database, SPACE_ID, { epoch: 3, sequence: 1 });
    await nodeA2.close(false);

    const nodeA3 = await openSimulatedNode({
        directory: directoryA,
        bucket,
        simulation,
        files,
        epoch: 3,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    expect(nodeA3.source.kind).toBe("file");
    await nodeA3.writeNote("n3", "after-cancel", "att-3");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);

    // 4. Failover to server B at epoch 4: restores from bucket and fences cut-off A
    const nodeB = await openSimulatedNode({
        directory: directoryB,
        bucket,
        simulation,
        files,
        epoch: 4,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    expect(nodeB.source.kind).toBe("archive");
    await nodeB.writeNote("n4", "on-b", "att-4");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);

    // cut-off server A tries to ship at epoch 3 -> ETag conflict detects epoch 4 and fences A
    await nodeA3.writeNote("n-stale", "discarded");
    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS * 2 + 1000);
    expect(nodeA3.isFenced()).toBe(true);

    // verify writes to main DB and app bucket are still refused while fenced space is closing (#36)
    await nodeA3.archive.close(false);
    let mainWhileClosing = "";
    try {
        await nodeA3.writeNote("after-fence-close", "must-refuse");
    } catch (error) {
        mainWhileClosing = error instanceof Error ? error.message : String(error);
    }
    let bucketWhileClosing = "";
    try {
        await nodeA3.appBucket.put("must-refuse-key", new TextEncoder().encode("x"));
    } catch (error) {
        bucketWhileClosing = error instanceof Error ? error.message : String(error);
    }
    expect(mainWhileClosing).toBe(`space '${SPACE_ID}' is unavailable: fenced by a newer owner`);
    expect(bucketWhileClosing).toBe(`space '${SPACE_ID}' is unavailable: fenced by a newer owner`);
    await nodeA3.close(false);

    // 5. Verify B's final state and 30-day deleted retention
    const finalB = await nodeB.readState();
    expect(finalB.notes.map((note) => note.id)).toEqual(["n1", "n2", "n3", "n4"]);
    expect(finalB.items.map((item) => item.key)).toEqual(["att-1", "att-2", "att-3", "att-4"]);

    const bucketEnvironment = { ...simulation.environment("bucket"), files };

    await SpaceArchive.mark(bucket, bucketEnvironment, SPACE_ID, {
        position: { epoch: 4, sequence: 99 },
        databases: [{ name: "", filePath: nodeB.mainPath }],
        tag: "deleted",
    });
    const earlyPurge = await SpaceArchiveStore.purge(bucket, bucketEnvironment, async () => false);
    expect(earlyPurge.purgedSpaces).toBe(0);
    await simulation.wait(
        simulation.clock.sleep(DELETED_RETENTION_MILLISECONDS + ARCHIVE_RETENTION_MILLISECONDS),
    );
    const latePurge = await SpaceArchiveStore.purge(bucket, bucketEnvironment, async () => false);
    expect(latePurge.purgedSpaces).toBe(1);
    await nodeB.close(false);
});

test("preserve durability across seeded simulation walks", async () => {
    const host = testHost();
    const { files } = host;
    const seedStart = Number(host.process.variables["DESTACK_ARCHIVE_SEED_START"] ?? "1");
    const seedCount = Number(host.process.variables["DESTACK_ARCHIVE_SEEDS"] ?? "5");

    for (let seed = seedStart; seed < seedStart + seedCount; seed += 1) {
        const root = await files.makeTemporaryDirectory(`destack-archive-seed-${seed}-`);
        onTestFinished(() => files.remove(root, { recursive: true, force: true }));

        await using simulation = new Simulation({
            ...testSimulationOptions(),
            seed,
            start: 1_700_000_000_000,
        });
        const bucket = new FaultBucket(simulation.environment("bucket"));
        const directories = { first: join(root, "A"), second: join(root, "B") };
        const snaps = { first: join(root, "snap-A"), second: join(root, "snap-B") } as const;
        const random = simulation.random;
        const nextInt = (limit: number) => {
            const bytes = random.bytes(4);

            return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, false) % limit;
        };

        let owner: "first" | "second" = "first";
        let epoch = 1;
        let servedAt: number | null = null;
        let isUniverseCutOff = false;
        let lastUniverseContact = simulation.clock.now();
        const getUniverseContact = () => lastUniverseContact;
        let active = await openSimulatedNode({
            directory: directories[owner],
            bucket,
            simulation,
            files,
            epoch,
            servedAt,
            universeContactAt: getUniverseContact,
        });
        servedAt = 1;

        // track every confirmed write with its confirmation timestamp (invariant 1 checks > 5 s)
        const confirmed = new Map<
            string,
            { readonly body: string; readonly attachment: string | null; readonly at: number }
        >();
        const steps: string[] = [];

        try {
            for (let step = 0; step < 24; step += 1) {
                if (!isUniverseCutOff) {
                    lastUniverseContact = simulation.clock.now();
                }
                const isBothCutOff =
                    isUniverseCutOff &&
                    bucket.isCutOff &&
                    simulation.clock.now() - lastUniverseContact >= ARCHIVE_LEASE_MILLISECONDS &&
                    simulation.clock.now() - active.archive.lastContact() >=
                        ARCHIVE_LEASE_MILLISECONDS;
                const action = nextInt(12);
                // write note + optional app bucket attachment
                if (action <= 1) {
                    const id = `note-${step}`;
                    const attachment = step % 2 === 0 ? `att-${step}` : undefined;
                    if (isBothCutOff) {
                        let mainError = "";
                        try {
                            await active.writeNote(id, `body-${step}`);
                        } catch (error) {
                            mainError = error instanceof Error ? error.message : String(error);
                        }
                        if (mainError !== CUT_OFF_MESSAGE) {
                            throw new Error(
                                `seed '${seed}' allowed main write while cut off after '${steps.join(" -> ")}'`,
                            );
                        }
                        steps.push(`refuse-cut-off(${owner})`);
                    } else if (!bucket.isCutOff || attachment === undefined) {
                        await active.writeNote(id, `body-${step}`, attachment);
                        confirmed.set(id, {
                            body: `body-${step}`,
                            attachment: attachment ?? null,
                            at: simulation.clock.now(),
                        });
                        steps.push(`write(${owner},${id})`);
                    }
                }
                // advance simulated clock by 6 s so the real background loop ships
                else if (action === 2) {
                    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);
                    steps.push("tick(6s)");
                }
                // inject a single failed segment upload then advance through retry
                else if (action === 3 && !bucket.isCutOff) {
                    bucket.shouldFailNextSegment = true;
                    const id = `retry-${step}`;
                    await active.writeNote(id, `retry-body-${step}`);
                    confirmed.set(id, {
                        body: `retry-body-${step}`,
                        attachment: null,
                        at: simulation.clock.now(),
                    });
                    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS * 4 + 1000);
                    steps.push(`fail-retry(${owner},${id})`);
                }
                // inject a lost index.json answer then advance through recovery
                else if (action === 4 && !bucket.isCutOff) {
                    bucket.shouldDropNextIndexAnswer = true;
                    const id = `lost-ans-${step}`;
                    await active.writeNote(id, `lost-body-${step}`);
                    confirmed.set(id, {
                        body: `lost-body-${step}`,
                        attachment: null,
                        at: simulation.clock.now(),
                    });
                    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS * 4 + 1000);
                    steps.push(`lost-answer(${owner},${id})`);
                }
                // take a live older disk snapshot while databases remain open
                else if (action === 5) {
                    await files.remove(snaps[owner], { recursive: true, force: true });
                    await files.copy(directories[owner], snaps[owner]);
                    steps.push(`snap(${owner})`);
                }
                // real crash (live WAL copy without closing, mid-ship crash, or disk loss / older disk)
                else if (action === 6 && active.archive.hasArchived && !bucket.isCutOff) {
                    const crashTime = simulation.clock.now();
                    const crashDirectory = join(root, `crash-${owner}-${step}`);
                    // copy open SQLite + WAL files live before closing old handles (real power loss)
                    if (step % 3 === 0) {
                        await files.copy(directories[owner], crashDirectory);
                        await active.close(false);
                        directories[owner] = crashDirectory;
                        steps.push(`crash-live-disk(${owner})`);
                    }
                    // snapshot live open files mid-ship while an upload is in flight
                    else if (step % 3 === 1) {
                        const liveDirectory = directories[owner];
                        let isCaptured = false;
                        bucket.onNextPut = async () => {
                            if (!isCaptured) {
                                isCaptured = true;
                                await files.copy(liveDirectory, crashDirectory);
                            }
                        };
                        const id = `midship-${step}`;
                        await active.writeNote(id, `midship-body-${step}`);
                        confirmed.set(id, {
                            body: `midship-body-${step}`,
                            attachment: null,
                            at: simulation.clock.now(),
                        });
                        await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);
                        if (!isCaptured) {
                            await files.copy(directories[owner], crashDirectory);
                        }
                        await active.close(false);
                        directories[owner] = crashDirectory;
                        steps.push(`crash-mid-ship(${owner})`);
                    } else {
                        await active.close(false);
                        if (await files.exists(snaps[owner])) {
                            await files.remove(directories[owner], {
                                recursive: true,
                                force: true,
                            });
                            await files.copy(snaps[owner], directories[owner]);
                            steps.push(`old-disk(${owner})`);
                        } else {
                            await files.remove(directories[owner], {
                                recursive: true,
                                force: true,
                            });
                            steps.push(`lose-disk(${owner})`);
                        }
                    }
                    isUniverseCutOff = false;
                    lastUniverseContact = simulation.clock.now();
                    active = await openSimulatedNode({
                        directory: directories[owner],
                        bucket,
                        simulation,
                        files,
                        epoch,
                        servedAt,
                        universeContactAt: getUniverseContact,
                    });
                    // verify every write confirmed > 5 s before crash survived recovery
                    const observed = await active.readState();
                    for (const [id, expectedNote] of confirmed.entries()) {
                        const age = crashTime - expectedNote.at;
                        if (age > ARCHIVE_INTERVAL_MILLISECONDS + 1000) {
                            const found = observed.notes.find((row) => row.id === id);
                            if (found === undefined || found.body !== expectedNote.body) {
                                throw new Error(
                                    `seed '${seed}' lost note '${id}' confirmed '${age}' ms before crash after '${steps.join(" -> ")}'`,
                                );
                            }
                            if (
                                expectedNote.attachment !== null &&
                                !observed.items.some((item) => item.key === expectedNote.attachment)
                            ) {
                                throw new Error(
                                    `seed '${seed}' missing attachment '${expectedNote.attachment}' after '${steps.join(" -> ")}'`,
                                );
                            }
                        } else if (!observed.notes.some((row) => row.id === id)) {
                            confirmed.delete(id);
                        }
                    }
                    steps.push(`reopen(${owner}:${active.source.kind})`);
                }
                // failover to second server at epoch + 1 while old owner stays running and writes main + bucket
                else if (action === 7 && active.archive.hasArchived && !bucket.isCutOff) {
                    const failoverTime = simulation.clock.now();
                    const previousOwner = active;
                    owner = owner === "first" ? "second" : "first";
                    epoch += 1;
                    isUniverseCutOff = false;
                    lastUniverseContact = simulation.clock.now();
                    active = await openSimulatedNode({
                        directory: directories[owner],
                        bucket,
                        simulation,
                        files,
                        epoch,
                        servedAt,
                        universeContactAt: getUniverseContact,
                    });
                    // new owner writes main + bucket at epoch + 1 while old owner attempts stale main + bucket writes
                    const newId = `owner-${epoch}-${step}`;
                    await active.writeNote(newId, `by-${owner}`, `owner-att-${step}`);
                    confirmed.set(newId, {
                        body: `by-${owner}`,
                        attachment: `owner-att-${step}`,
                        at: simulation.clock.now(),
                    });
                    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS + 1000);
                    await previousOwner
                        .writeNote(`stale-${step}`, "must-not-count", `stale-att-${step}`)
                        .catch(() => {});
                    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS * 2 + 1000);
                    await previousOwner.close(false).catch(() => {});

                    const observed = await active.readState();
                    if (
                        observed.notes.some((row) => row.id === `stale-${step}`) ||
                        observed.items.some((item) => item.key === `stale-att-${step}`)
                    ) {
                        throw new Error(
                            `seed '${seed}' accepted stale write from fenced owner after '${steps.join(" -> ")}'`,
                        );
                    }
                    for (const [id, expectedNote] of confirmed.entries()) {
                        const age = failoverTime - expectedNote.at;
                        if (age > ARCHIVE_INTERVAL_MILLISECONDS + 1000) {
                            const found = observed.notes.find((row) => row.id === id);
                            if (found === undefined || found.body !== expectedNote.body) {
                                throw new Error(
                                    `seed '${seed}' lost note '${id}' confirmed '${age}' ms before failover after '${steps.join(" -> ")}'`,
                                );
                            }
                        } else if (!observed.notes.some((row) => row.id === id)) {
                            confirmed.delete(id);
                        }
                    }
                    steps.push(`failover(${owner}@${epoch}:${active.source.kind})`);
                }
                // toggle universe cut-off and rejoin
                else if (action === 8) {
                    isUniverseCutOff = !isUniverseCutOff;
                    if (!isUniverseCutOff) {
                        lastUniverseContact = simulation.clock.now();
                    } else if (bucket.isCutOff) {
                        await advanceClock(simulation, host, ARCHIVE_LEASE_MILLISECONDS + 1000);
                    }
                    steps.push(isUniverseCutOff ? "universe-cut-off" : "universe-rejoin");
                }
                // toggle bucket cut-off and rejoin
                else if (action === 9) {
                    bucket.isCutOff = !bucket.isCutOff;
                    if (!bucket.isCutOff) {
                        await advanceClock(
                            simulation,
                            host,
                            ARCHIVE_INTERVAL_MILLISECONDS * 4 + 1000,
                        );
                    } else if (isUniverseCutOff) {
                        await advanceClock(simulation, host, ARCHIVE_LEASE_MILLISECONDS + 1000);
                    }
                    steps.push(bucket.isCutOff ? "bucket-cut-off" : "bucket-rejoin");
                }
                // close and reopen app bucket so SQLite checkpoints and deletes its WAL between ships
                else if (action === 10 && !bucket.isCutOff && !isBothCutOff) {
                    const id = `ckpt-${step}`;
                    const attachment = `ckpt-att-${step}`;
                    await active.writeNote(id, `ckpt-body-${step}`, attachment);
                    confirmed.set(id, {
                        body: `ckpt-body-${step}`,
                        attachment,
                        at: simulation.clock.now(),
                    });
                    await active.closeAppBucket();
                    await active.reopenAppBucket();
                    await advanceClock(simulation, host, ARCHIVE_INTERVAL_MILLISECONDS * 2 + 1000);
                    steps.push(`bucket-checkpoint(${owner},${attachment})`);
                }
                // quiet period exceeding 15 s lease followed by a write when bucket or universe is reachable
                else if (action === 11 && (!bucket.isCutOff || !isUniverseCutOff)) {
                    await advanceClock(simulation, host, ARCHIVE_LEASE_MILLISECONDS + 2000);
                    if (!isUniverseCutOff) {
                        lastUniverseContact = simulation.clock.now();
                    }
                    const id = `quiet-${step}`;
                    await active.writeNote(id, `quiet-body-${step}`);
                    confirmed.set(id, {
                        body: `quiet-body-${step}`,
                        attachment: null,
                        at: simulation.clock.now(),
                    });
                    steps.push(`quiet-write(${owner},${id})`);
                }
            }
        } finally {
            await active.close(false).catch(() => {});
        }
    }
});

test("recover after failed base upload and failed WAL read", async () => {
    const host = testHost();
    const { files } = host;
    const root = await files.makeTemporaryDirectory("destack-archive-gap-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));

    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 21,
        start: 1_700_000_000_000,
    });
    const bucket = new FaultBucket(simulation.environment("bucket"));

    // part 1: fail a base upload once, write more, flush, restore, and compare whole content
    const nodeBase = await openSimulatedNode({
        directory: join(root, "base-fail"),
        bucket,
        simulation,
        files,
        epoch: 1,
        servedAt: null,
        universeContactAt: () => simulation.clock.now(),
    });
    await nodeBase.writeNote("n1", "initial");
    await nodeBase.archive.sync({ forceBase: true });
    bucket.shouldFailNextBase = true;
    await nodeBase.writeNote("n2", "during-failed-base");
    let isBaseFailed = false;
    try {
        await nodeBase.archive.sync({ forceBase: true });
    } catch {
        isBaseFailed = true;
    }
    await nodeBase.writeNote("n3", "after-failed-base");
    await nodeBase.archive.sync();
    await nodeBase.close(false);

    const restoredFromBase = await openSimulatedNode({
        directory: join(root, "restored-base"),
        bucket,
        simulation,
        files,
        epoch: 2,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    const notesAfterBaseFail = await restoredFromBase.database
        .select()
        .from(noteTable)
        .orderBy(noteTable.id);
    await restoredFromBase.close(false);

    // part 2: fail WAL read once via a throw on files.open, write more, flush, restore, compare
    let shouldFailNextWalOpen = false;
    const faultingFiles: typeof files = {
        ...files,
        open: async (path, options) => {
            if (shouldFailNextWalOpen && path.endsWith("-wal")) {
                shouldFailNextWalOpen = false;
                throw new Error("simulated WAL read failure");
            }

            return await files.open(path, options);
        },
    };
    const bucket2 = new FaultBucket(simulation.environment("bucket2"));
    const nodeWal = await openSimulatedNode({
        directory: join(root, "wal-fail"),
        bucket: bucket2,
        simulation,
        files: faultingFiles,
        epoch: 1,
        servedAt: null,
        universeContactAt: () => simulation.clock.now(),
    });
    await nodeWal.writeNote("w1", "before-wal-fail");
    await nodeWal.archive.sync({ forceBase: true });
    shouldFailNextWalOpen = true;
    await nodeWal.writeNote("w2", "during-wal-fail");
    let isWalFailed = false;
    try {
        await nodeWal.archive.sync();
    } catch {
        isWalFailed = true;
    }
    await nodeWal.writeNote("w3", "after-wal-fail");
    await nodeWal.archive.sync();
    await nodeWal.close(false);

    const restoredFromWal = await openSimulatedNode({
        directory: join(root, "restored-wal"),
        bucket: bucket2,
        simulation,
        files,
        epoch: 2,
        servedAt: 1,
        universeContactAt: () => simulation.clock.now(),
    });
    const notesAfterWalFail = await restoredFromWal.database
        .select()
        .from(noteTable)
        .orderBy(noteTable.id);
    await restoredFromWal.close(false);

    expect({
        isBaseFailed,
        notesAfterBaseFail,
        isWalFailed,
        notesAfterWalFail,
    }).toEqual({
        isBaseFailed: true,
        notesAfterBaseFail: [
            { id: "n1", body: "initial", attachment: null },
            { id: "n2", body: "during-failed-base", attachment: null },
            { id: "n3", body: "after-failed-base", attachment: null },
        ],
        isWalFailed: true,
        notesAfterWalFail: [
            { id: "w1", body: "before-wal-fail", attachment: null },
            { id: "w2", body: "during-wal-fail", attachment: null },
            { id: "w3", body: "after-wal-fail", attachment: null },
        ],
    });
});

test("yield during busy WAL checkpoint", async () => {
    // open a WAL-mode database, write a row, and hold an async reader open for 30 ms
    const host = testHost();
    const root = await host.files.makeTemporaryDirectory("destack-ckpt-yield-");
    onTestFinished(() => host.files.remove(root, { recursive: true, force: true }));
    const databasePath = join(root, "main.sqlite");
    const writer = new Database(databasePath);
    writer.run("PRAGMA journal_mode = WAL");
    writer.run("CREATE TABLE item (id TEXT PRIMARY KEY)");
    writer.run("INSERT INTO item (id) VALUES ('one')");
    const reader = new Database(databasePath);
    reader.run("BEGIN");
    reader.query("SELECT id FROM item").all();
    // write a second frame so RESTART checkpoint must wait for the reader to finish
    writer.run("INSERT INTO item (id) VALUES ('two')");

    let isReaderReleased = false;
    const release = host.clock.sleep(30).then(() => {
        reader.run("COMMIT");
        reader.close();
        isReaderReleased = true;
    });
    const startedAt = host.clock.now();
    const isCheckpointed = await checkpointDatabase(databasePath, "RESTART", host.clock);
    const elapsedMilliseconds = host.clock.now() - startedAt;
    await release;
    writer.close();

    expect({
        isCheckpointed,
        isReaderReleased,
        stayedResponsive: elapsedMilliseconds < 1000,
    }).toEqual({
        isCheckpointed: true,
        isReaderReleased: true,
        stayedResponsive: true,
    });
});
