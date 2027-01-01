import type { Bucket } from "@destack/bucket";
import type { DatabaseConnection } from "@destack/db/database";
import { Backoff, type Environment, RetryPolicy, waitAborted } from "@destack/environment";
import type { Identifier } from "@destack/schema";
import type { TelemetryScope } from "@destack/telemetry";
import { MachineError } from "../../error/index.ts";
import { SpaceDatabase } from "../database.ts";
import {
    type SpaceArchiveSnapshot,
    type SpaceArchiveEntry,
    SpacePosition,
    type SpaceSource,
} from "./source.ts";
import { Semaphore, SpaceArchiveStore, TAKEOVER_WAIT_MILLISECONDS } from "./store.ts";
import { SpaceArchiveWal, type SpaceArchiveCursor, type SpaceArchiveFrameSet } from "./wal.ts";

/** Debounce interval between commits and WAL segment uploads (5 s). */
export const ARCHIVE_INTERVAL_MILLISECONDS = 5_000;

/** Retry policy for transient archive upload failures (5 s doubling to 5 min). */
const ARCHIVE_RETRY = RetryPolicy.of({
    initialInterval: ARCHIVE_INTERVAL_MILLISECONDS,
    maximumInterval: 5 * 60 * 1000,
});

/** Duration without universe or bucket contact after which commits are refused (15 s). */
export const ARCHIVE_LEASE_MILLISECONDS = 15_000;

/** WAL size triggering a non-blocking `PASSIVE` checkpoint after a clean flush (4 MiB). */
const WAL_CHECKPOINT_BYTES = 4 * 1024 * 1024;

/** WAL size triggering a `RESTART` checkpoint after a clean flush (32 MiB). */
const WAL_LIMIT_BYTES = 32 * 1024 * 1024;

/** One prepared base or segment upload retained across retries and conflict reconciliation. */
interface PreparedUpload {
    /** Upload kind. */
    readonly kind: "base" | "segment";
    /** Target `(epoch, sequence)` stamped into `space_position`. */
    readonly position: SpacePosition;
    /** Databases included in this upload. */
    readonly databases: readonly { readonly name: string; readonly filePath: string }[];
    /** Write counter observed before reading frames. */
    readonly written: number;
    /** Optional lifecycle tag when archiving a leaving space. */
    readonly tag?: "deleted" | "moved";
    /** Packed WAL frame sets for a segment upload. */
    readonly frames?: readonly SpaceArchiveFrameSet[];
    /** Staged WAL cursors promoted only after the segment succeeds. */
    readonly nextCursors?: ReadonlyMap<string, SpaceArchiveCursor>;
}

/** Maximum unarchived write age before checkLease refuses commits (4x the 15 s lease). */
const MAX_UNARCHIVED_AGE_MILLISECONDS = 60_000;

/** Maximum incremental WAL segments before pushing a fresh base (bounds restore to 8 batches). */
const MAX_SEGMENTS_PER_BASE = 64;

/** Maximum segment bytes before pushing a fresh base (bounds restore WAL replay work). */
const MAX_SEGMENT_BYTES_PER_BASE = 16 * 1024 * 1024;

/** Retry policy for final closing flush attempts within the 20 s takeover window. */
const CLOSING_FLUSH_RETRY = RetryPolicy.of({
    initialInterval: 200,
    maximumInterval: 2_000,
});

/** Options for creating a `SpaceArchive`. */
interface SpaceArchiveOptions {
    /** Regional bucket storing bases, segments, and `index.json`. */
    readonly bucket: Bucket;
    /** Host environment. */
    readonly environment: Environment<"files">;
    /** Archived space identifier. */
    readonly spaceId: Identifier<"space">;
    /** Main SQLite database path on disk. */
    readonly mainPath: string;
    /** Space directory on disk. */
    readonly spaceDirectory: string;
    /** Resolver listing extra SQLite databases of this space. */
    readonly databases: () => Promise<
        readonly { readonly path: string; readonly filePath: string }[]
    >;
    /** Destination path resolver for extra databases during restore. */
    readonly extraDestination: (name: string) => string;
    /** Telemetry scope. */
    readonly scope: TelemetryScope;
    /** Optional semaphore bounding concurrent base compressions. */
    readonly semaphore?: Semaphore;
    /** Callback invoked when ETag fencing detects a newer owner. */
    readonly onFenced: () => void;
}

/** Continuous regional archiver for one space and its extra SQLite databases. */
export class SpaceArchive {
    /** Configuration bound at open. */
    readonly #options: SpaceArchiveOptions;
    /** Regional bucket store for this space. */
    readonly #store: SpaceArchiveStore;
    /** Single-permit gate serializing flushes and close. */
    readonly #flushGate = new Semaphore(1);
    /** In-flight singleflight S3 HEAD lease probe shared by concurrent writers. */
    #leaseProbe: Promise<void> | undefined;
    /** Exponential retry backoff for transient upload failures. */
    readonly #backoff: Backoff;
    /** Open main SQLite connection, bound once `start()` runs. */
    #database: DatabaseConnection | undefined;
    /** Placement epoch owned once started as primary. */
    #epoch = 0;
    /** Current sequence written into `space_position`. */
    #sequence = 0;
    /** Latest published bucket index and ETag, null before first archive. */
    #snapshot: SpaceArchiveSnapshot | null = null;
    /** How local disk related to the bucket archive at open. */
    #resume: "direct" | "dirty" | "clean" = "clean";
    /** Whether the next flush must push a fresh base instead of a WAL segment. */
    #needsBase = true;
    /** Cumulative compressed segment bytes uploaded since the last base. */
    #segmentBytes = 0;
    /** Number of incremental segments uploaded since the last base. */
    #segmentCount = 0;
    /** Total uncompressed bytes of the last base. */
    #baseBytes = 0;
    /** In-memory WAL cursors keyed by database name (`""` for main). */
    #cursors = new Map<string, SpaceArchiveCursor>();
    /** Retained segment upload so retries send identical bytes and key. */
    #pending: PreparedUpload | undefined;
    /** The writes seen, of the main and the extra databases. */
    #written = 0;
    /** The writes in the last upload. */
    #archived = 0;
    /** When the oldest write not yet snapshotted for upload arrived, undefined for none. */
    #waitingSince: number | undefined;
    /** When the oldest write currently being uploaded arrived, undefined when idle. */
    #uploadingSince: number | undefined;
    /** Waiter resolved when a write arrives. */
    #wake: (() => void) | undefined;
    /** Milliseconds since epoch of the last confirmed bucket contact. */
    #lastBucketContactAt: number;
    /** Stops the uploads, absent before the first. */
    #stopping: AbortController | undefined;
    /** The uploads, which end once stopped. */
    #following: Promise<void> | undefined;
    /** Whether this archiver has been closed or fenced. */
    #isClosed = false;
    /** Whether this archiver was fenced by a higher epoch in the bucket. */
    #isFenced = false;
    /** Whether `#writePosition` is active so `afterWrite` ignores it. */
    #isWritingPosition = false;
    /** Whether `read()` has completed at least once, distinguishing null from unread. */
    #hasRead = false;
    /** Whether the space was restored from the bucket and needs machine state cleared. */
    #isRestored = false;

    /** Create an archiver bound to one space before its database opens. */
    constructor(options: SpaceArchiveOptions) {
        // bind store, options, contact timestamp, and retry backoff
        this.#options = options;
        this.#store = new SpaceArchiveStore(
            options.bucket,
            options.environment,
            options.spaceId,
            options.semaphore,
        );
        this.#lastBucketContactAt = options.environment.clock.now();
        this.#backoff = new Backoff(
            ARCHIVE_RETRY,
            options.environment.clock,
            { online: (signal) => waitAborted(signal) },
            () => 1,
        );
    }

    /** Whether this space has unarchived changes waiting for the next flush. */
    get isDirty(): boolean {
        return this.#written > this.#archived;
    }

    /** Whether at least one archive has been published for this space. */
    get isArchived(): boolean {
        return this.#entry !== undefined;
    }

    /** Whether the background primary archive loop has started. */
    get isStarted(): boolean {
        return this.#stopping !== undefined;
    }

    /** Whether this archiver was fenced by a newer owner epoch. */
    get isFenced(): boolean {
        return this.#isFenced;
    }

    /** Latest published `SpaceArchiveEntry`, undefined before first archive. */
    get #entry(): SpaceArchiveEntry | undefined {
        return this.#snapshot?.index.current ?? undefined;
    }

    /** Return and clear whether this space was restored from a bucket archive during `open()`. */
    consumeRestored(): boolean {
        const wasRestored = this.#isRestored;
        this.#isRestored = false;

        return wasRestored;
    }

    /** Milliseconds since epoch of the oldest unarchived write, absent when clean. */
    dirtySince(): number | undefined {
        if (this.#waitingSince === undefined) {
            return this.#uploadingSince;
        }
        if (this.#uploadingSince === undefined) {
            return this.#waitingSince;
        }

        return Math.min(this.#waitingSince, this.#uploadingSince);
    }

    /** Milliseconds since epoch of the last confirmed bucket contact. */
    lastContact(): number {
        return this.#lastBucketContactAt;
    }

    /** Read `index.json` and its ETag from the regional bucket. */
    async read(): Promise<SpaceArchiveSnapshot | null> {
        // stamp contact before the network call so latency never extends the lease
        const contactStartedAt = this.#options.environment.clock.now();
        this.#snapshot = await this.#store.read();
        this.#lastBucketContactAt = contactStartedAt;
        this.#hasRead = true;

        return this.#snapshot;
    }

    /** Decide where this space opens from, restoring and promoting a bucket archive when needed. */
    async open(options: {
        readonly placement: Parameters<typeof SpaceSource.of>[0]["placement"];
        readonly file: SpacePosition | null;
        readonly prepare: (stagedPath: string, entry: SpaceArchiveEntry) => Promise<void>;
    }): Promise<{ readonly source: SpaceSource; readonly canResumeDirectly: boolean }> {
        // decide source, restore if needed, and record how disk relates to the bucket
        const opened = await this.#store.open({
            ...options,
            snapshot: this.#snapshot,
            mainPath: this.#options.mainPath,
            spaceDirectory: this.#options.spaceDirectory,
            extraDestination: this.#options.extraDestination,
            scope: this.#options.scope,
        });
        this.#snapshot = opened.snapshot;
        this.#isRestored = opened.source.kind === "archive";
        this.#resume = opened.canResumeDirectly
            ? "direct"
            : opened.source.kind === "file"
              ? "dirty"
              : "clean";

        return { source: opened.source, canResumeDirectly: opened.canResumeDirectly };
    }

    /** Stage the first verified regional archive at `epoch` before placement updates. */
    async stage(epoch: number): Promise<void> {
        // snapshot main and existing extra databases as a staged archive at epoch
        const databases = await this.#collectDatabases();
        if (databases === undefined) {
            throw MachineError.of(
                "ARCHIVE_BROKEN",
                `cannot stage first base of space '${this.#options.spaceId}': local database file is missing`,
            );
        }
        const pushed = await this.#store.base({
            position: { epoch, sequence: 1 },
            databases,
            mode: "staged",
            expected: await this.#store.read(),
        });
        this.#snapshot = pushed.snapshot;
    }

    /** Advance the primary epoch after a cancelled move and archive a base at `epoch`. */
    async advanceEpoch(epoch: number): Promise<void> {
        await this.#flushGate.run(async () => {
            if (this.#isClosed || this.#isFenced || epoch <= this.#epoch) {
                return;
            }
            this.#epoch = epoch;
            this.#sequence = 0;
            this.#needsBase = true;
            this.#pending = undefined;
            await this.#flushOnce();
        });
    }

    /** Push a tagged archive (`deleted` or `moved`) so regional purge cleans it after retention. */
    async tag(position: SpacePosition, tag: "deleted" | "moved"): Promise<void> {
        // serialize against in-flight snapshot copies and retry once on ARCHIVE_CONFLICT
        await this.#flushGate.run(async () => {
            try {
                const databases = await this.#collectDatabases();
                if (databases === undefined) {
                    return;
                }
                for (let attempt = 0; attempt < 2; attempt += 1) {
                    const existing = await this.#store.read();
                    const current = existing?.index.current;
                    if (
                        current?.tag === tag &&
                        SpacePosition.compare(current.position, position) >= 0
                    ) {
                        return;
                    }
                    if (
                        current !== null &&
                        current !== undefined &&
                        current.position.epoch > position.epoch
                    ) {
                        return;
                    }
                    try {
                        const pushed = await this.#store.base({
                            position,
                            databases,
                            mode: "current",
                            expected: existing,
                            tag,
                        });
                        this.#snapshot = pushed.snapshot;

                        return;
                    } catch (error) {
                        if (attempt === 0 && MachineError.is(error, "ARCHIVE_CONFLICT")) {
                            continue;
                        }
                        throw error;
                    }
                }
            } finally {
                this.#store.wal.closeAll();
            }
        });
    }

    /** Confirm the bucket's live index matches our last archived flush with zero pending writes. */
    async isConfirmedArchived(): Promise<boolean> {
        if (this.#written !== this.#archived || this.#snapshot === null || this.#isFenced) {
            return false;
        }
        try {
            const head = await this.#store.head();

            return head !== null && head.etag === this.#snapshot.etag;
        } catch {
            return false;
        }
    }

    /** Refuse commits when fenced, closed, archive-stalled past 60 s, or bucket lease expired. */
    async checkLease(): Promise<void> {
        // refuse immediately when fenced, closed, or unarchived writes have stalled past the RPO cap
        const { spaceId, environment } = this.#options;
        if (this.#isFenced) {
            throw MachineError.of(
                "SPACE_UNAVAILABLE",
                `space '${spaceId}' is unavailable: fenced by a newer owner`,
            );
        }
        if (this.#isClosed && !this.#isWritingPosition) {
            throw MachineError.of(
                "SPACE_UNAVAILABLE",
                `space '${spaceId}' is unavailable: archive is closed`,
            );
        }
        const now = environment.clock.now();
        const oldestUnarchived = this.dirtySince();
        if (
            oldestUnarchived !== undefined &&
            now - oldestUnarchived > MAX_UNARCHIVED_AGE_MILLISECONDS
        ) {
            throw MachineError.of(
                "SPACE_UNAVAILABLE",
                `space '${spaceId}' is unavailable: archive backlog exceeded ${MAX_UNARCHIVED_AGE_MILLISECONDS / 1000} s`,
                { retryAfter: 5000 },
            );
        }
        // one write authority: bucket index.json within 15 s of the START of our last contact
        if (now - this.#lastBucketContactAt < ARCHIVE_LEASE_MILLISECONDS) {
            return;
        }

        // singleflight one S3 HEAD probe across all concurrent writers
        this.#leaseProbe ??= this.#probeLease().finally(() => {
            this.#leaseProbe = undefined;
        });
        await this.#leaseProbe;
    }

    /** Probe index.json with one HEAD, fencing on epoch/closing advance or refusal. */
    async #probeLease(): Promise<void> {
        // record contact start BEFORE the network call so S3 latency never extends the 15 s lease
        const { spaceId, environment } = this.#options;
        const contactStartedAt = environment.clock.now();
        try {
            const head = await this.#store.head();
            if (head !== null && head.etag !== (this.#snapshot?.etag ?? null)) {
                const read = await this.#store.read();
                const current = read?.index.current;
                const closing = read?.index.closing;
                if (
                    (current !== null &&
                        current !== undefined &&
                        current.position.epoch > this.#epoch) ||
                    (closing !== undefined && closing.epoch > this.#epoch)
                ) {
                    if (read !== null && closing !== undefined && closing.epoch > this.#epoch) {
                        await this.#finishClosing(read);
                    } else {
                        this.#fence();
                    }
                    throw MachineError.of(
                        "SPACE_UNAVAILABLE",
                        `space '${spaceId}' is unavailable: fenced by a newer owner`,
                    );
                }
            }
            this.#lastBucketContactAt = contactStartedAt;
        } catch (error) {
            if (MachineError.is(error, "SPACE_UNAVAILABLE")) {
                throw error;
            }
            throw MachineError.of(
                "SPACE_UNAVAILABLE",
                `space '${spaceId}' is unavailable: cut off from bucket`,
                { retryAfter: 5000 },
            );
        }
    }

    /** Close the persistent handle for a destroyed database and queue a fresh base. */
    forget(filePath: string): void {
        this.#store.wal.close(filePath);
        this.notify();
    }

    /** Record a write to the main or an extra database so the loop wakes and archives it. */
    notify(): void {
        if (this.#isClosed) {
            return;
        }
        this.#written += 1;
        this.#waitingSince ??= this.#options.environment.clock.now();
        const wake = this.#wake;
        this.#wake = undefined;
        wake?.();
    }

    /** Bind the primary database, start direct-resume logs, and launch the background loop. */
    async start(
        database: DatabaseConnection,
        placement: { readonly epoch: number; readonly sequence: number },
    ): Promise<void> {
        if (this.#stopping !== undefined || this.#isClosed) {
            return;
        }

        // reuse a recent read within the lease window, promoting any staged entry for this epoch
        this.#database = database;
        this.#epoch = placement.epoch;
        this.#sequence = placement.sequence;
        const now = this.#options.environment.clock.now();
        const isFresh =
            this.#hasRead && now - this.#lastBucketContactAt < ARCHIVE_LEASE_MILLISECONDS;
        const latest = isFresh ? this.#snapshot : await this.#store.read();
        const initial = await this.#store.promoteStaged(placement.epoch, latest);
        if (initial !== null) {
            this.#adopt(initial);
            if (
                this.#resume === "direct" &&
                this.#written === 0 &&
                this.#entry?.position.epoch === placement.epoch &&
                this.#entry.position.sequence === placement.sequence
            ) {
                this.#needsBase = false;
            }
        }

        // clear clean-close mark and start direct-resume WAL cursors when eligible
        await this.#store.clearCleanMark(this.#options.mainPath);
        let isUnclean = this.#resume === "dirty" || this.#written > 0;
        if (!this.#needsBase && this.#cursors.size === 0) {
            const databases = await this.#collectDatabases();
            const started =
                databases === undefined ? null : await this.#store.wal.startAll(databases);
            if (started === null) {
                this.#needsBase = true;
                isUnclean = true;
            } else {
                this.#cursors = started;
            }
        }
        if (this.#needsBase && this.#entry !== undefined && isUnclean) {
            this.notify();
        }

        // check the lease before each write, and upload after it
        database.beforeWrite(() => this.checkLease());
        database.afterWrite(() => {
            if (!this.#isWritingPosition) {
                this.notify();
            }
        });
        const abort = new AbortController();
        this.#stopping = abort;
        this.#following = this.#follow(abort.signal);
    }

    /** Flush any pending changes immediately and wait for the upload to complete. */
    async sync(options?: {
        readonly forceBase?: boolean;
        readonly tag?: "deleted" | "moved";
    }): Promise<void> {
        // run one upload at a time
        await this.#flushGate.run(async () => {
            if (this.#isClosed) {
                return;
            }
            if (options?.forceBase === true) {
                this.#needsBase = true;
                this.#pending = undefined;
            }
            await this.#flushOnce(options?.tag);
        });
    }

    /** Stop the background loop and release handles without flushing or marking clean. */
    async abort(): Promise<void> {
        // stop background loop, wait for in-flight flush, and close persistent handles
        this.#isClosed = true;
        this.#stopping?.abort();
        await this.#following;
        await this.#flushGate.run(async () => {});
        this.#store.wal.closeAll();
    }

    /** Stop the background loop, flush remaining WAL frames, and return whether clean. */
    async close(): Promise<boolean> {
        // stop background loop and wait for any in-flight flush to release the gate
        this.#isClosed = true;
        this.#stopping?.abort();
        await this.#following;
        if (this.#database === undefined) {
            this.#store.wal.closeAll();

            return true;
        }

        // flush remaining or unreported WAL frames in at most two passes
        let isClean = false;
        await this.#flushGate.run(async () => {
            try {
                let isFailed = false;
                for (let pass = 0; pass < 2 && !this.#isFenced && !isFailed; pass += 1) {
                    const delta = await this.#readCurrentDelta();
                    const needsFlush =
                        pass === 0
                            ? this.#entry === undefined ||
                              this.isDirty ||
                              this.#pending !== undefined ||
                              delta === null ||
                              delta.frames.length > 0
                            : delta !== null && delta.frames.length > 0;
                    if (!needsFlush) {
                        break;
                    }
                    try {
                        await this.#flushOnce();
                    } catch (error) {
                        isFailed = true;
                        if (!this.#isFenced && !MachineError.is(error, "ARCHIVE_CONFLICT")) {
                            this.#options.scope.captureException(error, { isEscaped: true });
                        }
                    }
                }
                const finalDelta = await this.#readCurrentDelta();
                isClean =
                    !this.#isFenced &&
                    !isFailed &&
                    !this.isDirty &&
                    this.#pending === undefined &&
                    this.#entry !== undefined &&
                    finalDelta !== null &&
                    finalDelta.frames.length === 0;
            } finally {
                // close persistent handles before writing the clean mark
                this.#store.wal.closeAll();
            }
        });

        // confirm any pending takeover closing mark after flushing final WAL
        if (!this.#isFenced) {
            try {
                const head = await this.#store.head();
                if (head !== null && head.etag !== (this.#snapshot?.etag ?? null)) {
                    const latest = await this.#store.read();
                    if (latest !== null) {
                        await this.#finishClosing(latest);
                    }
                }
            } catch (error) {
                this.#options.scope.log.warn("destack.space.archive.closing_confirm_failed", {
                    "destack.space.id": this.#options.spaceId,
                    "error.message": error instanceof Error ? error.message : String(error),
                });
            }
        }

        // write the clean mark when every log ended at its archived cursor
        if (isClean && this.#entry !== undefined) {
            try {
                await this.#store.writeCleanMark(this.#options.mainPath, this.#entry.position);
            } catch (error) {
                this.#options.scope.captureException(error, { isEscaped: true });
            }
        }

        return isClean;
    }

    /** Read unarchived WAL frames across this space's databases, or null on reset. */
    async #readCurrentDelta(): Promise<Awaited<ReturnType<typeof SpaceArchiveWal.readDelta>>> {
        const databases = await this.#collectDatabases();

        return databases === undefined || this.#entry === undefined
            ? null
            : await SpaceArchiveWal.readDelta(
                  databases,
                  this.#cursors,
                  this.#options.environment.files,
              );
    }

    /** Adopt a bucket snapshot, updating entry size and optional cursor/segment state. */
    #adopt(
        snapshot: SpaceArchiveSnapshot,
        options?: {
            readonly resetSegments?: boolean;
            readonly needsBase?: boolean;
            readonly cursors?: ReadonlyMap<string, SpaceArchiveCursor>;
        },
    ): void {
        // replace snapshot and update derived byte and cursor state
        this.#snapshot = snapshot;
        const current = snapshot.index.current;
        if (current !== null) {
            this.#baseBytes = current.databases.reduce((sum, each) => sum + each.bytes, 0);
        }
        if (options?.resetSegments === true) {
            this.#segmentBytes = 0;
            this.#segmentCount = 0;
        }
        if (options?.needsBase !== undefined) {
            this.#needsBase = options.needsBase;
        }
        if (options?.cursors !== undefined) {
            this.#cursors = new Map(options.cursors);
        }
    }

    /** Stamp `(epoch, sequence)` in `space_position` without re-triggering `afterWrite`. */
    async #writePosition(database: DatabaseConnection, position: SpacePosition): Promise<void> {
        this.#isWritingPosition = true;
        try {
            await SpaceDatabase.writePosition(database, this.#options.spaceId, position);
        } finally {
            this.#isWritingPosition = false;
        }
    }

    /** Mark this archiver fenced, stop its loop, and fire `onFenced`. */
    #fence(): void {
        // mark fenced and closed, stop loop, and notify owner
        this.#isFenced = true;
        this.#isClosed = true;
        this.#stopping?.abort();
        this.#options.onFenced();
    }

    /** Upload the writes, at most once per interval. */
    async #follow(signal: AbortSignal): Promise<void> {
        // spread initial wake jitter across the 5 s interval
        const { clock, random } = this.#options.environment;
        const jitterBytes = random.bytes(4);
        const initialJitter =
            new DataView(jitterBytes.buffer, jitterBytes.byteOffset, 4).getUint32(0, false) %
            ARCHIVE_INTERVAL_MILLISECONDS;
        let isFirstWake = true;

        // wait for writes and flush after debounce
        while (!signal.aborted) {
            try {
                await this.#waitWrite(signal);
                if (signal.aborted) {
                    return;
                }
                const delay =
                    this.#backoff.failures > 0
                        ? 0
                        : isFirstWake
                          ? initialJitter
                          : ARCHIVE_INTERVAL_MILLISECONDS;
                isFirstWake = false;
                if (delay > 0) {
                    await clock.sleep(delay, signal);
                }
                if (!signal.aborted) {
                    await this.sync();
                }
            } catch (error) {
                if (signal.aborted) {
                    return;
                }
                this.#backoff.fail();
                if (this.#backoff.failures === 1 || this.#backoff.failures === 3) {
                    this.#options.scope.captureException(error, {
                        isEscaped: true,
                        tags: {
                            "destack.space.id": this.#options.spaceId,
                            "destack.archive.failures": String(this.#backoff.failures),
                        },
                    });
                }
                try {
                    await this.#backoff.wait(signal);
                } catch (waitError) {
                    if (!signal.aborted) {
                        this.#options.scope.captureException(waitError, { isEscaped: true });
                    }
                }
            }
        }
    }

    /** Collect main and existing extra database files on disk, absent if main is missing. */
    async #collectDatabases(): Promise<
        readonly { readonly name: string; readonly filePath: string }[] | undefined
    > {
        // verify the main database exists and collect any present extra databases
        const { files } = this.#options.environment;
        if (!(await files.exists(this.#options.mainPath))) {
            return undefined;
        }
        const extras = await this.#options.databases();
        const existing: { readonly name: string; readonly filePath: string }[] = [
            { name: "", filePath: this.#options.mainPath },
        ];
        for (const extra of extras) {
            if (await files.exists(extra.filePath)) {
                existing.push({ name: extra.path, filePath: extra.filePath });
            }
        }

        return existing;
    }

    /** Prepare and upload a base snapshot or incremental multi-database WAL segment. */
    async #flushOnce(tag?: "deleted" | "moved"): Promise<void> {
        // require a bound primary database and existing files on disk
        const database = this.#database;
        const databases = database === undefined ? undefined : await this.#collectDatabases();
        if (database === undefined || databases === undefined) {
            return;
        }
        this.#store.wal.sync(databases);

        // retry a previously prepared segment verbatim, then continue if newer writes arrived
        if (this.#pending !== undefined && tag === undefined && !this.#needsBase) {
            await this.#deliver(this.#pending);
            if (!this.isDirty) {
                return;
            }
        }

        // snapshot write counter and move pending age to the upload before reading frames
        const written = this.#written;
        this.#uploadingSince = this.dirtySince();
        this.#waitingSince = undefined;
        const position: SpacePosition = { epoch: this.#epoch, sequence: this.#sequence + 1 };
        await this.#writePosition(database, position);
        this.#sequence = position.sequence;

        // decide base vs segment and deliver
        const currentNames = new Set(this.#entry?.databases.map((each) => each.name) ?? []);
        const mustPushBase =
            this.#needsBase ||
            this.#snapshot === null ||
            this.#entry === undefined ||
            currentNames.size !== databases.length ||
            databases.some((each) => !currentNames.has(each.name)) ||
            tag !== undefined ||
            this.#segmentCount >= MAX_SEGMENTS_PER_BASE ||
            this.#segmentBytes >= MAX_SEGMENT_BYTES_PER_BASE ||
            (this.#baseBytes > 0 && this.#segmentBytes >= this.#baseBytes);
        try {
            const delta = mustPushBase
                ? null
                : await SpaceArchiveWal.readDelta(
                      databases,
                      this.#cursors,
                      this.#options.environment.files,
                  );
            const upload: PreparedUpload =
                delta === null
                    ? {
                          kind: "base",
                          position,
                          databases,
                          written,
                          ...(tag === undefined ? {} : { tag }),
                      }
                    : {
                          kind: "segment",
                          position,
                          databases,
                          written,
                          frames: delta.frames,
                          nextCursors: delta.nextCursors,
                      };
            if (upload.kind === "segment") {
                this.#pending = upload;
            }
            await this.#deliver(upload);
        } catch (error) {
            // move the upload age back to waiting so a failed flush never hides unarchived age
            this.#waitingSince = this.dirtySince();
            this.#uploadingSince = undefined;
            if (this.#pending === undefined) {
                this.#needsBase = true;
            }
            throw error;
        }
    }

    /** Deliver one prepared base or segment upload, reconciling lost answers and fencing. */
    async #deliver(upload: PreparedUpload, isRetry = false): Promise<void> {
        // capture lease contact start before the upload request so slow answers never extend the lease
        const contactStartedAt = this.#options.environment.clock.now();
        let baseCursors: Map<string, SpaceArchiveCursor> | undefined;
        try {
            if (upload.kind === "base" || this.#snapshot === null || this.#entry === undefined) {
                const pushed = await this.#store.base({
                    position: upload.position,
                    databases: upload.databases,
                    mode: "current",
                    expected: this.#snapshot,
                    ...(upload.tag === undefined ? {} : { tag: upload.tag }),
                    onCursors: (cursors) => {
                        baseCursors = cursors;
                    },
                });
                this.#adopt(pushed.snapshot, {
                    resetSegments: true,
                    needsBase: false,
                    cursors: pushed.baseCursors,
                });
            } else {
                const pushed = await this.#store.segment({
                    expected: this.#snapshot,
                    position: upload.position,
                    frames: upload.frames ?? [],
                });
                this.#segmentBytes += pushed.bytes;
                this.#segmentCount += 1;
                this.#adopt(pushed.snapshot, { cursors: upload.nextCursors ?? new Map() });
            }
            this.#pending = undefined;
            await this.#finishFlush(upload, contactStartedAt);
        } catch (error) {
            const outcome = await this.#reconcileConflict(
                error,
                baseCursors === undefined ? upload : { ...upload, nextCursors: baseCursors },
                contactStartedAt,
            );
            if (outcome.action === "adopted") {
                return;
            }
            if (outcome.action === "retry" && !isRetry) {
                await this.#deliver(outcome.upload ?? upload, true);

                return;
            }
            throw error;
        }
    }

    /** Reconcile a conflict: fence on newer epoch, flush on closing, or retry. */
    async #reconcileConflict(
        error: unknown,
        upload: PreparedUpload,
        contactStartedAt: number,
    ): Promise<
        | { readonly action: "adopted" | "none" }
        | { readonly action: "retry"; readonly upload?: PreparedUpload }
    > {
        // read latest index, promoting a staged entry at our epoch when present
        if (!MachineError.is(error, "ARCHIVE_CONFLICT")) {
            return { action: "none" };
        }
        const beforePromote = await this.#store.read();
        const wasStaged =
            beforePromote !== null &&
            beforePromote.index.current === null &&
            beforePromote.index.staged?.position.epoch === this.#epoch;
        const latest = wasStaged
            ? await this.#store.promoteStaged(this.#epoch, await this.#store.read())
            : beforePromote;
        const current = latest?.index.current;
        if (latest === null || current === null || current === undefined) {
            return { action: "none" };
        }

        // fence when another owner advanced the bucket epoch or marked closing for a newer epoch
        const closing = latest.index.closing;
        if (
            !wasStaged &&
            (current.position.epoch > this.#epoch ||
                (closing !== undefined && closing.epoch > this.#epoch))
        ) {
            if (closing !== undefined && closing.epoch > this.#epoch) {
                await this.#finishClosingLocked(latest);
            } else {
                this.#fence();
            }

            return { action: "none" };
        }

        // adopt a lost answer when our exact `(epoch, sequence)` is already published
        if (
            !wasStaged &&
            current.position.epoch === this.#epoch &&
            current.position.sequence === upload.position.sequence
        ) {
            this.#adopt(latest, {
                resetSegments: upload.kind === "base",
                ...(upload.kind === "base" ? { needsBase: upload.nextCursors === undefined } : {}),
                cursors: upload.nextCursors ?? new Map(),
            });
            this.#pending = undefined;
            await this.#finishFlush(upload, contactStartedAt);

            return { action: "adopted" };
        }

        // adopt a newly promoted staged entry or an earlier epoch/sequence and retry
        const isEarlier =
            current.position.epoch < this.#epoch ||
            (current.position.epoch === this.#epoch &&
                current.position.sequence < upload.position.sequence);
        if (!wasStaged && !isEarlier) {
            return { action: "none" };
        }
        this.#adopt(latest);
        if (
            wasStaged &&
            upload.position.sequence <= current.position.sequence &&
            this.#database !== undefined
        ) {
            const position: SpacePosition = {
                epoch: this.#epoch,
                sequence: current.position.sequence + 1,
            };
            this.#sequence = Math.max(this.#sequence, position.sequence);
            await this.#writePosition(this.#database, position);

            return { action: "retry", upload: { ...upload, position } };
        }

        return { action: "retry" };
    }

    /** Fence immediately, then serialize the final closing flush under `#flushGate`. */
    async #finishClosing(latest: SpaceArchiveSnapshot): Promise<void> {
        this.#fence();
        await this.#flushGate.run(() => this.#finishClosingLocked(latest));
    }

    /** Flush unarchived WAL and confirm closing in one CAS, retrying within the takeover window. */
    async #finishClosingLocked(initial: SpaceArchiveSnapshot): Promise<void> {
        // fence immediately so no new writes can commit while the final flush runs
        this.#fence();
        const { clock } = this.#options.environment;
        const retry = new Backoff(
            CLOSING_FLUSH_RETRY,
            clock,
            { online: (signal) => waitAborted(signal) },
            () => 1,
        );
        let latest = initial;
        let shouldPushBase = false;
        for (;;) {
            // stop once closing is settled or elapsed; index CAS guards against late uploads
            const closing = latest.index.closing;
            const current = latest.index.current;
            if (
                closing === undefined ||
                closing.epoch <= this.#epoch ||
                closing.isConfirmed === true ||
                (current !== null && current.position.epoch > this.#epoch)
            ) {
                return;
            }
            if (clock.now() - closing.markedAt >= TAKEOVER_WAIT_MILLISECONDS) {
                const lostWrites = Math.max(0, this.#written - this.#archived);
                if (lostWrites > 0) {
                    this.#options.scope.captureException(
                        MachineError.of(
                            "ARCHIVE_BROKEN",
                            `space '${this.#options.spaceId}' lost '${lostWrites}' confirmed writes after closing takeover window elapsed`,
                        ),
                        {
                            isEscaped: true,
                            tags: {
                                "destack.space.id": this.#options.spaceId,
                                "destack.archive.lost_writes": String(lostWrites),
                            },
                        },
                    );
                }

                return;
            }

            // adopt the latest index and flush any remaining local WAL before confirming closing
            this.#snapshot = latest;
            try {
                const database = this.#database;
                const databases =
                    database === undefined ? undefined : await this.#collectDatabases();
                if (database === undefined || databases === undefined) {
                    await this.#store.confirmClosing(closing.epoch, latest);

                    return;
                }
                const delta = await this.#readCurrentDelta();
                if (
                    delta !== null &&
                    delta.frames.length === 0 &&
                    !this.isDirty &&
                    this.#pending === undefined
                ) {
                    await this.#store.confirmClosing(closing.epoch, latest);

                    return;
                }
                const position: SpacePosition = {
                    epoch: this.#epoch,
                    sequence: (current?.position.sequence ?? 0) + 1,
                };
                await this.#writePosition(database, position);
                this.#sequence = position.sequence;
                if (!shouldPushBase && delta !== null && current !== null) {
                    const finalDelta = await this.#readCurrentDelta();
                    if (finalDelta !== null) {
                        try {
                            const pushed = await this.#store.segment({
                                expected: latest,
                                position,
                                frames: finalDelta.frames,
                                confirmClosing: closing.epoch,
                            });
                            this.#adopt(pushed.snapshot, { cursors: finalDelta.nextCursors });
                            this.#pending = undefined;

                            return;
                        } catch (segmentError) {
                            if (!MachineError.is(segmentError, "ARCHIVE_CONFLICT")) {
                                throw segmentError;
                            }
                            // fall back to a fresh base when a prior flush already took this segment key
                            shouldPushBase = true;
                            const refreshed = await this.#store.read().catch(() => null);
                            if (refreshed !== null) {
                                latest = refreshed;
                            }
                            continue;
                        }
                    }
                }
                const pushed = await this.#store.base({
                    position,
                    databases,
                    mode: "current",
                    expected: latest,
                    confirmClosing: closing.epoch,
                });
                this.#adopt(pushed.snapshot, {
                    resetSegments: true,
                    needsBase: false,
                    cursors: pushed.baseCursors,
                });
                this.#pending = undefined;

                return;
            } catch (error) {
                // retry transient final-flush errors; top of loop enforces the 20 s bound and reports loss
                this.#options.scope.log.warn("destack.space.archive.closing_flush_failed", {
                    "destack.space.id": this.#options.spaceId,
                    "error.message": error instanceof Error ? error.message : String(error),
                });
                if (clock.now() - closing.markedAt < TAKEOVER_WAIT_MILLISECONDS) {
                    retry.fail();
                    await retry.wait();
                }
                const refreshed = await this.#store.read().catch(() => null);
                if (refreshed !== null) {
                    latest = refreshed;
                }
            }
        }
    }

    /** Commit only the writes observed before flushing, checkpointing only when clean. */
    async #finishFlush(upload: PreparedUpload, contactStartedAt: number): Promise<void> {
        // advance contact time from request start, reset backoff, and clear the upload age
        this.#lastBucketContactAt = Math.max(this.#lastBucketContactAt, contactStartedAt);
        this.#backoff.reset();
        this.#archived = Math.max(this.#archived, upload.written);
        this.#uploadingSince = undefined;
        if (!this.isDirty) {
            this.#waitingSince = undefined;
        }

        // checkpoint after a base at 4 MiB, or after a segment only at the 32 MiB ceiling
        if (!this.isDirty && this.#pending === undefined) {
            await this.#checkpointIfLarge(upload.databases, upload.kind === "base");
        }
    }

    /** Checkpoint WAL files exceeding 4 MiB after a base, or 32 MiB after a segment. */
    async #checkpointIfLarge(
        databases: readonly { readonly name: string; readonly filePath: string }[],
        isAfterBase: boolean,
    ): Promise<void> {
        // leave segment WALs intact below 32 MiB so salt resets do not force extra bases
        const { files } = this.#options.environment;
        const threshold = isAfterBase ? WAL_CHECKPOINT_BYTES : WAL_LIMIT_BYTES;
        for (const database of databases) {
            const walPath = `${database.filePath}-wal`;
            if (!(await files.exists(walPath))) {
                continue;
            }
            const stat = await files.stat(walPath);
            if (stat.size < threshold) {
                continue;
            }
            const mode = stat.size >= WAL_LIMIT_BYTES ? "RESTART" : "PASSIVE";
            if (
                !(await this.#store.wal.checkpoint(database.filePath, mode)) &&
                stat.size >= WAL_LIMIT_BYTES
            ) {
                this.#options.scope.log.warn("destack.space.archive.wal_over_limit", {
                    "destack.space.id": this.#options.spaceId,
                    "destack.archive.database": database.name,
                    "destack.archive.wal_bytes": stat.size,
                });
            }
        }
    }

    /** Wait until a write arrives or `signal` aborts. */
    #waitWrite(signal: AbortSignal): Promise<void> {
        if (this.isDirty || signal.aborted) {
            return Promise.resolve();
        }

        return new Promise<void>((resolve) => {
            // register wake and abort listeners so idle spaces use no timers
            const onAbort = () => {
                if (this.#wake === onWake) {
                    this.#wake = undefined;
                }
                resolve();
            };
            const onWake = () => {
                signal.removeEventListener("abort", onAbort);
                resolve();
            };
            this.#wake = onWake;
            signal.addEventListener("abort", onAbort, { once: true });
        });
    }
}
