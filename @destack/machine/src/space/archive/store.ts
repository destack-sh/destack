import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { Bucket, type BucketFileBody } from "@destack/bucket";
import { BucketError } from "@destack/bucket/error";
import { Wal } from "@destack/db/sqlite";
import { FileSystemError, Pipe, type Compression, type Environment } from "@destack/environment";
import { Digest, type Identifier, Retention, schema, Uuid } from "@destack/schema";
import type { TelemetryScope } from "@destack/telemetry";
import { MachineError } from "../../error/index.ts";
import {
    SPACE_ARCHIVE_FORMAT,
    type SpaceArchiveSnapshot,
    type SpaceArchiveDatabase,
    type SpaceArchiveEntry,
    SpaceArchiveIndex,
    SpacePosition,
    SpaceSource,
} from "./source.ts";
import { SpaceArchiveWal, type SpaceArchiveCursor, type SpaceArchiveFrameSet } from "./wal.ts";

/** The compression of an archive's bases and segments. */
const ARCHIVE_COMPRESSION = "zstd";

/** Wait after marking `closing` before unilateral takeover: 15 s lease + 5 s clock/pause margin. */
export const TAKEOVER_WAIT_MILLISECONDS = 20_000;

/** Concurrent S3 segment downloads during archive restore. */
const RESTORE_SEGMENT_CONCURRENCY = 8;

/** Maximum uncompressed WAL bytes buffered per restore checkpoint batch (16 MiB). */
const RESTORE_WAL_BATCH_BYTES = 16 * 1024 * 1024;

/** Retention window for prior base archives and moved space archives (24 hours). */
export const ARCHIVE_RETENTION_MILLISECONDS = 24 * 60 * 60 * 1000;

/** Retention window for deleted space archives and their files (30 days). */
export const DELETED_RETENTION_MILLISECONDS = Retention.month.days * 24 * 60 * 60 * 1000;

/** Grace window preserving unreferenced blobs and packs past archive retention (25 hours). */
export const ARCHIVE_GRACE_MILLISECONDS = ARCHIVE_RETENTION_MILLISECONDS + 60 * 60 * 1000;

/** Prefix of all space database archives in the regional bucket. */
const ARCHIVES_PREFIX = "archives";

/** Minimum part size for S3 multipart base uploads (8 MiB, above S3's 5 MiB floor). */
const MULTIPART_PART_BYTES = 8 * 1024 * 1024;

/** Empty index used before a space publishes its first base. */
const EMPTY_INDEX: SpaceArchiveIndex = {
    format: SPACE_ARCHIVE_FORMAT.current,
    current: null,
    staged: null,
    history: [],
};

/** Concurrency limiter bounding simultaneous archive operations. */
export class Semaphore {
    /** Maximum tasks allowed to run at once. */
    readonly #limit: number;
    /** Number of tasks currently running. */
    #active = 0;
    /** Queued resolvers waiting for an active task to finish. */
    readonly #waiters: (() => void)[] = [];

    /** Create a limiter capped at `limit` concurrent runs. */
    constructor(limit: number) {
        this.#limit = limit;
    }

    /** Run `task` once fewer than `limit` tasks are active, unless a signal aborts the wait. */
    async run<Value>(task: () => Promise<Value>, signal?: AbortSignal): Promise<Value> {
        // wait until a running task hands over its permit when at the concurrency limit
        signal?.throwIfAborted();
        if (this.#active >= this.#limit) {
            await this.#wait(signal);
        } else {
            this.#active += 1;
        }
        try {
            // release a permit that arrives with the abort
            signal?.throwIfAborted();

            return await task();
        } finally {
            const next = this.#waiters.shift();
            if (next !== undefined) {
                next();
            } else {
                this.#active -= 1;
            }
        }
    }

    /** Wait for the permit of a running task, or leave the queue once a signal aborts. */
    async #wait(signal: AbortSignal | undefined): Promise<void> {
        // leave the queue unless the permit is here
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        const leave = () => {
            const index = this.#waiters.indexOf(resolve);
            if (index !== -1) {
                this.#waiters.splice(index, 1);
                reject(signal?.reason);
            }
        };

        // join the queue
        this.#waiters.push(resolve);
        signal?.addEventListener("abort", leave, { once: true });
        try {
            await promise;
        } finally {
            signal?.removeEventListener("abort", leave);
        }
    }
}

/** Bucket storage for one space's main and extra SQLite database archives. */
export class SpaceArchiveStore {
    /** Persistent SQLite WAL handle manager for this space. */
    readonly wal: SpaceArchiveWal;
    /** Regional bucket storing bases, segments, and `index.json`. */
    readonly #bucket: Bucket;
    /** Host environment providing files, crypto, clock, and randomness. */
    readonly #environment: Environment<"files">;
    /** Identifier of the archived space. */
    readonly #spaceId: Identifier<"space">;
    /** Optional semaphore bounding concurrent base compressions. */
    readonly #semaphore: Semaphore | undefined;

    /** Create a bucket archive client bound to one space. */
    constructor(
        bucket: Bucket,
        environment: Environment<"files">,
        spaceId: Identifier<"space">,
        semaphore?: Semaphore,
    ) {
        // bind bucket, environment, space id, WAL manager, and optional concurrency semaphore
        this.#bucket = bucket;
        this.#environment = environment;
        this.#spaceId = spaceId;
        this.#semaphore = semaphore;
        this.wal = new SpaceArchiveWal(environment, spaceId);
    }

    /** Key of this space's archive index. */
    get indexKey(): string {
        return `${ARCHIVES_PREFIX}/${this.#spaceId}/index.json`;
    }

    /** Key of one compressed database base object. */
    baseKey(epoch: number, baseSequence: number, baseId: string): string {
        return `${ARCHIVES_PREFIX}/${this.#spaceId}/${epoch}/${baseSequence}/${baseId}.zst`;
    }

    /** Prefix containing all multi-database segment objects for one base generation. */
    segmentPrefix(epoch: number, baseSequence: number): string {
        return `${ARCHIVES_PREFIX}/${this.#spaceId}/${epoch}/${baseSequence}/segments/`;
    }

    /** Key of one numbered multi-database segment object (`0000000001.seg.zst`). */
    segmentKey(epoch: number, baseSequence: number, sequence: number): string {
        return `${this.segmentPrefix(epoch, baseSequence)}${String(sequence).padStart(10, "0")}.seg.zst`;
    }

    /** Check `index.json` metadata via one HEAD request, null when absent. */
    async head(): Promise<{ readonly etag: string } | null> {
        const metadata = await this.#bucket.head(this.indexKey);

        return metadata === null ? null : { etag: metadata.etag };
    }

    /** Read `index.json` and its ETag from the regional bucket, null when absent. */
    async read(): Promise<SpaceArchiveSnapshot | null> {
        // fetch and parse index.json from the regional bucket
        const object = await this.#bucket.get(this.indexKey);
        if (object === null) {
            return null;
        }
        const index = SpaceArchiveIndex.parse(JSON.parse(await object.text()));

        return { index, etag: object.etag };
    }

    /** Read the bucket index and promote any staged entry matching `epoch`. */
    async readForPrimary(epoch: number): Promise<SpaceArchiveSnapshot | null> {
        // read the current index and promote any staged entry for this epoch
        const current = await this.read();
        if (current === null) {
            return null;
        }
        if (current.index.staged?.position.epoch === epoch) {
            return await this.promote(epoch, current);
        }

        return current;
    }

    /** Decide where this space opens from, restoring and promoting a bucket archive when needed. */
    async open(options: {
        readonly placement: Parameters<typeof SpaceSource.of>[0]["placement"];
        readonly file: SpacePosition | null;
        readonly snapshot: SpaceArchiveSnapshot | null;
        readonly mainPath: string;
        readonly spaceDirectory: string;
        readonly extraDestination: (name: string) => string;
        readonly scope?: TelemetryScope;
        readonly prepare: (stagedPath: string, entry: SpaceArchiveEntry) => Promise<void>;
    }): Promise<{
        readonly source: SpaceSource;
        readonly snapshot: SpaceArchiveSnapshot | null;
        readonly canResumeDirectly: boolean;
    }> {
        // decide source from placement, local file position, and bucket index
        const { placement, file, mainPath, spaceDirectory, extraDestination, scope, prepare } =
            options;
        let { snapshot } = options;
        let source = SpaceSource.of({
            spaceId: this.#spaceId,
            placement,
            file,
            index: snapshot?.index ?? null,
        });

        // restore from bucket archive and promote staged transfer entries before serving
        if (source.kind === "archive" && placement !== null) {
            // complete two-step closing takeover before restoring when advancing epochs unplanned
            let restoredSource = source;
            if (
                snapshot !== null &&
                snapshot.index.current !== null &&
                !restoredSource.isStaged &&
                placement.epoch > snapshot.index.current.position.epoch
            ) {
                snapshot = (await this.markClosing(placement.epoch)) ?? snapshot;
                const closing = snapshot.index.closing;
                const currentEpoch = snapshot.index.current?.position.epoch ?? 0;
                const isTakeoverReady =
                    currentEpoch >= placement.epoch ||
                    closing === undefined ||
                    closing.epoch > placement.epoch ||
                    closing.isConfirmed === true ||
                    this.#environment.clock.now() - closing.markedAt >= TAKEOVER_WAIT_MILLISECONDS;
                if (!isTakeoverReady) {
                    throw MachineError.of(
                        "SPACE_UNAVAILABLE",
                        `space '${this.#spaceId}' is unavailable: waiting for previous owner to close`,
                        { retryAfter: 1000 },
                    );
                }
                const refreshed = SpaceSource.of({
                    spaceId: this.#spaceId,
                    placement,
                    file,
                    index: snapshot.index,
                });
                if (refreshed.kind === "archive") {
                    restoredSource = refreshed;
                }
            }
            const hasDiscardedLocal = restoredSource.discardedLocal !== undefined;
            const replaced = await this.restore({
                entry: restoredSource.entry,
                mainPath,
                spaceDirectory,
                extraDestination,
                retainReplaced: hasDiscardedLocal,
                ...(scope === undefined ? {} : { scope }),
                prepare: (stagedPath) => prepare(stagedPath, restoredSource.entry),
            });
            if (restoredSource.discardedLocal !== undefined) {
                scope?.log.warn("destack.space.archive.discarded_local", {
                    "destack.space.id": this.#spaceId,
                    "destack.archive.local_epoch": restoredSource.discardedLocal.epoch,
                    "destack.archive.local_sequence": restoredSource.discardedLocal.sequence,
                    "destack.archive.epoch": restoredSource.entry.position.epoch,
                    "destack.archive.sequence": restoredSource.entry.position.sequence,
                    "destack.archive.discarded_milliseconds": Math.max(
                        0,
                        this.#environment.clock.now() - restoredSource.entry.createdAt,
                    ),
                    "destack.placement.epoch": placement.epoch,
                    "destack.archive.replaced_paths": replaced.join(","),
                });
            }
            if (restoredSource.isStaged && snapshot !== null) {
                snapshot = await this.promote(placement.epoch, snapshot);
            }

            return { source: restoredSource, snapshot, canResumeDirectly: false };
        }

        // allow direct WAL resume only when a clean-close mark matches the bucket and the WAL is empty
        let canResumeDirectly = false;
        if (
            source.kind === "file" &&
            placement !== null &&
            file !== null &&
            snapshot?.index.current !== null &&
            snapshot?.index.current !== undefined &&
            snapshot.index.current.position.epoch === placement.epoch &&
            snapshot.index.current.position.sequence === file.sequence
        ) {
            const cleanMark = await this.readCleanMark(mainPath, scope);
            const walPath = `${mainPath}-wal`;
            canResumeDirectly =
                cleanMark !== null &&
                cleanMark.epoch === placement.epoch &&
                cleanMark.sequence === file.sequence &&
                (!(await this.#environment.files.exists(walPath)) ||
                    (await this.#environment.files.stat(walPath)).size === 0);
        }

        return { source, snapshot, canResumeDirectly };
    }

    /** Record that all local database bytes through `position` are safely archived. */
    async writeCleanMark(mainPath: string, position: SpacePosition): Promise<void> {
        // write the position mark and sync both the file and its parent directory
        const markPath = `${mainPath}.clean`;
        await this.#environment.files.writeTextFile(markPath, JSON.stringify(position));
        await this.#environment.files.sync(markPath, "device");
        await this.#environment.files.sync(dirname(mainPath), "device");
    }

    /** Remove the clean-archive mark and sync its directory before the first write. */
    async clearCleanMark(mainPath: string): Promise<void> {
        await this.#environment.files.remove(`${mainPath}.clean`, { force: true });
        await this.#environment.files.sync(dirname(mainPath), "device");
    }

    /** Read the clean-archive mark written at the last clean close, null when absent. */
    async readCleanMark(mainPath: string, scope?: TelemetryScope): Promise<SpacePosition | null> {
        // parse the clean mark file, capturing corruption while treating absence as null
        const markPath = `${mainPath}.clean`;
        try {
            return SpacePosition.parse(
                JSON.parse(await this.#environment.files.readTextFile(markPath)),
            );
        } catch (error) {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return null;
            }
            scope?.captureException(error, { isEscaped: true });

            return null;
        }
    }

    /** Upload compressed base files for main and extras and publish `index.json` via ETag CAS. */
    async base(options: {
        readonly position: SpacePosition;
        readonly databases: readonly { readonly name: string; readonly filePath: string }[];
        readonly mode: "current" | "staged";
        readonly expected: SpaceArchiveSnapshot | null;
        readonly tag?: "deleted" | "moved";
        readonly confirmClosing?: number;
        readonly onCursors?: (cursors: Map<string, SpaceArchiveCursor>) => void;
    }): Promise<{
        readonly snapshot: SpaceArchiveSnapshot;
        readonly entry: SpaceArchiveEntry;
        readonly baseCursors: Map<string, SpaceArchiveCursor>;
    }> {
        // verify monotonic position against the known index before uploading
        const { clock, random } = this.#environment;
        const { position, mode, expected, tag } = options;
        if (
            mode === "current" &&
            expected?.index.current !== null &&
            expected?.index.current !== undefined &&
            SpacePosition.compare(position, expected.index.current.position) < 0
        ) {
            throw MachineError.of(
                "ARCHIVE_CONFLICT",
                `cannot write base for space '${this.#spaceId}': position (${position.epoch}:${position.sequence}) is behind bucket (${expected.index.current.position.epoch}:${expected.index.current.position.sequence})`,
            );
        }

        // snapshot and compress each database file under the concurrency semaphore
        const uploaded: SpaceArchiveDatabase[] = [];
        const baseCursors = new Map<string, SpaceArchiveCursor>();
        for (const database of options.databases) {
            const baseId = Uuid.v4(random);
            const key = this.baseKey(position.epoch, position.sequence, baseId);
            const { bytes, sha256, cursor } = await this.#snapshotAndUpload(database.filePath, key);
            uploaded.push({ name: database.name, base: baseId, bytes, sha256 });
            baseCursors.set(database.name, cursor);
        }
        options.onCursors?.(baseCursors);

        // build entry and publish directly via ETag compare-and-set
        const entry: SpaceArchiveEntry = {
            position,
            baseSequence: position.sequence,
            createdAt: clock.now(),
            ...(tag === undefined ? {} : { tag }),
            databases: uploaded,
        };
        const prior = expected?.index ?? EMPTY_INDEX;
        const snapshot = await this.#publishWithRetention(
            prior,
            mode === "staged"
                ? { current: prior.current, staged: entry }
                : { current: entry, staged: null },
            expected?.etag ?? null,
            options.confirmClosing,
        );

        return { snapshot, entry, baseCursors };
    }

    /** Mark `index.json` closing for `epoch` via ETag CAS before taking over. */
    async markClosing(epoch: number): Promise<SpaceArchiveSnapshot | null> {
        // retry CAS on concurrent update; skip if the archive is absent or already at epoch
        const { clock, crypto } = this.#environment;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const snapshot = await this.read();
            if (snapshot === null) {
                return null;
            }
            const currentEpoch = snapshot.index.current?.position.epoch ?? 0;
            if (currentEpoch >= epoch) {
                return snapshot;
            }
            if (snapshot.index.closing !== undefined && snapshot.index.closing.epoch >= epoch) {
                return snapshot;
            }
            const nextIndex: SpaceArchiveIndex = {
                ...snapshot.index,
                closing: { epoch, markedAt: clock.now() },
            };
            try {
                const etag = await this.#putIndex(nextIndex, snapshot.etag, crypto);

                return { index: nextIndex, etag };
            } catch (error) {
                if (attempt < 2 && MachineError.is(error, "ARCHIVE_CONFLICT")) {
                    continue;
                }
                throw error;
            }
        }

        return await this.read();
    }

    /** Confirm `closing` after the departing owner has refused writes and flushed its final WAL. */
    async confirmClosing(
        epoch: number,
        expected: SpaceArchiveSnapshot,
    ): Promise<SpaceArchiveSnapshot> {
        // write isConfirmed via ETag CAS so the incoming owner can promote without waiting 20 s
        const closing = expected.index.closing;
        if (closing === undefined || closing.epoch !== epoch || closing.isConfirmed === true) {
            return expected;
        }
        const nextIndex: SpaceArchiveIndex = {
            ...expected.index,
            closing: { ...closing, isConfirmed: true },
        };
        const etag = await this.#putIndex(nextIndex, expected.etag, this.#environment.crypto);

        return { index: nextIndex, etag };
    }

    /** Promote a staged entry at `epoch` to `current` via ETag CAS before serving. */
    async promote(epoch: number, expected: SpaceArchiveSnapshot): Promise<SpaceArchiveSnapshot> {
        // verify staged entry matches expected epoch, then publish directly via ETag CAS
        if (expected.index.staged === null || expected.index.staged.position.epoch !== epoch) {
            throw MachineError.of(
                "ARCHIVE_CONFLICT",
                `cannot promote space '${this.#spaceId}': staged archive at epoch ${epoch} is absent or changed`,
            );
        }

        return await this.#publishWithRetention(
            expected.index,
            { current: expected.index.staged, staged: null },
            expected.etag,
        );
    }

    /** Upload one multi-database WAL segment and advance `current.position` via ETag CAS. */
    async segment(options: {
        readonly expected: SpaceArchiveSnapshot;
        readonly position: SpacePosition;
        readonly frames: readonly SpaceArchiveFrameSet[];
        readonly confirmClosing?: number;
    }): Promise<{
        readonly snapshot: SpaceArchiveSnapshot;
        readonly entry: SpaceArchiveEntry;
        readonly bytes: number;
    }> {
        // require a current entry on the expected snapshot
        const current = options.expected.index.current;
        if (current === null) {
            throw MachineError.of(
                "ARCHIVE_CONFLICT",
                `cannot advance index for space '${this.#spaceId}': current archive is absent`,
            );
        }

        // pack and compress the multi-database WAL segment
        const { compression, crypto } = this.#environment;
        const packed = new Blob([SpaceArchiveWal.pack(options.frames)]).stream();
        const compressed = new Uint8Array(
            await new Response(
                Pipe.through(packed, compression.compress(ARCHIVE_COMPRESSION)),
            ).arrayBuffer(),
        );
        const sha256 = await Digest.of(compressed, crypto);
        const key = this.segmentKey(
            current.position.epoch,
            current.baseSequence,
            options.position.sequence,
        );

        // write segment idempotently (a retry sends identical bytes under the same key)
        try {
            await this.#bucket.put(key, compressed, {
                httpMetadata: { contentType: "application/zstd" },
                customMetadata: { sha256 },
                onlyIf: { etagDoesNotMatch: "*" },
            });
        } catch (error) {
            if (!BucketError.is(error, "PRECONDITION_BLOCKED")) {
                throw error;
            }
            const existingSegment = await this.#bucket.head(key);
            if (existingSegment?.customMetadata?.["sha256"] !== sha256) {
                throw MachineError.of(
                    "ARCHIVE_CONFLICT",
                    `cannot write segment '${key}': conflicting bytes already exist`,
                );
            }
        }

        // advance current.position (and optionally confirm closing) in one atomic index.json CAS
        const entry: SpaceArchiveEntry = { ...current, position: options.position };
        const closing = options.expected.index.closing;
        const confirmedClosing =
            options.confirmClosing !== undefined && closing?.epoch === options.confirmClosing
                ? { ...closing, isConfirmed: true }
                : closing;
        const nextIndex: SpaceArchiveIndex = {
            ...options.expected.index,
            current: entry,
            ...(confirmedClosing === undefined ? {} : { closing: confirmedClosing }),
        };
        const etag = await this.#putIndex(nextIndex, options.expected.etag, crypto);

        return { snapshot: { index: nextIndex, etag }, entry, bytes: compressed.byteLength };
    }

    /** Restore a space's databases from `entry`, returning any set-aside `.earlier-*` paths. */
    async restore(options: {
        readonly entry: SpaceArchiveEntry;
        readonly mainPath: string;
        readonly spaceDirectory: string;
        readonly extraDestination?: (name: string) => string;
        readonly prepare?: (stagedMain: string) => Promise<void>;
        readonly retainReplaced?: boolean;
        readonly scope?: TelemetryScope;
    }): Promise<readonly string[]> {
        // close persistent handles before replacing database files on disk
        this.wal.closeAll();

        // prepare an isolated staging directory after sweeping any orphaned .restore-* dirs under the space lock
        const { files, random, clock, compression } = this.#environment;
        const { entry, mainPath, spaceDirectory } = options;
        const runRestore = async (): Promise<readonly string[]> => {
            // sweep orphaned .restore-* and .snapshot-* leftovers under the space lock, then stage
            await sweepSpaceDirectory(files, spaceDirectory, undefined, options.scope);
            const stagingDirectory = join(spaceDirectory, `.restore-${Uuid.v4(random)}`);
            const stagedPaths = new Map<string, string>();
            await files.mkdir(stagingDirectory, { recursive: true });

            // download bases, replay segments, run prepare hook, and swap files into place
            try {
                // stream-download and decompress every base database file into staging
                for (const database of entry.databases) {
                    const key = this.baseKey(
                        entry.position.epoch,
                        entry.baseSequence,
                        database.base,
                    );
                    const object = await this.#bucket.get(key);
                    if (object === null) {
                        throw MachineError.of(
                            "ARCHIVE_BROKEN",
                            `cannot restore space '${this.#spaceId}': missing base '${key}'`,
                        );
                    }
                    const stagedPath =
                        database.name === ""
                            ? join(stagingDirectory, "main.sqlite")
                            : join(stagingDirectory, database.name);
                    await files.mkdir(dirname(stagedPath), { recursive: true });
                    await streamDownloadBase(
                        object,
                        stagedPath,
                        this.#environment,
                        this.#spaceId,
                        database.sha256,
                    );
                    stagedPaths.set(database.name, stagedPath);
                }

                // download every contiguous segment and batch WAL frames per DB for one checkpoint
                const pendingWal = new Map<
                    string,
                    { readonly target: string; readonly segments: Uint8Array[]; lastKey: string }
                >();
                // download segments in concurrent batches and checkpoint whenever buffered WAL reaches 16 MiB
                const flushWalBatch = async () => {
                    for (const { target, segments, lastKey } of pendingWal.values()) {
                        await files.writeFile(`${target}-wal`, Wal.combineStandalone(segments));
                        SpaceArchiveWal.checkpointTruncate(target, this.#spaceId, lastKey);
                        await SpaceArchiveWal.removeSiblings(files, target);
                    }
                    pendingWal.clear();
                    bufferedWalBytes = 0;
                };
                let bufferedWalBytes = 0;
                for (
                    let batchStart = entry.baseSequence + 1;
                    batchStart <= entry.position.sequence;
                    batchStart += RESTORE_SEGMENT_CONCURRENCY
                ) {
                    const batchEnd = Math.min(
                        entry.position.sequence,
                        batchStart + RESTORE_SEGMENT_CONCURRENCY - 1,
                    );
                    const batchSequences = Array.from(
                        { length: batchEnd - batchStart + 1 },
                        (_, offset) => batchStart + offset,
                    );
                    const fetched = await Promise.all(
                        batchSequences.map(async (sequence) => {
                            // fetch and verify one WAL segment from the bucket
                            const key = this.segmentKey(
                                entry.position.epoch,
                                entry.baseSequence,
                                sequence,
                            );
                            const object = await this.#bucket.get(key);
                            if (object === null) {
                                throw MachineError.of(
                                    "ARCHIVE_BROKEN",
                                    `cannot restore space '${this.#spaceId}': missing segment '${key}'`,
                                );
                            }
                            const compressed = new Uint8Array(await object.arrayBuffer());
                            const expectedSha = object.customMetadata?.["sha256"];
                            if (expectedSha === undefined) {
                                throw MachineError.of(
                                    "ARCHIVE_BROKEN",
                                    `cannot restore space '${this.#spaceId}': segment '${key}' is missing sha256`,
                                );
                            }
                            const actualSha = await Digest.of(compressed, this.#environment.crypto);
                            if (actualSha !== expectedSha) {
                                throw MachineError.of(
                                    "ARCHIVE_BROKEN",
                                    `cannot restore space '${this.#spaceId}': segment '${key}' checksum mismatch`,
                                );
                            }
                            const packed = Pipe.through(
                                new Blob([compressed]).stream(),
                                compression.decompress(ARCHIVE_COMPRESSION),
                            );
                            const frameSets = SpaceArchiveWal.unpack(
                                await new Response(packed).bytes(),
                            );

                            return { key, frameSets };
                        }),
                    );
                    for (const { key, frameSets } of fetched) {
                        for (const set of frameSets) {
                            const target = stagedPaths.get(set.name);
                            if (target === undefined) {
                                throw MachineError.of(
                                    "ARCHIVE_BROKEN",
                                    `cannot restore space '${this.#spaceId}': segment '${key}' names unknown database '${set.name}'`,
                                );
                            }
                            const batch = pendingWal.get(set.name) ?? {
                                target,
                                segments: [],
                                lastKey: key,
                            };
                            batch.segments.push(set.walBytes);
                            batch.lastKey = key;
                            pendingWal.set(set.name, batch);
                            bufferedWalBytes += set.walBytes.byteLength;
                        }
                        if (bufferedWalBytes >= RESTORE_WAL_BATCH_BYTES) {
                            await flushWalBatch();
                        }
                    }
                }
                if (pendingWal.size > 0) {
                    await flushWalBatch();
                }

                // run prepare hook on staged main (migrations, renew log, stamp position)
                const stagedMain = stagedPaths.get("");
                if (stagedMain === undefined) {
                    throw MachineError.of(
                        "ARCHIVE_BROKEN",
                        `cannot restore space '${this.#spaceId}': main database missing from archive entry`,
                    );
                }
                if (options.prepare !== undefined) {
                    await options.prepare(stagedMain);
                    const handle = new Database(stagedMain);
                    try {
                        handle.run("PRAGMA wal_checkpoint(TRUNCATE)");
                    } finally {
                        handle.close();
                    }
                    await SpaceArchiveWal.removeSiblings(files, stagedMain);
                }

                // swap extra databases first, then main last, and clean set-aside files
                const stamp = `${entry.position.epoch}-${entry.position.sequence}-${clock.now()}`;
                const replaced: string[] = [];
                for (const [name, stagedPath] of stagedPaths) {
                    if (name === "") {
                        continue;
                    }
                    const destination =
                        options.extraDestination?.(name) ?? join(spaceDirectory, name);
                    replaced.push(...(await swapFile(files, stagedPath, destination, stamp)));
                }
                if (await files.exists(mainPath)) {
                    options.scope?.log.warn("destack.space.archive.replaced", {
                        "destack.space.id": this.#spaceId,
                        "destack.archive.epoch": entry.position.epoch,
                        "destack.archive.sequence": entry.position.sequence,
                    });
                }
                replaced.push(...(await swapFile(files, stagedMain, mainPath, stamp)));

                // retain discarded-local set-aside files for 30 d, pruning expired older ones
                if (options.retainReplaced === true) {
                    await sweepSpaceDirectory(
                        files,
                        dirname(mainPath),
                        clock.now() - DELETED_RETENTION_MILLISECONDS,
                        options.scope,
                    );
                }
                // remove set-aside files once the archive has everything in them
                else {
                    for (const earlier of replaced) {
                        try {
                            await files.remove(earlier, { force: true });
                        } catch (error) {
                            options.scope?.log.warn("destack.space.archive.cleanup_failed", {
                                "destack.space.id": this.#spaceId,
                                "destack.archive.path": earlier,
                                "error.message":
                                    error instanceof Error ? error.message : String(error),
                            });
                        }
                    }
                }

                return replaced;
            } finally {
                try {
                    await files.remove(stagingDirectory, { recursive: true, force: true });
                } catch (error) {
                    options.scope?.log.warn("destack.space.archive.cleanup_failed", {
                        "destack.space.id": this.#spaceId,
                        "destack.archive.path": stagingDirectory,
                        "error.message": error instanceof Error ? error.message : String(error),
                    });
                }
            }
        };

        return this.#semaphore === undefined
            ? await runRestore()
            : await this.#semaphore.run(runRestore);
    }

    /** Purge deleted spaces past 30 d and moved spaces past 24 h, marking `purgeAt` first. */
    static async purge(
        bucket: Bucket,
        environment: Environment<"files">,
        isPlaced: (spaceId: Identifier<"space">) => Promise<boolean>,
    ): Promise<{ readonly purgedSpaces: number; readonly deletedObjects: number }> {
        // list only space prefixes via delimiter '/' instead of scanning every segment object
        const now = environment.clock.now();
        const prefixes = await listSpacePrefixes(bucket, `${ARCHIVES_PREFIX}/`);
        let purgedSpaces = 0;
        let deletedObjects = 0;

        // purge expired deleted or moved spaces after marking purgeAt via ETag CAS
        for (const prefix of prefixes) {
            const raw = prefix.slice(ARCHIVES_PREFIX.length + 1, -1);
            const parsed = schema.identifier("space").safeParse(raw);
            if (!parsed.success) {
                continue;
            }
            const spaceId = parsed.data;
            const store = new SpaceArchiveStore(bucket, environment, spaceId);
            const read = await store.read();
            if (read === null || read.index.current === null) {
                continue;
            }
            const { current } = read.index;
            if (current.tag === undefined) {
                continue;
            }
            const retention =
                current.tag === "deleted"
                    ? DELETED_RETENTION_MILLISECONDS
                    : ARCHIVE_RETENTION_MILLISECONDS;
            if (now - current.createdAt < retention || (await isPlaced(spaceId))) {
                continue;
            }
            // mark purgeAt via ETag CAS so a returning space cannot restore mid-purge
            try {
                await store.#putIndex(
                    { ...read.index, current: { ...current, purgeAt: now } },
                    read.etag,
                    environment.crypto,
                );
            } catch (error) {
                if (MachineError.is(error, "ARCHIVE_CONFLICT")) {
                    continue;
                }
                throw error;
            }
            // delete blobs and buckets for deleted spaces only (moved spaces may share the bucket), then archives with index.json last
            const dataPrefixes =
                current.tag === "deleted" ? [`blobs/${spaceId}/`, `buckets/${spaceId}/`] : [];
            for (const dataPrefix of dataPrefixes) {
                const dataKeys = await listAllKeys(bucket, dataPrefix);
                if (dataKeys.length > 0) {
                    await bucket.delete(dataKeys);
                    deletedObjects += dataKeys.length;
                }
            }
            const archiveKeys = await listAllKeys(bucket, `${ARCHIVES_PREFIX}/${spaceId}/`);
            const indexKey = store.indexKey;
            const nonIndexKeys = archiveKeys.filter((key) => key !== indexKey);
            if (nonIndexKeys.length > 0) {
                await bucket.delete(nonIndexKeys);
                deletedObjects += nonIndexKeys.length;
            }
            if (archiveKeys.includes(indexKey)) {
                await bucket.delete([indexKey]);
                deletedObjects += 1;
            }
            purgedSpaces += 1;
        }

        return { purgedSpaces, deletedObjects };
    }

    /** Publish a new current/staged index via ETag CAS and delete expired >24 h history objects. */
    async #publishWithRetention(
        prior: SpaceArchiveIndex,
        next: {
            readonly current: SpaceArchiveEntry | null;
            readonly staged: SpaceArchiveEntry | null;
        },
        expectedEtag: string | null,
        confirmClosing?: number,
    ): Promise<SpaceArchiveSnapshot> {
        // retain prior entries within 24 h of replacement and drop older ones
        const now = this.#environment.clock.now();
        const candidates =
            next.current !== prior.current && prior.current !== null
                ? [{ ...prior.current, replacedAt: now }, ...prior.history]
                : prior.history;
        const history = candidates.filter(
            (each) => now - (each.replacedAt ?? each.createdAt) < ARCHIVE_RETENTION_MILLISECONDS,
        );
        const dropped = candidates.filter(
            (each) => now - (each.replacedAt ?? each.createdAt) >= ARCHIVE_RETENTION_MILLISECONDS,
        );
        const currentEpoch = next.current?.position.epoch ?? 0;
        const closing =
            prior.closing !== undefined && prior.closing.epoch > currentEpoch
                ? confirmClosing !== undefined && prior.closing.epoch === confirmClosing
                    ? { ...prior.closing, isConfirmed: true }
                    : prior.closing
                : undefined;
        const index: SpaceArchiveIndex = {
            format: SPACE_ARCHIVE_FORMAT.current,
            current: next.current,
            staged: next.staged,
            history,
            ...(closing === undefined ? {} : { closing }),
        };
        const etag = await this.#putIndex(index, expectedEtag, this.#environment.crypto);
        for (const entry of dropped) {
            const prefix = `${ARCHIVES_PREFIX}/${this.#spaceId}/${entry.position.epoch}/${entry.baseSequence}/`;
            const keys = await listAllKeys(this.#bucket, prefix);
            if (keys.length > 0) {
                await this.#bucket.delete(keys);
            }
        }

        return { index, etag };
    }

    /** Snapshot a SQLite database locally, release the read mark, then stream-compress to S3. */
    async #snapshotAndUpload(
        sourcePath: string,
        key: string,
    ): Promise<{
        readonly bytes: number;
        readonly sha256: string;
        readonly cursor: SpaceArchiveCursor;
    }> {
        const { files, random, compression } = this.#environment;
        const run = async () => {
            // copy under a short read mark so S3 upload latency never blocks WAL truncation
            const started = await this.wal.start(sourcePath, 50);
            if (started === null) {
                throw MachineError.of(
                    "ARCHIVE_UNAVAILABLE",
                    `archive '${this.#spaceId}' is unavailable: database checkpoint is busy`,
                );
            }
            const snapshotPath = `${sourcePath}.snapshot-${Uuid.v4(random)}`;
            try {
                try {
                    await files.copyFile(sourcePath, snapshotPath);
                } finally {
                    started.release();
                }
                await using snapshot = await files.open(snapshotPath, { read: true });
                const { size } = await snapshot.stat();
                const sha256 = await streamUploadBase(
                    this.#bucket,
                    key,
                    snapshot.readable(),
                    compression,
                );

                return { bytes: size, sha256, cursor: started.cursor };
            } finally {
                await files.remove(snapshotPath, { force: true }).catch(() => {});
            }
        };

        return this.#semaphore === undefined ? await run() : await this.#semaphore.run(run);
    }

    /** Write `index.json` guarded by ETag CAS. */
    async #putIndex(
        index: SpaceArchiveIndex,
        expectedEtag: string | null,
        crypto: Environment["crypto"],
    ): Promise<string> {
        const body = JSON.stringify(index);
        const sha256 = await Digest.of(new TextEncoder().encode(body), crypto);
        try {
            const written = await this.#bucket.put(this.indexKey, body, {
                httpMetadata: { contentType: "application/json" },
                customMetadata: { sha256 },
                onlyIf:
                    expectedEtag === null
                        ? { etagDoesNotMatch: "*" }
                        : { etagMatches: expectedEtag },
            });

            return written.etag;
        } catch (error) {
            if (BucketError.is(error, "PRECONDITION_BLOCKED")) {
                throw MachineError.of(
                    "ARCHIVE_CONFLICT",
                    `cannot update index for space '${this.#spaceId}': changed concurrently`,
                );
            }
            throw error;
        }
    }
}

/** List space-level prefixes (`archives/<spaceId>/`) using S3 delimiter grouping. */
async function listSpacePrefixes(bucket: Bucket, prefix: string): Promise<string[]> {
    const prefixes: string[] = [];
    let cursor: string | undefined;
    for (;;) {
        const page = await bucket.list({
            prefix,
            delimiter: "/",
            ...(cursor === undefined ? {} : { cursor }),
        });
        for (const delimited of page.delimitedPrefixes) {
            prefixes.push(delimited);
        }
        if (!page.truncated || page.cursor === undefined) {
            return prefixes;
        }
        cursor = page.cursor;
    }
}

/** Sweep orphaned staging or snapshot files and expired set-aside files. */
async function sweepSpaceDirectory(
    files: Environment<"files">["files"],
    directory: string,
    earlierCutoffMilliseconds?: number,
    scope?: TelemetryScope,
): Promise<void> {
    // list directory entries and remove orphaned staging/snapshot leftovers and expired set-aside files
    let entries: Awaited<ReturnType<typeof files.readDirectory>>;
    try {
        entries = await files.readDirectory(directory);
    } catch (error) {
        if (!FileSystemError.is(error, "FILE_NOT_FOUND")) {
            scope?.log.warn("destack.space.archive.cleanup_failed", {
                "destack.archive.path": directory,
                "error.message": error instanceof Error ? error.message : String(error),
            });
        }

        return;
    }
    for (const entry of entries) {
        const isOrphan = entry.name.startsWith(".restore-") || entry.name.includes(".snapshot-");
        const isEarlier =
            earlierCutoffMilliseconds !== undefined && entry.name.includes(".earlier-");
        if (!isOrphan && !isEarlier) {
            continue;
        }
        const path = join(directory, entry.name);
        try {
            if (isEarlier && !isOrphan) {
                const stat = await files.stat(path);
                if (stat.modifiedAt >= earlierCutoffMilliseconds) {
                    continue;
                }
            }
            await files.remove(path, { recursive: true, force: true });
        } catch (error) {
            scope?.log.warn("destack.space.archive.cleanup_failed", {
                "destack.archive.path": path,
                "error.message": error instanceof Error ? error.message : String(error),
            });
        }
    }
}

/** List every key under `prefix` across all bucket pages. */
async function listAllKeys(bucket: Bucket, prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let cursor: string | undefined;
    for (;;) {
        const page = await bucket.list({ prefix, ...(cursor === undefined ? {} : { cursor }) });
        for (const file of page.files) {
            keys.push(file.key);
        }
        if (!page.truncated || page.cursor === undefined) {
            return keys;
        }
        cursor = page.cursor;
    }
}

/** Move a staged database into `destination`, returning set-aside paths to delete once done. */
async function swapFile(
    files: Environment<"files">["files"],
    stagedPath: string,
    destination: string,
    stamp: string,
): Promise<string[]> {
    // set aside existing file and siblings before moving the restored file into place
    await files.mkdir(dirname(destination), { recursive: true });
    const replaced: string[] = [];
    for (const suffix of ["", "-wal", "-shm"]) {
        const target = `${destination}${suffix}`;
        const backup = `${destination}.earlier-${stamp}${suffix}`;
        try {
            await files.rename(target, backup);
            replaced.push(backup);
        } catch (error) {
            if (!FileSystemError.is(error, "FILE_NOT_FOUND")) {
                throw error;
            }
        }
    }
    await files.rename(stagedPath, destination);
    // flush the restored file and its parent directory to stable storage before serving
    await files.sync(destination);
    await files.sync(dirname(destination));

    return replaced;
}

/** Stream-compress a SQLite database through zstd into a single put or 8 MiB multipart upload. */
async function streamUploadBase(
    bucket: Bucket,
    key: string,
    readable: ReadableStream<Uint8Array>,
    compression: Compression,
): Promise<string> {
    // compress through zstd while hashing compressed chunks and uploading via Bucket.putStream
    const hash = createHash("sha256");
    const compressed = Pipe.through(readable, compression.compress(ARCHIVE_COMPRESSION));
    const hashed = async function* () {
        for await (const chunk of compressed) {
            hash.update(chunk);
            yield chunk;
        }
    };
    await Bucket.putStream(bucket, key, hashed(), {
        httpMetadata: { contentType: "application/zstd" },
        partBytes: MULTIPART_PART_BYTES,
    });

    return hash.digest("hex");
}

/** Stream-decompress a bucket base object through zstd directly into a staged file. */
async function streamDownloadBase(
    object: BucketFileBody,
    destination: string,
    { compression, files }: Pick<Environment<"files">, "compression" | "files">,
    spaceId: Identifier<"space">,
    recordedSha: string,
): Promise<void> {
    // hash compressed chunks while streaming through zstd directly into the staged file
    const hash = createHash("sha256");
    const hashed = async function* () {
        for await (const chunk of object.body) {
            hash.update(chunk);
            yield chunk;
        }
    };
    await using output = await files.open(destination, {
        write: true,
        create: true,
        truncate: true,
    });
    await Pipe.to(
        Pipe.through(hashed(), compression.decompress(ARCHIVE_COMPRESSION)),
        output.writable(),
    );

    // verify sha256 checksum after streaming finishes
    if (hash.digest("hex") !== recordedSha) {
        throw MachineError.of(
            "ARCHIVE_BROKEN",
            `cannot restore space '${spaceId}': base checksum mismatch`,
        );
    }
}
