import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { createZstdCompress, createZstdDecompress, zstdCompress, zstdDecompress } from "node:zlib";
import type { Bucket, BucketFileBody, MultipartUpload, UploadedPart } from "@destack/bucket";
import { BucketError } from "@destack/bucket/error";
import { FileSystemError, type Environment, type Semaphore } from "@destack/environment";
import { Digest, type Identifier, Retention, schema, Uuid } from "@destack/schema";
import type { TelemetryScope } from "@destack/telemetry";
import { MachineError } from "../../error/index.ts";
import {
    ARCHIVE_FORMAT,
    type SpaceArchiveDatabase,
    type SpaceArchiveEntry,
    SpaceArchiveIndex,
    SpacePosition,
    SpaceSource,
} from "./source.ts";
import { packSegments, unpackSegments, type WalCursor, type WalFrameSet } from "./wal.ts";
import { Wal, WAL_HEADER_BYTES } from "../wal.ts";

/** Async zstd compressor running on the native thread pool so serving stays unblocked. */
const compressZstd = promisify(zstdCompress);

/** Async zstd decompressor running on the native thread pool. */
const decompressZstd = promisify(zstdDecompress);

/** Retention window for prior base archives and moved space archives (24 hours). */
export const ARCHIVE_RETENTION_MILLISECONDS = 24 * 60 * 60 * 1000;

/** Retention window for deleted space archives and their files (30 days). */
export const DELETED_RETENTION_MILLISECONDS = Retention.month.days * 24 * 60 * 60 * 1000;

/** Grace window keeping unreferenced blobs and packs alive past archive retention (25 hours). */
export const ARCHIVE_GRACE_MILLISECONDS = ARCHIVE_RETENTION_MILLISECONDS + 60 * 60 * 1000;

/** Prefix of all space database archives in the regional bucket. */
const ARCHIVES_PREFIX = "archives";

/** Minimum part size for S3 multipart base uploads (8 MiB, above S3's 5 MiB floor). */
const MULTIPART_PART_BYTES = 8 * 1024 * 1024;

/** Bucket storage for one space's main and extra SQLite database archives. */
export class SpaceArchiveStore {
    /** Regional bucket storing bases, segments, and `index.json`. */
    readonly #bucket: Bucket;
    /** Host environment providing files, crypto, clock, and randomness. */
    readonly #environment: Environment<"files">;
    /** Identifier of the archived space. */
    readonly #spaceId: Identifier<"space">;
    /** Optional semaphore bounding concurrent base compressions. */
    readonly #semaphore: Semaphore | undefined;
    /** Persistent SQLite handles keeping each database's WAL alive until close. */
    readonly #handles = new Map<string, Database>();

    /** Create a bucket archive client bound to one space. */
    constructor(
        bucket: Bucket,
        environment: Environment<"files">,
        spaceId: Identifier<"space">,
        semaphore?: Semaphore,
    ) {
        // store regional bucket, environment, space id, and optional concurrency semaphore
        this.#bucket = bucket;
        this.#environment = environment;
        this.#spaceId = spaceId;
        this.#semaphore = semaphore;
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

    /** Decide where this space opens from, restoring and promoting a bucket archive when needed. */
    async open(options: {
        readonly placement: Parameters<typeof SpaceSource.of>[0]["placement"];
        readonly file: SpacePosition | null;
        readonly archiveRead: { readonly index: SpaceArchiveIndex; readonly etag: string } | null;
        readonly mainPath: string;
        readonly spaceDirectory: string;
        readonly extraDestination: (name: string) => string;
        readonly scope?: TelemetryScope;
        readonly prepare: (stagedPath: string, entry: SpaceArchiveEntry) => Promise<void>;
    }): Promise<{
        readonly source: SpaceSource;
        readonly archiveRead: { readonly index: SpaceArchiveIndex; readonly etag: string } | null;
        readonly canResumeDirectly: boolean;
    }> {
        // decide source from placement, local file position, and bucket index
        const { placement, file, mainPath, spaceDirectory, extraDestination, scope, prepare } =
            options;
        let { archiveRead } = options;
        const source = SpaceSource.of({
            spaceId: this.#spaceId,
            placement,
            file,
            index: archiveRead?.index ?? null,
        });

        // restore from bucket archive and promote staged transfer entries before serving
        if (source.kind === "archive" && placement !== null) {
            const hasDiscardedLocal = source.discardedLocal !== undefined;
            const replaced = await this.restore({
                entry: source.entry,
                mainPath,
                spaceDirectory,
                extraDestination,
                keepReplaced: hasDiscardedLocal,
                ...(scope === undefined ? {} : { scope }),
                prepare: (stagedPath) => prepare(stagedPath, source.entry),
            });
            if (source.discardedLocal !== undefined) {
                scope?.log.warn("destack.space.archive.discarded_local", {
                    "destack.space.id": this.#spaceId,
                    "destack.archive.local_epoch": source.discardedLocal.epoch,
                    "destack.archive.local_sequence": source.discardedLocal.sequence,
                    "destack.archive.epoch": source.entry.position.epoch,
                    "destack.archive.sequence": source.entry.position.sequence,
                    "destack.placement.epoch": placement.epoch,
                    "destack.archive.replaced_paths": replaced.join(","),
                });
            }
            if (source.isStaged && archiveRead !== null) {
                const promotedEtag = await this.promote(placement.epoch, archiveRead.etag);
                archiveRead = {
                    etag: promotedEtag,
                    index: {
                        ...archiveRead.index,
                        current: source.entry,
                        staged: null,
                    },
                };
            }

            return { source, archiveRead, canResumeDirectly: false };
        }

        // allow direct WAL resume only when a clean-close mark matches the bucket and the WAL is empty
        let canResumeDirectly = false;
        if (
            source.kind === "file" &&
            placement !== null &&
            file !== null &&
            archiveRead?.index.current !== null &&
            archiveRead?.index.current !== undefined &&
            archiveRead.index.current.position.epoch === placement.epoch &&
            archiveRead.index.current.position.sequence === file.sequence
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

        return { source, archiveRead, canResumeDirectly };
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

    /** Read the bucket index and promote any staged entry matching `epoch`. */
    async readForPrimary(
        epoch: number,
    ): Promise<{ readonly index: SpaceArchiveIndex; readonly etag: string } | null> {
        // read the current index and promote a staged entry matching our epoch
        const current = await this.read();
        if (current === null) {
            return null;
        }
        if (current.index.staged?.position.epoch === epoch) {
            const promotedEtag = await this.promote(epoch, current.etag);

            return {
                etag: promotedEtag,
                index: {
                    ...current.index,
                    current: current.index.staged,
                    staged: null,
                },
            };
        }

        return current;
    }

    /** Read `index.json` and its ETag from the regional bucket, null when absent. */
    async read(): Promise<{ readonly index: SpaceArchiveIndex; readonly etag: string } | null> {
        // fetch and parse index.json from the regional bucket
        const object = await this.#bucket.get(this.indexKey);
        if (object === null) {
            return null;
        }
        const index = SpaceArchiveIndex.parse(JSON.parse(await object.text()));

        return { index, etag: object.etag };
    }

    /** Upload compressed base files for main and extras and publish `index.json` via ETag CAS. */
    async base(options: {
        readonly position: SpacePosition;
        readonly databases: readonly { readonly name: string; readonly filePath: string }[];
        readonly mode: "current" | "staged";
        readonly expectedEtag: string | null;
        readonly tag?: "deleted" | "moved";
        readonly onCursors?: (cursors: Map<string, WalCursor>) => void;
    }): Promise<{
        readonly etag: string;
        readonly entry: SpaceArchiveEntry;
        readonly baseCursors: Map<string, WalCursor>;
    }> {
        // snapshot and compress each database file under the concurrency semaphore
        const { clock, random } = this.#environment;
        const { position, mode, expectedEtag, tag } = options;
        const uploaded: SpaceArchiveDatabase[] = [];
        const baseCursors = new Map<string, WalCursor>();
        for (const database of options.databases) {
            const baseId = Uuid.v4(random);
            const key = this.baseKey(position.epoch, position.sequence, baseId);
            const { bytes, sha256, cursor } = await this.#snapshotAndUpload(database.filePath, key);
            uploaded.push({ name: database.name, base: baseId, bytes, sha256 });
            baseCursors.set(database.name, cursor);
        }
        options.onCursors?.(baseCursors);

        // validate expected ETag and monotonic position against current index
        const existing = await this.read();
        if (expectedEtag !== null && existing?.etag !== expectedEtag) {
            throw MachineError.of(
                "ARCHIVE_CONFLICT",
                `cannot write base for space '${this.#spaceId}': bucket index changed concurrently`,
            );
        }
        if (expectedEtag === null && existing !== null) {
            throw MachineError.of(
                "ARCHIVE_CONFLICT",
                `cannot write base for space '${this.#spaceId}': bucket index already exists`,
            );
        }
        if (
            mode === "current" &&
            existing?.index.current !== null &&
            existing?.index.current !== undefined &&
            SpacePosition.compare(position, existing.index.current.position) < 0
        ) {
            throw MachineError.of(
                "ARCHIVE_CONFLICT",
                `cannot write base for space '${this.#spaceId}': position (${position.epoch}:${position.sequence}) is behind bucket (${existing.index.current.position.epoch}:${existing.index.current.position.sequence})`,
            );
        }

        // build entry and publish with 24 h history retention
        const entry: SpaceArchiveEntry = {
            position,
            baseSequence: position.sequence,
            createdAt: clock.now(),
            ...(tag === undefined ? {} : { tag }),
            databases: uploaded,
        };
        const prior = existing?.index ?? {
            format: ARCHIVE_FORMAT.current,
            current: null,
            staged: null,
            history: [],
        };
        const etag = await this.#publishWithRetention(
            prior,
            mode === "staged"
                ? { current: prior.current, staged: entry }
                : { current: entry, staged: null },
            existing?.etag ?? null,
        );

        return { etag, entry, baseCursors };
    }

    /** Promote a staged entry at `epoch` to `current` via ETag CAS before serving. */
    async promote(epoch: number, expectedEtag: string): Promise<string> {
        // verify staged entry matches expected epoch and ETag
        const existing = await this.read();
        if (
            existing === null ||
            existing.etag !== expectedEtag ||
            existing.index.staged === null ||
            existing.index.staged.position.epoch !== epoch
        ) {
            throw MachineError.of(
                "ARCHIVE_CONFLICT",
                `cannot promote space '${this.#spaceId}': staged archive at epoch ${epoch} is absent or changed`,
            );
        }

        return await this.#publishWithRetention(
            existing.index,
            { current: existing.index.staged, staged: null },
            existing.etag,
        );
    }

    /** Upload one multi-database WAL segment and advance `current.position` via ETag CAS. */
    async segment(options: {
        readonly entry: SpaceArchiveEntry;
        readonly position: SpacePosition;
        readonly frames: readonly WalFrameSet[];
        readonly expectedEtag: string;
    }): Promise<{
        readonly etag: string;
        readonly entry: SpaceArchiveEntry;
        readonly bytes: number;
    }> {
        // pack and compress the multi-database WAL segment
        const { crypto } = this.#environment;
        const compressed = new Uint8Array(await compressZstd(packSegments(options.frames)));
        const sha256 = await Digest.of(compressed, crypto);
        const key = this.segmentKey(
            options.entry.position.epoch,
            options.entry.baseSequence,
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

        // advance current.position in index.json via ETag CAS
        const current = await this.read();
        if (
            current === null ||
            current.etag !== options.expectedEtag ||
            current.index.current === null
        ) {
            throw MachineError.of(
                "ARCHIVE_CONFLICT",
                `cannot advance index for space '${this.#spaceId}': bucket index changed concurrently`,
            );
        }
        const updatedEntry: SpaceArchiveEntry = {
            ...current.index.current,
            position: options.position,
        };
        const etag = await this.#putIndex(
            { ...current.index, current: updatedEntry },
            current.etag,
            crypto,
        );

        return { etag, entry: updatedEntry, bytes: compressed.byteLength };
    }

    /** Restore a space's databases from `entry`, returning any set-aside `.earlier-*` paths. */
    async restore(options: {
        readonly entry: SpaceArchiveEntry;
        readonly mainPath: string;
        readonly spaceDirectory: string;
        readonly extraDestination?: (name: string) => string;
        readonly prepare?: (stagedMain: string) => Promise<void>;
        readonly keepReplaced?: boolean;
        readonly scope?: TelemetryScope;
    }): Promise<readonly string[]> {
        // close any persistent handles before replacing database files on disk
        this.closeHandles();

        // prepare an isolated staging directory for atomic swap
        const { files, random, clock } = this.#environment;
        const { entry, mainPath, spaceDirectory } = options;
        const stagingDirectory = join(spaceDirectory, `.restore-${Uuid.v4(random)}`);
        const stagedPaths = new Map<string, string>();
        await files.mkdir(stagingDirectory, { recursive: true });

        // download bases, replay segments, run prepare hook, and swap files into place
        try {
            // 1. stream-download and decompress every base database file into staging
            for (const database of entry.databases) {
                const key = this.baseKey(entry.position.epoch, entry.baseSequence, database.base);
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
                await streamDownloadBase(object, stagedPath, files, this.#spaceId, database.sha256);
                stagedPaths.set(database.name, stagedPath);
            }

            // 2. replay every contiguous segment from baseSequence + 1 to entry.position.sequence
            for (
                let sequence = entry.baseSequence + 1;
                sequence <= entry.position.sequence;
                sequence += 1
            ) {
                const key = this.segmentKey(entry.position.epoch, entry.baseSequence, sequence);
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
                const frameSets = unpackSegments(new Uint8Array(await decompressZstd(compressed)));
                for (const set of frameSets) {
                    const target = stagedPaths.get(set.name);
                    if (target === undefined) {
                        throw MachineError.of(
                            "ARCHIVE_BROKEN",
                            `cannot restore space '${this.#spaceId}': segment '${key}' names unknown database '${set.name}'`,
                        );
                    }
                    await files.writeFile(`${target}-wal`, set.walBytes);
                    checkpointTruncate(target, this.#spaceId, key);
                    await removeSiblings(files, target);
                }
            }

            // 3. run prepare hook on staged main (migrations, renew log, stamp position)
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
                await removeSiblings(files, stagedMain);
            }

            // 4. swap extra databases first, then main last, and remove set-aside files once in place
            const stamp = `${entry.position.epoch}-${entry.position.sequence}-${clock.now()}`;
            const replaced: string[] = [];
            for (const [name, stagedPath] of stagedPaths) {
                if (name === "") {
                    continue;
                }
                const destination = options.extraDestination?.(name) ?? join(spaceDirectory, name);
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
            // keep discarded-local set-aside files for 30 d, pruning expired older ones
            if (options.keepReplaced === true) {
                await pruneExpiredEarlierFiles(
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
                            "error.message": error instanceof Error ? error.message : String(error),
                        });
                    }
                }
            }

            return replaced;
        } finally {
            await files.remove(stagingDirectory, { recursive: true, force: true }).catch(() => {});
        }
    }

    /** Purge deleted spaces past 30 d and moved spaces past 24 h, marking `purgeAt` first. */
    static async purge(
        bucket: Bucket,
        environment: Environment<"files">,
        isPlaced: (spaceId: Identifier<"space">) => Promise<boolean>,
    ): Promise<{ readonly purgedSpaces: number; readonly deletedObjects: number }> {
        // list every archive index in the regional bucket
        const now = environment.clock.now();
        const keys = await listAllKeys(bucket, `${ARCHIVES_PREFIX}/`);
        const indexKeys = keys.filter((key) => key.endsWith("/index.json"));
        let purgedSpaces = 0;
        let deletedObjects = 0;

        // purge expired deleted or moved spaces after marking purgeAt via ETag CAS
        for (const key of indexKeys) {
            const spaceId = schema
                .identifier("space")
                .parse(key.slice(ARCHIVES_PREFIX.length + 1, -"/index.json".length));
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
            const spaceKeys = await listAllKeys(bucket, `${ARCHIVES_PREFIX}/${spaceId}/`);
            if (spaceKeys.length > 0) {
                await bucket.delete(spaceKeys);
                deletedObjects += spaceKeys.length;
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
    ): Promise<string> {
        // retain prior current and history entries within 24 h of replacement; delete older ones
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
        const etag = await this.#putIndex(
            { format: ARCHIVE_FORMAT.current, current: next.current, staged: next.staged, history },
            expectedEtag,
            this.#environment.crypto,
        );
        for (const entry of dropped) {
            const prefix = `${ARCHIVES_PREFIX}/${this.#spaceId}/${entry.position.epoch}/${entry.baseSequence}/`;
            const keys = await listAllKeys(this.#bucket, prefix);
            if (keys.length > 0) {
                await this.#bucket.delete(keys);
            }
        }

        return etag;
    }

    /** Close the persistent handle for one database file if open. */
    closeHandle(filePath: string): void {
        const handle = this.#handles.get(filePath);
        if (handle !== undefined) {
            handle.close();
            this.#handles.delete(filePath);
        }
    }

    /** Close persistent handles for databases that are no longer part of this space. */
    syncHandles(databases: readonly { readonly filePath: string }[]): void {
        const active = new Set(databases.map((each) => each.filePath));
        for (const [filePath, handle] of this.#handles) {
            if (!active.has(filePath)) {
                handle.close();
                this.#handles.delete(filePath);
            }
        }
    }

    /** Close every persistent archive SQLite handle. */
    closeHandles(): void {
        for (const handle of this.#handles.values()) {
            handle.close();
        }
        this.#handles.clear();
    }

    /** Checkpoint one database using its persistent handle, yielding on busy. */
    async checkpoint(filePath: string, mode: "PASSIVE" | "RESTART" | "TRUNCATE"): Promise<boolean> {
        // retry busy checkpoints up to 500 ms on the persistent archive handle
        const maxAttempts = mode === "PASSIVE" ? 1 : 50;
        const handle = this.#handle(filePath);
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
            const checkpoint = runCheckpoint(handle, mode);
            if (checkpoint.busy === 0) {
                return true;
            }
            if (attempt + 1 < maxAttempts) {
                await this.#environment.clock.sleep(10);
            }
        }

        return false;
    }

    /** Start an empty log for each database, or null if non-empty or busy. */
    async startLogs(
        databases: readonly { readonly name: string; readonly filePath: string }[],
    ): Promise<Map<string, WalCursor> | null> {
        // open each handle first so its WAL cannot vanish, then verify empty and start a fresh log
        const { files } = this.#environment;
        const cursors = new Map<string, WalCursor>();
        for (const database of databases) {
            const handle = this.#handle(database.filePath);
            const walPath = `${database.filePath}-wal`;
            if ((await files.exists(walPath)) && (await files.stat(walPath)).size > 0) {
                return null;
            }
            if (!writeEmptyCommit(handle)) {
                return null;
            }
            const started = await pinWalHeader(handle, database.filePath, files, this.#spaceId);
            started.release();
            cursors.set(database.name, started.cursor);
        }

        return cursors;
    }

    /** Return or open the persistent SQLite handle for `filePath` with a 64 KiB page cache. */
    #handle(filePath: string): Database {
        // reuse the persistent handle or open the existing file with a 64 KiB page cache
        const existing = this.#handles.get(filePath);
        if (existing !== undefined) {
            return existing;
        }
        const handle = new Database(filePath, { create: false });
        handle.run("PRAGMA busy_timeout = 0");
        handle.run("PRAGMA cache_size = -64");
        this.#handles.set(filePath, handle);

        return handle;
    }

    /** Checkpoint a live SQLite database in place and stream-compress it to the bucket. */
    async #snapshotAndUpload(
        sourcePath: string,
        key: string,
    ): Promise<{
        readonly bytes: number;
        readonly sha256: string;
        readonly cursor: WalCursor;
    }> {
        const { files, clock } = this.#environment;
        const run = async () => {
            // start a fresh WAL generation under a read mark, then stream the base file
            const handle = this.#handle(sourcePath);
            const started = await startLog(handle, sourcePath, files, clock, this.#spaceId, 50);
            if (started === null) {
                throw MachineError.of(
                    "ARCHIVE_UNAVAILABLE",
                    `archive '${this.#spaceId}' is unavailable: database checkpoint is busy`,
                );
            }
            try {
                await using source = await files.open(sourcePath, { read: true });
                const { size } = await source.stat();
                const sha256 = await streamUploadBase(this.#bucket, key, source.readable());

                return { bytes: size, sha256, cursor: started.cursor };
            } finally {
                started.release();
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

/** Run `PRAGMA wal_checkpoint(<mode>)` and return its result row. */
function runCheckpoint(
    handle: Database,
    mode: "PASSIVE" | "TRUNCATE" | "RESTART",
): { readonly busy: number; readonly log: number; readonly checkpointed: number } {
    const row = handle
        .query<{ readonly busy: number; readonly log: number; readonly checkpointed: number }, []>(
            `PRAGMA wal_checkpoint(${mode})`,
        )
        .get();
    if (row === null) {
        throw MachineError.of("ARCHIVE_BROKEN", "wal_checkpoint returned no row");
    }

    return row;
}

/** Checkpoint a restored database and verify every WAL frame applied. */
function checkpointTruncate(target: string, spaceId: Identifier<"space">, key: string): void {
    const handle = new Database(target);
    try {
        const checkpoint = runCheckpoint(handle, "TRUNCATE");
        if (checkpoint.busy !== 0 || checkpoint.checkpointed < checkpoint.log) {
            throw MachineError.of(
                "ARCHIVE_BROKEN",
                `cannot restore space '${spaceId}': segment '${key}' WAL frames did not apply`,
            );
        }
    } finally {
        handle.close();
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

/** Remove SQLite `-wal` and `-shm` sibling files beside `databasePath` if present. */
async function removeSiblings(
    files: Environment<"files">["files"],
    databasePath: string,
): Promise<void> {
    await files.remove(`${databasePath}-wal`, { force: true });
    await files.remove(`${databasePath}-shm`, { force: true });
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

    return replaced;
}

/** Remove `.earlier-*` set-aside files older than `cutoffMilliseconds`, logging any failure. */
async function pruneExpiredEarlierFiles(
    files: Environment<"files">["files"],
    directory: string,
    cutoffMilliseconds: number,
    scope?: TelemetryScope,
): Promise<void> {
    const entries = await files.readDirectory(directory).catch(() => []);
    for (const entry of entries) {
        if (!entry.name.includes(".earlier-")) {
            continue;
        }
        const path = join(directory, entry.name);
        try {
            const stat = await files.stat(path);
            if (stat.modifiedAt < cutoffMilliseconds) {
                await files.remove(path, { force: true });
            }
        } catch (error) {
            scope?.log.warn("destack.space.archive.cleanup_failed", {
                "destack.archive.path": path,
                "error.message": error instanceof Error ? error.message : String(error),
            });
        }
    }
}

/** Stream-compress a SQLite database through zstd into a single put or 8 MiB multipart upload. */
async function streamUploadBase(
    bucket: Bucket,
    key: string,
    readable: ReadableStream<Uint8Array>,
): Promise<string> {
    // compress through zstd while hashing compressed chunks into 8 MiB parts
    const compressor = createZstdCompress();
    const hash = createHash("sha256");
    const pump = pumpToNodeStream(readable, compressor);
    const pending: Uint8Array[] = [];
    let pendingBytes = 0;
    let upload: MultipartUpload | undefined;
    const parts: UploadedPart[] = [];

    // stream compressed chunks into single put or 8 MiB multipart parts
    try {
        for await (const chunk of compressor) {
            if (!(chunk instanceof Uint8Array) || chunk.byteLength === 0) {
                continue;
            }
            hash.update(chunk);
            pending.push(chunk);
            pendingBytes += chunk.byteLength;
            while (pendingBytes >= MULTIPART_PART_BYTES) {
                upload ??= await bucket.createMultipartUpload(key, {
                    httpMetadata: { contentType: "application/zstd" },
                });
                const combined = concatChunks(pending, pendingBytes);
                const remainder = combined.subarray(MULTIPART_PART_BYTES);
                pending.length = 0;
                pendingBytes = remainder.byteLength;
                if (pendingBytes > 0) {
                    pending.push(remainder);
                }
                parts.push(
                    await upload.uploadPart(
                        parts.length + 1,
                        combined.slice(0, MULTIPART_PART_BYTES),
                    ),
                );
            }
        }
        await pump;
        const sha256 = hash.digest("hex");

        // finalize either a single small put or the multipart upload
        if (upload === undefined) {
            await bucket.put(key, concatChunks(pending, pendingBytes), {
                httpMetadata: { contentType: "application/zstd" },
                customMetadata: { sha256 },
            });
        } else {
            if (pendingBytes > 0) {
                parts.push(
                    await upload.uploadPart(parts.length + 1, concatChunks(pending, pendingBytes)),
                );
            }
            await upload.complete(parts);
        }

        return sha256;
    } catch (error) {
        compressor.destroy();
        await upload?.abort().catch(() => {});
        await pump.catch(() => {});
        throw error;
    }
}

/** Stream-decompress a bucket base object through zstd directly into a staged file. */
async function streamDownloadBase(
    object: BucketFileBody,
    destination: string,
    files: Environment<"files">["files"],
    spaceId: Identifier<"space">,
    recordedSha: string,
): Promise<void> {
    // hash compressed chunks while streaming through zstd directly to the staged file
    const hash = createHash("sha256");
    const decompressor = createZstdDecompress();
    const pump = pumpToNodeStream(object.body, decompressor, (chunk) => {
        hash.update(chunk);
    });
    await using output = await files.open(destination, {
        write: true,
        create: true,
        truncate: true,
    });
    const writer = output.writable().getWriter();
    try {
        for await (const chunk of decompressor) {
            if (chunk instanceof Uint8Array && chunk.byteLength > 0) {
                await writer.write(chunk);
            }
        }
        await pump;
        await writer.close();
    } catch (error) {
        decompressor.destroy();
        await pump.catch(() => {});
        await writer.abort(error).catch(() => {});
        throw error;
    }

    // verify sha256 checksum after streaming finishes
    if (hash.digest("hex") !== recordedSha) {
        throw MachineError.of(
            "ARCHIVE_BROKEN",
            `cannot restore space '${spaceId}': base checksum mismatch`,
        );
    }
}

/** Pump a web `ReadableStream<Uint8Array>` into a Node writable stream with backpressure. */
async function pumpToNodeStream(
    source: ReadableStream<Uint8Array>,
    target: NodeJS.WritableStream & { readonly destroy: (error?: Error) => void },
    onChunk?: (chunk: Uint8Array) => void,
): Promise<void> {
    const reader = source.getReader();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            onChunk?.(value);
            // wait for stream backpressure drain or error
            if (!target.write(value)) {
                await new Promise<void>((resolve, reject) => {
                    // resolve on drain or reject on stream error
                    const onDrain = () => {
                        target.off("error", onError);
                        resolve();
                    };
                    const onError = (error: Error) => {
                        target.off("drain", onDrain);
                        reject(error);
                    };
                    target.once("drain", onDrain);
                    target.once("error", onError);
                });
            }
        }
        target.end();
    } catch (error) {
        target.destroy(error instanceof Error ? error : new Error(String(error)));
        throw error;
    } finally {
        reader.releaseLock();
    }
}

/** Join buffered byte chunks into one contiguous `Uint8Array<ArrayBuffer>`. */
function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array<ArrayBuffer> {
    // copy each chunk sequentially into one buffer
    const output = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
        output.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return output;
}

/** Return whether a SQLite error reports a busy or locked database. */
function isBusyError(error: unknown): boolean {
    if (typeof error !== "object" || error === null || !("code" in error)) {
        return false;
    }

    return typeof error.code === "string" && error.code.startsWith("SQLITE_BUSY");
}

/** Write one empty commit inside `BEGIN IMMEDIATE` for fresh salts, returning false on busy. */
function writeEmptyCommit(handle: Database): boolean {
    // lock before reading user_version so concurrent migrations never regress
    try {
        handle.run("BEGIN IMMEDIATE");
    } catch (error) {
        if (isBusyError(error)) {
            return false;
        }
        throw error;
    }
    try {
        const row = handle
            .query<{ readonly user_version: number }, []>("PRAGMA user_version")
            .get();
        if (row === null) {
            throw MachineError.of("ARCHIVE_BROKEN", "pragma user_version returned no row");
        }
        handle.run(`PRAGMA user_version = ${row.user_version}`);
        handle.run("COMMIT");

        return true;
    } catch (error) {
        handle.run("ROLLBACK");
        throw error;
    }
}

/** Pin a read transaction and read the WAL header cursor, releasing on any error. */
async function pinWalHeader(
    handle: Database,
    sourcePath: string,
    files: Environment<"files">["files"],
    spaceId: Identifier<"space">,
): Promise<{ readonly cursor: WalCursor; readonly release: () => void }> {
    // start a read transaction and release it if reading the header fails
    handle.run("BEGIN");
    let found: Awaited<ReturnType<typeof Wal.readFileHeader>>;
    try {
        handle.query("SELECT 1 FROM sqlite_schema LIMIT 1").get();
        found = await Wal.readFileHeader(files, `${sourcePath}-wal`);
    } catch (error) {
        handle.run("COMMIT");
        throw error;
    }
    if (found === undefined) {
        handle.run("COMMIT");
        throw MachineError.of(
            "ARCHIVE_BROKEN",
            `archive '${spaceId}' is broken: WAL header missing after empty commit`,
        );
    }

    return {
        cursor: {
            salt1: found.header.salt1,
            salt2: found.header.salt2,
            offset: WAL_HEADER_BYTES,
            checksum: [found.header.checksum1, found.header.checksum2],
        },
        release: () => {
            handle.run("COMMIT");
        },
    };
}

/** Truncate the WAL, write an empty commit for fresh salts, and hold a read mark. */
async function startLog(
    handle: Database,
    sourcePath: string,
    files: Environment<"files">["files"],
    clock: Environment["clock"],
    spaceId: Identifier<"space">,
    maxAttempts: number,
): Promise<{ readonly cursor: WalCursor; readonly release: () => void } | null> {
    // retry truncate and empty commit together while another connection holds a write lock
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const checkpoint = runCheckpoint(handle, "TRUNCATE");
        if (checkpoint.busy !== 0) {
            if (attempt + 1 < maxAttempts) {
                await clock.sleep(10);
            }
            continue;
        }
        if (!writeEmptyCommit(handle)) {
            if (attempt + 1 < maxAttempts) {
                await clock.sleep(10);
            }
            continue;
        }

        return await pinWalHeader(handle, sourcePath, files, spaceId);
    }

    return null;
}
