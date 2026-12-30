import { Database } from "bun:sqlite";
import type { Bucket } from "@destack/bucket";
import type { DatabaseConnection } from "@destack/db/database";
import type { Environment, Semaphore } from "@destack/environment";
import type { Identifier } from "@destack/schema";
import type { TelemetryScope } from "@destack/telemetry";
import { MachineError } from "../../error/index.ts";
import { SpaceDatabase } from "../database.ts";
import type { SpaceArchiveEntry, SpaceArchiveIndex, SpacePosition } from "./source.ts";
import { SpaceArchiveStore } from "./store.ts";
import { readWalDelta, type WalCursor, type WalFrameSet } from "./wal.ts";

/** Debounce interval between commits and WAL segment uploads (5 s). */
export const ARCHIVE_INTERVAL_MILLISECONDS = 5_000;

/** Maximum retry backoff when the regional bucket is unreachable (5 min). */
const ARCHIVE_MAX_BACKOFF_MILLISECONDS = 5 * 60 * 1000;

/** Duration without universe or bucket contact after which commits are refused (15 s). */
export const ARCHIVE_LEASE_MILLISECONDS = 15_000;

/** WAL file size triggering a non-blocking `PASSIVE` checkpoint after a clean flush (4 MiB). */
const WAL_CHECKPOINT_BYTES = 4 * 1024 * 1024;

/** WAL file size triggering a `RESTART` checkpoint after a clean flush (32 MiB). */
const WAL_LIMIT_BYTES = 32 * 1024 * 1024;

/** One prepared base or segment upload retained across retries and conflict reconciliation. */
interface PreparedUpload {
    /** Whether this upload writes a full base or an incremental WAL segment. */
    readonly kind: "base" | "segment";
    /** Target `(epoch, sequence)` written into `space_position` before reading frames. */
    readonly position: SpacePosition;
    /** Databases included in this upload. */
    readonly databases: readonly { readonly name: string; readonly filePath: string }[];
    /** Main change-log sequence observed before reading frames. */
    readonly logSequence: number;
    /** Extra-database notification counter observed before reading frames. */
    readonly extraVersion: number;
    /** Optional lifecycle tag when archiving a leaving space. */
    readonly tag?: "deleted" | "moved";
    /** Packed WAL frame sets for a segment upload. */
    readonly frames?: readonly WalFrameSet[];
    /** Staged WAL cursors promoted only after the segment succeeds. */
    readonly nextCursors?: ReadonlyMap<string, WalCursor>;
}

/** Continuous regional archiver for one primary space and its extra SQLite databases. */
export class SpaceArchive {
    /** Regional bucket store for this space. */
    readonly #store: SpaceArchiveStore;
    /** Host environment providing files, clock, crypto, and randomness. */
    readonly #environment: Environment<"files">;
    /** Identifier of the archived space. */
    readonly #spaceId: Identifier<"space">;
    /** Space's open main SQLite connection. */
    readonly #database: DatabaseConnection;
    /** Placement epoch owned by this archiver. */
    readonly #epoch: number;
    /** Path to the space's main SQLite database on disk. */
    readonly #mainPath: string;
    /** Resolver listing additional SQLite databases belonging to this space. */
    readonly #databasesResolver: () => Promise<
        readonly { readonly path: string; readonly filePath: string }[]
    >;
    /** Telemetry scope logging archive degradation and fencing. */
    readonly #scope: TelemetryScope;
    /** Callback reading the last confirmed universe contact timestamp. */
    readonly #universeContactAt: () => number;
    /** Optional callback invoked when ETag fencing detects another owner took the space. */
    readonly #onFenced: (() => void) | undefined;
    /** Latest `SpaceArchiveEntry` published for this space. */
    #entry: SpaceArchiveEntry | undefined;
    /** ETag of `index.json` matching `#entry`, null when no index exists yet. */
    #etag: string | null = null;
    /** Current sequence written into `space_position`. */
    #sequence: number;
    /** Whether the next flush must push a fresh base instead of a WAL segment. */
    #needsBase = true;
    /** Cumulative compressed segment bytes uploaded since the last base. */
    #segmentBytes = 0;
    /** Total uncompressed bytes of the last base. */
    #baseBytes = 0;
    /** In-memory WAL cursors keyed by database name (`""` for main). */
    #cursors = new Map<string, WalCursor>();
    /** Retained segment upload so retries send the exact same bytes and key. */
    #pending: PreparedUpload | undefined;
    /** Extra database names notified since the last flush began. */
    readonly #dirtyExtras = new Set<string>();
    /** Change-log sequence last archived. */
    #lastLogSequence = -1;
    /** Monotonic counter bumped on every `notify()` call. */
    #extraWriteVersion = 0;
    /** Whether an extra write was notified since the last flush began. */
    #hasExtraWrite = false;
    /** Waiter resolved when `notify()` runs. */
    #wakeExtra: (() => void) | undefined;
    /** Milliseconds since epoch of the oldest unarchived write, absent when clean. */
    #dirtySince: number | undefined;
    /** Milliseconds since epoch of the last confirmed bucket contact. */
    #lastBucketContactAt: number;
    /** Consecutive flush failures for exponential backoff. */
    #failures = 0;
    /** Serialized in-flight flush promise. */
    #inFlight: Promise<void> | undefined;
    /** Abort controller stopping the background loop. */
    #loopAbort: AbortController | undefined;
    /** Completion promise of the background loop. */
    #loopDone: Promise<void> | undefined;
    /** Whether this archiver has been closed or fenced. */
    #isClosed = false;
    /** Whether this archiver was fenced by a higher epoch in the bucket. */
    #isFenced = false;

    /** Create a running archiver for one primary space. */
    constructor(options: {
        readonly bucket: Bucket;
        readonly environment: Environment<"files">;
        readonly spaceId: Identifier<"space">;
        readonly database: DatabaseConnection;
        readonly epoch: number;
        readonly sequence: number;
        readonly mainPath: string;
        readonly databases: () => Promise<
            readonly { readonly path: string; readonly filePath: string }[]
        >;
        readonly universeContactAt: () => number;
        readonly scope: TelemetryScope;
        readonly semaphore?: Semaphore;
        readonly initial?: { readonly index: SpaceArchiveIndex; readonly etag: string } | null;
        readonly canResumeDirectly?: boolean;
        readonly onFenced?: () => void;
    }) {
        // bind bucket store, database connection, and placement epoch
        this.#store = new SpaceArchiveStore(
            options.bucket,
            options.environment,
            options.spaceId,
            options.semaphore,
        );
        this.#environment = options.environment;
        this.#spaceId = options.spaceId;
        this.#database = options.database;
        this.#epoch = options.epoch;
        this.#sequence = options.sequence;
        this.#mainPath = options.mainPath;
        this.#databasesResolver = options.databases;
        this.#universeContactAt = options.universeContactAt;
        this.#scope = options.scope;
        this.#onFenced = options.onFenced;
        this.#lastBucketContactAt = options.environment.clock.now();

        // seed archive state from the index read at open
        if (options.initial !== undefined && options.initial !== null) {
            this.#etag = options.initial.etag;
            if (options.initial.index.current !== null) {
                this.#entry = options.initial.index.current;
                this.#baseBytes = this.#entry.databases.reduce((sum, each) => sum + each.bytes, 0);
                if (
                    options.canResumeDirectly === true &&
                    this.#entry.position.epoch === options.epoch &&
                    this.#entry.position.sequence === options.sequence
                ) {
                    this.#needsBase = false;
                }
            }
        }
    }

    /** Push a tagged archive (`deleted` or `moved`) so regional purge cleans it after retention. */
    static async mark(
        bucket: Bucket,
        environment: Environment<"files">,
        spaceId: Identifier<"space">,
        options: {
            readonly position: SpacePosition;
            readonly databases: readonly { readonly name: string; readonly filePath: string }[];
            readonly tag: "deleted" | "moved";
        },
    ): Promise<void> {
        const store = new SpaceArchiveStore(bucket, environment, spaceId);
        const existing = await store.read();
        await store.base({
            position: options.position,
            databases: options.databases,
            mode: "current",
            expectedEtag: existing?.etag ?? null,
            tag: options.tag,
        });
    }

    /** Whether this space has unarchived changes waiting for the next flush. */
    get isDirty(): boolean {
        return this.#dirtySince !== undefined || this.#hasExtraWrite;
    }

    /** Whether at least one archive has been published for this space. */
    get hasArchived(): boolean {
        return this.#entry !== undefined;
    }

    /** Milliseconds since epoch of the oldest unarchived write, absent when clean. */
    dirtySince(): number | undefined {
        return this.#dirtySince;
    }

    /** Milliseconds since epoch of the last confirmed bucket contact. */
    lastContact(): number {
        return this.#lastBucketContactAt;
    }

    /** Refuse commits when fenced, closed, or unreachable for 15 s. */
    async checkLease(): Promise<void> {
        // refuse immediately when fenced or closed (guard stays bound for the connection's whole life)
        if (this.#isFenced) {
            throw MachineError.of(
                "SPACE_UNAVAILABLE",
                `space '${this.#spaceId}' is unavailable: fenced by a newer owner`,
            );
        }
        if (this.#isClosed) {
            throw MachineError.of(
                "SPACE_UNAVAILABLE",
                `space '${this.#spaceId}' is unavailable: archive is closed`,
            );
        }
        const now = this.#environment.clock.now();
        if (
            now - this.#lastBucketContactAt < ARCHIVE_LEASE_MILLISECONDS ||
            now - this.#universeContactAt() < ARCHIVE_LEASE_MILLISECONDS
        ) {
            return;
        }

        // both contacts are older than 15 s: probe index.json with one HEAD before refusing
        try {
            const head = await this.#store.head();
            if (head !== null && head.etag !== this.#etag) {
                const latest = await this.#store.read();
                const current = latest?.index.current;
                if (
                    current !== null &&
                    current !== undefined &&
                    current.position.epoch > this.#epoch
                ) {
                    this.#fence();
                    throw MachineError.of(
                        "SPACE_UNAVAILABLE",
                        `space '${this.#spaceId}' is unavailable: fenced by a newer owner`,
                    );
                }
            }
            this.#lastBucketContactAt = this.#environment.clock.now();
        } catch (error) {
            if (MachineError.is(error, "SPACE_UNAVAILABLE")) {
                throw error;
            }
            throw MachineError.of(
                "SPACE_UNAVAILABLE",
                `space '${this.#spaceId}' is unavailable: cut off from universe and bucket`,
                { retryAfter: 5000 },
            );
        }
    }

    /** Mark that an extra database committed a write so the loop wakes and archives it. */
    notify(databaseName: string): void {
        if (this.#isClosed) {
            return;
        }
        this.#dirtyExtras.add(databaseName);
        this.#extraWriteVersion += 1;
        this.#hasExtraWrite = true;
        this.#dirtySince ??= this.#environment.clock.now();
        const wake = this.#wakeExtra;
        this.#wakeExtra = undefined;
        wake?.();
    }

    /** Bind the commit lease guard to the main database and start the background loop. */
    start(log: Pick<DatabaseConnection["log"], "position" | "waitUntil">): void {
        if (this.#loopAbort !== undefined || this.#isClosed) {
            return;
        }
        this.#database.beforeWrite(() => this.checkLease());
        const abort = new AbortController();
        this.#loopAbort = abort;
        this.#loopDone = this.#runLoop(log, abort.signal);
    }

    /** Flush any pending changes immediately and wait for the upload to complete. */
    async sync(options?: {
        readonly forceBase?: boolean;
        readonly tag?: "deleted" | "moved";
    }): Promise<void> {
        // wait for any in-flight flush, then flush once
        while (this.#inFlight !== undefined) {
            await this.#inFlight;
        }
        if (this.#isClosed) {
            return;
        }
        if (options?.forceBase === true) {
            this.#needsBase = true;
            this.#pending = undefined;
        }
        const task = this.#flushOnce(options?.tag);
        this.#inFlight = task;
        try {
            await task;
        } finally {
            if (this.#inFlight === task) {
                this.#inFlight = undefined;
            }
        }
    }

    /** Stop the background loop, await any in-flight flush, and flush remaining dirty changes. */
    async close(flush = true): Promise<void> {
        // stop background loop and keep commit guard active for the connection's remaining life
        this.#isClosed = true;
        this.#loopAbort?.abort();
        await this.#loopDone;

        // leave a failed upload to its caller, the last flush uploads it again
        let isInFlightFailed = false;
        while (this.#inFlight !== undefined) {
            try {
                await this.#inFlight;
            } catch {
                isInFlightFailed = true;
            }
        }
        if (
            flush &&
            !this.#isFenced &&
            (isInFlightFailed ||
                this.#dirtySince !== undefined ||
                this.#hasExtraWrite ||
                this.#pending !== undefined)
        ) {
            await this.#flushOnce().catch((error: unknown) => {
                if (!this.#isFenced && !MachineError.is(error, "ARCHIVE_CONFLICT")) {
                    this.#scope.captureException(error, { isEscaped: true });
                }
            });
        }
    }

    /** Mark this archiver fenced, stop its loop, and fire `onFenced`. */
    #fence(): void {
        // mark fenced and closed, stop background loop, and notify owner
        this.#isFenced = true;
        this.#isClosed = true;
        this.#loopAbort?.abort();
        this.#onFenced?.();
    }

    /** Wait for main change-log commits or extra-database notifications, flushing after 5 s. */
    async #runLoop(
        log: Pick<DatabaseConnection["log"], "position" | "waitUntil">,
        signal: AbortSignal,
    ): Promise<void> {
        // spread initial wake jitter across the 5 s interval
        const { clock, random } = this.#environment;
        const jitterBytes = random.bytes(4);
        const initialJitter =
            new DataView(jitterBytes.buffer, jitterBytes.byteOffset, 4).getUint32(0, false) %
            ARCHIVE_INTERVAL_MILLISECONDS;
        let isFirstWake = true;

        // wait for commits or extra-database writes and flush after debounce
        while (!signal.aborted) {
            try {
                const observed = Math.max(this.#lastLogSequence, 0);
                const wake = new AbortController();
                const onAbort = () => wake.abort();
                signal.addEventListener("abort", onAbort, { once: true });
                try {
                    await Promise.race([
                        log.waitUntil(
                            async () => (await log.position()).sequence > observed,
                            wake.signal,
                        ),
                        this.#waitExtra(wake.signal),
                    ]);
                } finally {
                    signal.removeEventListener("abort", onAbort);
                    wake.abort();
                }
                if (signal.aborted) {
                    return;
                }
                this.#dirtySince ??= clock.now();
                const delay =
                    this.#failures > 0
                        ? 0
                        : isFirstWake
                          ? initialJitter
                          : ARCHIVE_INTERVAL_MILLISECONDS;
                isFirstWake = false;
                if (delay > 0) {
                    await clock.sleep(delay, signal);
                }
                if (signal.aborted) {
                    return;
                }
                await this.#flushSerialized();
            } catch (error) {
                if (signal.aborted) {
                    return;
                }
                this.#failures += 1;
                if (this.#failures === 1 || this.#failures === 3) {
                    this.#scope.captureException(error, {
                        isEscaped: true,
                        tags: {
                            "destack.space.id": this.#spaceId,
                            "destack.archive.failures": String(this.#failures),
                        },
                    });
                }
                await clock.sleep(retryBackoff(this.#failures), signal).catch(() => {});
            }
        }
    }

    /** Serialize a loop-triggered flush against manual syncs. */
    async #flushSerialized(): Promise<void> {
        // serialize loop flushes against concurrent manual syncs
        while (this.#inFlight !== undefined) {
            await this.#inFlight;
        }
        if (this.#isClosed) {
            return;
        }
        const task = this.#flushOnce();
        this.#inFlight = task;
        try {
            await task;
        } finally {
            if (this.#inFlight === task) {
                this.#inFlight = undefined;
            }
        }
    }

    /** Prepare and upload a base snapshot or incremental multi-database WAL segment. */
    async #flushOnce(tag?: "deleted" | "moved"): Promise<void> {
        // collect main and existing extra database files on disk
        const { files } = this.#environment;
        if (!(await files.exists(this.#mainPath))) {
            return;
        }
        const extras = await this.#databasesResolver();
        const existingExtras: { readonly path: string; readonly filePath: string }[] = [];
        for (const extra of extras) {
            if (await files.exists(extra.filePath)) {
                existingExtras.push(extra);
            }
        }
        const databases = [
            { name: "", filePath: this.#mainPath },
            ...existingExtras.map((extra) => ({ name: extra.path, filePath: extra.filePath })),
        ];

        // retry a previously prepared segment verbatim under the exact same key
        if (this.#pending !== undefined && tag === undefined && !this.#needsBase) {
            await this.#deliver(this.#pending);

            return;
        }

        // snapshot write marks BEFORE reading frames so concurrent writes during upload stay dirty
        const logSequence = (await this.#database.log.position()).sequence;
        const extraVersion = this.#extraWriteVersion;
        const nextSequence = this.#sequence + 1;
        const position: SpacePosition = { epoch: this.#epoch, sequence: nextSequence };
        await SpaceDatabase.writePosition(this.#database, this.#spaceId, position);
        this.#sequence = nextSequence;

        // decide base vs segment (base if forced, missing, new extra DB, WAL missing, or segments >= base)
        const currentNames = new Set(this.#entry?.databases.map((each) => each.name) ?? []);
        const hasNewExtra = existingExtras.some((extra) => !currentNames.has(extra.path));
        const mustPushBase =
            this.#needsBase ||
            this.#entry === undefined ||
            this.#etag === null ||
            hasNewExtra ||
            tag !== undefined ||
            (this.#baseBytes > 0 && this.#segmentBytes >= this.#baseBytes);

        // build and deliver a base or segment; force a fresh base if a flush fails without #pending
        try {
            const delta = mustPushBase
                ? null
                : await readWalDelta(databases, this.#cursors, this.#dirtyExtras, files);
            const upload: PreparedUpload =
                delta === null
                    ? {
                          kind: "base",
                          position,
                          databases,
                          logSequence,
                          extraVersion,
                          ...(tag === undefined ? {} : { tag }),
                      }
                    : {
                          kind: "segment",
                          position,
                          databases,
                          logSequence,
                          extraVersion,
                          frames: delta.frames,
                          nextCursors: delta.nextCursors,
                      };
            if (upload.kind === "segment") {
                this.#pending = upload;
            }
            await this.#deliver(upload);
        } catch (error) {
            if (this.#pending === undefined) {
                this.#needsBase = true;
            }
            throw error;
        }
    }

    /** Deliver one prepared base or segment upload, reconciling lost answers and fencing. */
    async #deliver(upload: PreparedUpload, isRetry = false): Promise<void> {
        // upload either base or segment via SpaceArchiveStore
        try {
            if (upload.kind === "base" || this.#entry === undefined || this.#etag === null) {
                const pushed = await this.#store.base({
                    position: upload.position,
                    databases: upload.databases,
                    mode: "current",
                    expectedEtag: this.#etag,
                    ...(upload.tag === undefined ? {} : { tag: upload.tag }),
                });
                this.#entry = pushed.entry;
                this.#etag = pushed.etag;
                this.#baseBytes = pushed.entry.databases.reduce((sum, each) => sum + each.bytes, 0);
                this.#segmentBytes = 0;
                this.#needsBase = false;
                this.#cursors.clear();
            } else {
                const pushed = await this.#store.segment({
                    entry: this.#entry,
                    position: upload.position,
                    frames: upload.frames ?? [],
                    expectedEtag: this.#etag,
                });
                this.#entry = pushed.entry;
                this.#etag = pushed.etag;
                this.#segmentBytes += pushed.bytes;
                this.#cursors = new Map(upload.nextCursors);
            }
            this.#pending = undefined;
            await this.#finishFlush(upload);
        } catch (error) {
            const outcome = await this.#reconcileConflict(error, upload);
            if (outcome === "adopted") {
                return;
            }
            if (outcome === "retry" && !isRetry) {
                await this.#deliver(upload, true);

                return;
            }
            throw error;
        }
    }

    /** Reconcile `ARCHIVE_CONFLICT`: fence on newer epoch or adopt a lost answer. */
    async #reconcileConflict(
        error: unknown,
        upload: PreparedUpload,
    ): Promise<"adopted" | "retry" | "none"> {
        if (!MachineError.is(error, "ARCHIVE_CONFLICT")) {
            return "none";
        }
        const latest = await this.#store.read();
        const current = latest?.index.current;
        if (latest === null || current === null || current === undefined) {
            return "none";
        }

        // another owner advanced the bucket epoch: fence immediately
        if (current.position.epoch > this.#epoch) {
            this.#fence();

            return "none";
        }

        // same epoch and our own sequence: our index put succeeded and only its answer was lost
        if (
            current.position.epoch === this.#epoch &&
            current.position.sequence === upload.position.sequence
        ) {
            this.#entry = current;
            this.#etag = latest.etag;
            if (upload.kind === "base") {
                this.#baseBytes = current.databases.reduce((sum, each) => sum + each.bytes, 0);
                this.#segmentBytes = 0;
                this.#needsBase = false;
                this.#cursors.clear();
            } else {
                this.#cursors = new Map(upload.nextCursors);
            }
            this.#pending = undefined;
            await this.#finishFlush(upload);

            return "adopted";
        }

        // lower epoch (old owner wrote before being fenced) or earlier sequence: adopt ETag and retry
        if (
            current.position.epoch < this.#epoch ||
            (current.position.epoch === this.#epoch &&
                current.position.sequence < upload.position.sequence)
        ) {
            this.#entry = current;
            this.#etag = latest.etag;
            this.#baseBytes = current.databases.reduce((sum, each) => sum + each.bytes, 0);

            return "retry";
        }

        return "none";
    }

    /** Commit only the write marks observed before flushing, checkpointing only when clean. */
    async #finishFlush(upload: PreparedUpload): Promise<void> {
        // advance contact time, reset backoff, and clear only what was archived
        const { clock } = this.#environment;
        this.#lastBucketContactAt = clock.now();
        this.#failures = 0;
        this.#lastLogSequence = upload.logSequence;
        const currentLogSequence = (await this.#database.log.position()).sequence;
        const hasConcurrentExtra = this.#extraWriteVersion !== upload.extraVersion;
        const hasConcurrentLog = currentLogSequence > upload.logSequence;
        if (!hasConcurrentExtra) {
            this.#dirtyExtras.clear();
        }
        this.#hasExtraWrite = hasConcurrentExtra;
        this.#dirtySince = hasConcurrentExtra || hasConcurrentLog ? clock.now() : undefined;

        // checkpoint large WALs only when completely clean so unarchived frames are never folded away
        if (!hasConcurrentExtra && !hasConcurrentLog && this.#pending === undefined) {
            await this.#checkpointIfLarge(upload.databases);
        }
    }

    /** Run a non-blocking checkpoint on any database whose WAL exceeds 4 MiB, yielding on busy. */
    async #checkpointIfLarge(
        databases: readonly { readonly name: string; readonly filePath: string }[],
    ): Promise<void> {
        const { files, clock } = this.#environment;
        for (const database of databases) {
            const walPath = `${database.filePath}-wal`;
            if (!(await files.exists(walPath))) {
                continue;
            }
            const stat = await files.stat(walPath);
            if (stat.size < WAL_CHECKPOINT_BYTES) {
                continue;
            }
            const mode = stat.size >= WAL_LIMIT_BYTES ? "RESTART" : "PASSIVE";
            const isCheckpointed = await checkpointDatabase(database.filePath, mode, clock);
            if (!isCheckpointed && stat.size >= WAL_LIMIT_BYTES) {
                this.#scope.log.warn("destack.space.archive.wal_over_limit", {
                    "destack.space.id": this.#spaceId,
                    "destack.archive.database": database.name,
                    "destack.archive.wal_bytes": stat.size,
                });
            }
        }
    }

    /** Wait until an extra database notifies a write or `signal` aborts. */
    #waitExtra(signal: AbortSignal): Promise<void> {
        if (this.#hasExtraWrite || signal.aborted) {
            return Promise.resolve();
        }

        return new Promise<void>((resolve) => {
            // register wake and abort listeners so idle spaces hold no timers
            const onAbort = () => {
                if (this.#wakeExtra === onWake) {
                    this.#wakeExtra = undefined;
                }
                resolve();
            };
            const onWake = () => {
                signal.removeEventListener("abort", onAbort);
                resolve();
            };
            this.#wakeExtra = onWake;
            signal.addEventListener("abort", onAbort, { once: true });
        });
    }
}

/** Compute exponential retry backoff for consecutive archive failures, capped at 5 minutes. */
function retryBackoff(failures: number): number {
    const exponent = Math.min(Math.max(failures - 1, 0), 6);

    return Math.min(
        ARCHIVE_INTERVAL_MILLISECONDS * 2 ** exponent,
        ARCHIVE_MAX_BACKOFF_MILLISECONDS,
    );
}

/** Checkpoint a SQLite WAL database without blocking the event loop on busy readers. */
export async function checkpointDatabase(
    filePath: string,
    mode: "PASSIVE" | "RESTART" | "TRUNCATE",
    clock: Environment["clock"],
): Promise<boolean> {
    // use busy_timeout = 0 and yield between retries so same-process async readers can finish
    const maxAttempts = mode === "PASSIVE" ? 1 : 50;
    const handle = new Database(filePath);
    try {
        handle.run("PRAGMA busy_timeout = 0");
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
            const row = handle
                .query<
                    { readonly busy: number; readonly log: number; readonly checkpointed: number },
                    []
                >(`PRAGMA wal_checkpoint(${mode})`)
                .get();
            if (row === null || row.busy === 0) {
                return true;
            }
            if (attempt + 1 < maxAttempts) {
                await clock.sleep(10);
            }
        }

        return false;
    } finally {
        handle.close();
    }
}
