import { Wal } from "../wal.ts";
import type { Environment } from "@destack/environment";

/** One database's WAL frames packed inside a multi-database segment object. */
export interface WalFrameSet {
    /** Relative database name (`""` for main, relative path for extras). */
    readonly name: string;
    /** Standalone valid SQLite WAL bytes (32-byte header + frames). */
    readonly walBytes: Uint8Array;
}

/** In-memory cursor tracking the last archived WAL position of one SQLite database. */
export interface WalCursor {
    /** First WAL salt word. */
    readonly salt1: number;
    /** Second WAL salt word. */
    readonly salt2: number;
    /** Byte offset into the `-wal` file of the end of the last archived commit. */
    readonly offset: number;
    /** Running WAL checksum at `offset`. */
    readonly checksum: readonly [number, number];
}

/** Read new committed WAL frames without mutating `cursors`, or null on WAL reset/missing WAL. */
export async function readWalDelta(
    databases: readonly { readonly name: string; readonly filePath: string }[],
    cursors: ReadonlyMap<string, WalCursor>,
    dirtyExtras: ReadonlySet<string>,
    files: Environment<"files">["files"],
): Promise<{
    readonly frames: WalFrameSet[];
    readonly nextCursors: Map<string, WalCursor>;
} | null> {
    // scan each database's WAL from its recorded cursor into a staged cursor map
    const frames: WalFrameSet[] = [];
    const nextCursors = new Map(cursors);
    for (const database of databases) {
        const walPath = `${database.filePath}-wal`;
        const cursor = cursors.get(database.name);
        const isDirtyExtra = dirtyExtras.has(database.name);
        const scan = await Wal.readCommittedFile(
            files,
            walPath,
            cursor === undefined
                ? undefined
                : {
                      expectedSalts: [cursor.salt1, cursor.salt2],
                      fromOffset: cursor.offset,
                      previousChecksum: cursor.checksum,
                  },
        );
        if (scan === "missing" || scan === "invalid") {
            // a missing or truncated WAL on a dirty or tracked DB means SQLite checkpointed and removed it
            if (cursor !== undefined || isDirtyExtra) {
                return null;
            }
            continue;
        }
        if (scan === "reset") {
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
export function packSegments(sets: readonly WalFrameSet[]): Uint8Array {
    // encode database names and compute exact output buffer size
    const encoder = new TextEncoder();
    const encoded = sets.map((set) => ({
        name: encoder.encode(set.name),
        wal: set.walBytes,
    }));
    const totalBytes =
        4 +
        encoded.reduce((sum, item) => sum + 4 + item.name.byteLength + 4 + item.wal.byteLength, 0);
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
export function unpackSegments(buffer: Uint8Array): WalFrameSet[] {
    // decode each length-prefixed database name and WAL byte buffer
    const decoder = new TextDecoder();
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    let offset = 0;
    const count = view.getUint32(offset, false);
    offset += 4;
    const result: WalFrameSet[] = [];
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
