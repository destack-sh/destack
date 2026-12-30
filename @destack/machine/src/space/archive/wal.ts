import { Database } from "bun:sqlite";
import type { Environment } from "@destack/environment";
import type { Identifier } from "@destack/schema";
import { MachineError } from "../../error/index.ts";
import { Wal, WAL_HEADER_BYTES } from "@destack/db/sqlite";

/** One database's WAL frames packed inside a multi-database segment object. */
export interface SpaceArchiveFrameSet {
    /** Relative database name (`""` for main, relative path for extras). */
    readonly name: string;
    /** Standalone valid SQLite WAL bytes (32-byte header + frames). */
    readonly walBytes: Uint8Array;
}

/** In-memory cursor tracking the last archived WAL position of one SQLite database. */
export interface SpaceArchiveCursor {
    /** First WAL salt word. */
    readonly salt1: number;
    /** Second WAL salt word. */
    readonly salt2: number;
    /** Byte offset into the `-wal` file of the end of the last archived commit. */
    readonly offset: number;
    /** Running WAL checksum at `offset`. */
    readonly checksum: readonly [number, number];
}

/** Persistent SQLite handles and WAL operations for one space's archive. */
export class SpaceArchiveWal {
    /** Host environment providing files and clock. */
    readonly #environment: Environment<"files">;
    /** Identifier of the archived space. */
    readonly #spaceId: Identifier<"space">;
    /** Persistent SQLite handles retaining each database's WAL until close. */
    readonly #handles = new Map<string, Database>();

    /** Create a WAL handle manager for one space. */
    constructor(environment: Environment<"files">, spaceId: Identifier<"space">) {
        this.#environment = environment;
        this.#spaceId = spaceId;
    }

    /** Close the persistent handle for one database file if open. */
    close(filePath: string): void {
        const handle = this.#handles.get(filePath);
        if (handle !== undefined) {
            handle.close();
            this.#handles.delete(filePath);
        }
    }

    /** Close persistent handles for databases no longer in `databases`. */
    sync(databases: readonly { readonly filePath: string }[]): void {
        const active = new Set(databases.map((each) => each.filePath));
        for (const [filePath, handle] of this.#handles) {
            if (!active.has(filePath)) {
                handle.close();
                this.#handles.delete(filePath);
            }
        }
    }

    /** Close every persistent archive SQLite handle. */
    closeAll(): void {
        for (const handle of this.#handles.values()) {
            handle.close();
        }
        this.#handles.clear();
    }

    /** Checkpoint one database on its persistent handle, yielding on busy. */
    async checkpoint(filePath: string, mode: "PASSIVE" | "RESTART" | "TRUNCATE"): Promise<boolean> {
        return await checkpointHandle(this.#handle(filePath), mode, this.#environment.clock);
    }

    /** Start an empty log for each database, or null if non-empty or busy. */
    async startAll(
        databases: readonly { readonly name: string; readonly filePath: string }[],
    ): Promise<Map<string, SpaceArchiveCursor> | null> {
        // open each handle first so its WAL stays alive, then verify empty and start a fresh log
        const { files } = this.#environment;
        const cursors = new Map<string, SpaceArchiveCursor>();
        for (const database of databases) {
            const handle = this.#handle(database.filePath);
            const walPath = `${database.filePath}-wal`;
            if ((await files.exists(walPath)) && (await files.stat(walPath)).size > 0) {
                return null;
            }
            if (!writeEmptyCommit(handle)) {
                return null;
            }
            const started = await readLogStart(handle, database.filePath, files, this.#spaceId);
            started.release();
            cursors.set(database.name, started.cursor);
        }

        return cursors;
    }

    /** Truncate the WAL, write an empty commit for fresh salts, and start a read mark. */
    async start(
        filePath: string,
        maxAttempts: number,
    ): Promise<{ readonly cursor: SpaceArchiveCursor; readonly release: () => void } | null> {
        // retry truncate and empty commit together while another connection writes
        const { files, clock } = this.#environment;
        const handle = this.#handle(filePath);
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

            return await readLogStart(handle, filePath, files, this.#spaceId);
        }

        return null;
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

    /** Checkpoint a restored database and verify every WAL frame applied. */
    static checkpointTruncate(target: string, spaceId: Identifier<"space">, key: string): void {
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

    /** Checkpoint a SQLite WAL database without blocking the event loop on busy readers. */
    static async checkpointFile(
        filePath: string,
        mode: "PASSIVE" | "RESTART" | "TRUNCATE",
        clock: Environment["clock"],
    ): Promise<boolean> {
        const handle = new Database(filePath);
        try {
            handle.run("PRAGMA busy_timeout = 0");

            return await checkpointHandle(handle, mode, clock);
        } finally {
            handle.close();
        }
    }

    /** Remove SQLite `-wal` and `-shm` sibling files beside `databasePath` if present. */
    static async removeSiblings(
        files: Environment<"files">["files"],
        databasePath: string,
    ): Promise<void> {
        await files.remove(`${databasePath}-wal`, { force: true });
        await files.remove(`${databasePath}-shm`, { force: true });
    }

    /** Read new committed WAL frames without mutating `cursors`, or null on reset/missing WAL. */
    static async readDelta(
        databases: readonly { readonly name: string; readonly filePath: string }[],
        cursors: ReadonlyMap<string, SpaceArchiveCursor>,
        files: Environment<"files">["files"],
    ): Promise<{
        readonly frames: SpaceArchiveFrameSet[];
        readonly nextCursors: Map<string, SpaceArchiveCursor>;
    } | null> {
        // scan each database's WAL from its recorded cursor into a staged cursor map
        const frames: SpaceArchiveFrameSet[] = [];
        const nextCursors = new Map(cursors);
        for (const database of databases) {
            const cursor = cursors.get(database.name);
            if (cursor === undefined) {
                return null;
            }
            const scan = await Wal.readCommittedFile(files, `${database.filePath}-wal`, {
                expectedSalts: [cursor.salt1, cursor.salt2],
                fromOffset: cursor.offset,
                previousChecksum: cursor.checksum,
            });
            if (scan === "missing" || scan === "invalid" || scan === "reset") {
                return null;
            }
            if (scan.segment !== undefined && scan.frameCount > 0) {
                frames.push({ name: database.name, walBytes: scan.segment });
            }
            nextCursors.set(database.name, {
                salt1: scan.header.salt1,
                salt2: scan.header.salt2,
                offset: scan.toOffset,
                checksum: scan.checksum,
            });
        }

        return { frames, nextCursors };
    }

    /** Pack multiple databases' WAL byte buffers into one binary frame stream. */
    static pack(sets: readonly SpaceArchiveFrameSet[]): Uint8Array<ArrayBuffer> {
        // encode database names and compute exact output buffer size
        const encoder = new TextEncoder();
        const encoded = sets.map((set) => ({
            name: encoder.encode(set.name),
            wal: set.walBytes,
        }));
        const totalBytes =
            4 +
            encoded.reduce(
                (sum, item) => sum + 4 + item.name.byteLength + 4 + item.wal.byteLength,
                0,
            );
        const output = new Uint8Array(totalBytes);
        const view = new DataView(output.buffer);
        let offset = 0;
        view.setUint32(offset, encoded.length, false);
        offset += 4;
        for (const item of encoded) {
            view.setUint32(offset, item.name.byteLength, false);
            offset += 4;
            output.set(item.name, offset);
            offset += item.name.byteLength;
            view.setUint32(offset, item.wal.byteLength, false);
            offset += 4;
            output.set(item.wal, offset);
            offset += item.wal.byteLength;
        }

        return output;
    }

    /** Unpack a binary multi-database segment buffer back into per-database WAL byte buffers. */
    static unpack(buffer: Uint8Array): SpaceArchiveFrameSet[] {
        // decode each length-prefixed database name and WAL byte buffer
        const decoder = new TextDecoder();
        const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        let offset = 0;
        const count = view.getUint32(offset, false);
        offset += 4;
        const result: SpaceArchiveFrameSet[] = [];
        for (let index = 0; index < count; index += 1) {
            const nameLength = view.getUint32(offset, false);
            offset += 4;
            const name = decoder.decode(buffer.subarray(offset, offset + nameLength));
            offset += nameLength;
            const walLength = view.getUint32(offset, false);
            offset += 4;
            const walBytes = buffer.slice(offset, offset + walLength);
            offset += walLength;
            result.push({ name, walBytes });
        }

        return result;
    }
}

/** Run `PRAGMA wal_checkpoint(<mode>)` and return its result row. */
function runCheckpoint(
    handle: Database,
    mode: "PASSIVE" | "RESTART" | "TRUNCATE",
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

/** Retry a busy checkpoint up to 500 ms so async readers finish. */
async function checkpointHandle(
    handle: Database,
    mode: "PASSIVE" | "RESTART" | "TRUNCATE",
    clock: Environment["clock"],
): Promise<boolean> {
    const maxAttempts = mode === "PASSIVE" ? 1 : 50;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const checkpoint = runCheckpoint(handle, mode);
        if (checkpoint.busy === 0) {
            return true;
        }
        if (attempt + 1 < maxAttempts) {
            await clock.sleep(10);
        }
    }

    return false;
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

/** Start a read transaction and read the WAL header cursor, releasing on error. */
async function readLogStart(
    handle: Database,
    sourcePath: string,
    files: Environment<"files">["files"],
    spaceId: Identifier<"space">,
): Promise<{ readonly cursor: SpaceArchiveCursor; readonly release: () => void }> {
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
