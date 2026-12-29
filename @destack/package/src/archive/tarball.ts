import { ChunkReader, type Compression, Pipe } from "@destack/environment";
import { PackageError } from "../error/index.ts";

/** Shared UTF-8 decoder for tar headers. */
const DECODER = new TextDecoder();

/** The size of a tar block, with a header or a slice of a file. */
const BLOCK_BYTES = 512;

/** The bytes the archive's stream sends at once: 64 KiB, a typical socket buffer. */
const CHUNK_BYTES = 64 * 1024;

/** The longest file name that fits a ustar header's name field. */
const NAME_BYTES = 100;

/** The longest directory prefix that fits a ustar header's prefix field. */
const PREFIX_BYTES = 155;

/** The largest size a ustar header's size field writes: 11 octal digits, 8 GiB minus one byte. */
const MAX_SIZE = 8 ** 11 - 1;

/** The longest entry beside the files, such as a PAX header: 1 MiB, as in Go's archive/tar. */
const MAX_RECORD_BYTES = 1024 * 1024;

/** The permissions of every archived file: readable by all, written by the owner. */
const FILE_MODE = 0o644;

/** One regular file of a tarball: its path, its size, and its bytes streamed in order. */
export interface TarballEntry {
    /** The path within the archive. */
    readonly path: string;
    /** The file's size in bytes, which its header records before its bytes. */
    readonly size: number;
    /** The file's bytes, read in order before the next entry's. */
    readonly body: AsyncIterable<Uint8Array>;
}

/** Make and read tarball entries. */
export const TarballEntry = {
    /** Make an entry of a file's whole bytes. */
    of(path: string, contents: Uint8Array): TarballEntry {
        return {
            path,
            size: contents.byteLength,
            body: (async function* () {
                yield contents;
            })(),
        };
    },

    /** Count the bytes an entry of a size takes in a tarball, its header block included. */
    length(size: number): number {
        const extended = size > MAX_SIZE ? 2 * BLOCK_BYTES : 0;

        return extended + BLOCK_BYTES + Math.ceil(size / BLOCK_BYTES) * BLOCK_BYTES;
    },

    /** Read an entry's whole bytes. */
    async bytes(entry: TarballEntry): Promise<Uint8Array<ArrayBuffer>> {
        // return a single full chunk directly, copying only multi-chunk entries
        let bytes: Uint8Array<ArrayBuffer> | undefined;
        let offset = 0;
        for await (const chunk of entry.body) {
            if (bytes === undefined && chunk.byteLength === entry.size) {
                return view(chunk);
            }
            bytes ??= new Uint8Array(entry.size);
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }

        return bytes ?? new Uint8Array(entry.size);
    },

    /** Read an entry's whole bytes as UTF-8 text. */
    async text(entry: TarballEntry): Promise<string> {
        return new TextDecoder().decode(await TarballEntry.bytes(entry));
    },
};

/** A ustar archive of regular files, equal entries always giving equal bytes. */
export const Tarball = {
    /** Stream entries: each file's ustar blocks, then the two end blocks. */
    stream(entries: AsyncIterable<TarballEntry>): ReadableStream<Uint8Array<ArrayBuffer>> {
        // pull chunks of about a socket buffer each, stopping the entries when the reader cancels
        const chunks = archive(entries);

        return new ReadableStream<Uint8Array<ArrayBuffer>>({
            async pull(controller) {
                // gather the archive's pieces up to a chunk
                const pieces: Uint8Array<ArrayBuffer>[] = [];
                let size = 0;
                let next = await chunks.next();
                while (next.done !== true) {
                    pieces.push(next.value);
                    size += next.value.byteLength;
                    if (size >= CHUNK_BYTES) {
                        break;
                    }
                    next = await chunks.next();
                }

                // send the gathered bytes, then close at the end
                if (size > 0) {
                    controller.enqueue(join(pieces, size));
                }
                if (next.done === true) {
                    controller.close();
                }
            },
            async cancel() {
                await chunks.return(undefined);
            },
        });
    },

    /** Stream entries as a gzipped archive, equal entries giving equal bytes. */
    gzip(
        entries: AsyncIterable<TarballEntry>,
        compression: Compression,
    ): ReadableStream<Uint8Array<ArrayBuffer>> {
        return Pipe.through(Tarball.stream(entries), compression.compress("gzip"));
    },

    /** Read a ustar archive's regular files in order, refusing a malformed one. */
    async *read(stream: AsyncIterable<Uint8Array>): AsyncGenerator<TarballEntry, void, undefined> {
        // read the archive's bytes through a cursor over its chunks
        await using reader = new ChunkReader(stream, () =>
            PackageError.of("FILE_INVALID", "tarball is invalid: ends before its last entry"),
        );

        let extended: PaxHeader = {};
        for (;;) {
            // end at the first zero block, and refuse a header whose checksum fails
            const head = await reader.read(BLOCK_BYTES);
            if (head.every((byte) => byte === 0)) {
                await readEnd(reader);
                return;
            }
            if (readOctal(head, 148, 8) !== checksum(head)) {
                throw PackageError.of(
                    "FILE_INVALID",
                    "tarball is invalid: a header checksum fails",
                );
            }

            // read the PAX records of the next file, skipping other entries' bytes
            const type = String.fromCharCode(head[156] ?? 0);
            const isFile = type === "0" || type === "\u0000";
            const size = (isFile ? extended.size : undefined) ?? readOctal(head, 124, 12);
            if (!Number.isSafeInteger(size) || size < 0) {
                throw PackageError.of("FILE_INVALID", "tarball is invalid: an entry has no size");
            }
            const padded = Math.ceil(size / BLOCK_BYTES) * BLOCK_BYTES;
            if (!isFile) {
                // refuse records longer than any path needs, as they are read whole
                if (size > MAX_RECORD_BYTES) {
                    throw PackageError.of(
                        "FILE_INVALID",
                        `tarball is invalid: a header has ${String(size)} bytes of records`,
                    );
                }
                const records = (await reader.read(padded)).subarray(0, size);
                extended = type === "x" ? { ...extended, ...readPax(records) } : extended;
                continue;
            }

            // yield a regular file whose body streams its bytes, draining what its reader skips
            const body = reader.stream(size);
            yield { path: extended.path ?? readName(head), size, body };
            extended = {};
            const drained = body[Symbol.asyncIterator]();
            while ((await drained.next()).done !== true) {
                // drain what the reader left
            }
            await reader.read(padded - size);
        }
    },
};

/** Read the rest of an archive's stream, refusing bytes other than zero padding. */
async function readEnd(reader: ChunkReader): Promise<void> {
    for await (const chunk of reader.rest()) {
        if (!chunk.every((byte) => byte === 0)) {
            throw PackageError.of("FILE_INVALID", "tarball is invalid: has bytes after its end");
        }
    }
}

/** Read an octal field of a header, ending at its first NUL or space. */
function readOctal(head: Uint8Array, offset: number, length: number): number {
    const text = DECODER.decode(head.subarray(offset, offset + length));

    return Number.parseInt(text.replace(/[\u0000 ].*$/su, "") || "0", 8);
}

/** Sum a header with its checksum field read as spaces, as ustar does. */
function checksum(head: Uint8Array): number {
    let sum = 0;
    for (let index = 0; index < BLOCK_BYTES; index++) {
        sum += index >= 148 && index < 156 ? 0x20 : (head[index] ?? 0);
    }

    return sum;
}

/** Read a header's path: its prefix and name joined by a slash, each ending at its first NUL. */
function readName(head: Uint8Array): string {
    // read each field up to its first NUL, then join the prefix and name
    const field = (offset: number, length: number) =>
        DECODER.decode(head.subarray(offset, offset + length)).replace(/\u0000.*$/su, "");
    const prefix = field(345, PREFIX_BYTES);
    const name = field(0, NAME_BYTES);

    return prefix === "" ? name : `${prefix}/${name}`;
}

/** What a PAX extended header has of the next file, in place of its ustar header. */
interface PaxHeader {
    /** The path. */
    readonly path?: string;
    /** The size in bytes. */
    readonly size?: number;
}

/** Read the path and the size of a PAX extended header. */
function readPax(records: Uint8Array): PaxHeader {
    // read each record by its length, as a path may have line breaks
    const values = new Map<string, string>();
    let rest = records;
    while (rest.byteLength > 0) {
        const digits = DECODER.decode(rest.subarray(0, rest.indexOf(0x20)));
        const length = /^\d+$/u.test(digits) ? Number.parseInt(digits, 10) : 0;
        const record = DECODER.decode(rest.subarray(digits.length + 1, length));
        const split = record.indexOf("=");
        if (length > rest.byteLength || split === -1 || !record.endsWith("\n")) {
            throw PackageError.of("FILE_INVALID", "tarball is invalid: has an invalid record");
        }
        values.set(record.slice(0, split), record.slice(split + 1, -1));
        rest = rest.subarray(length);
    }

    // take the path and the size
    const path = values.get("path");
    const size = values.get("size");

    return {
        ...(path === undefined ? {} : { path }),
        ...(size === undefined ? {} : { size: Number.parseInt(size, 10) }),
    };
}

/** View a chunk over its own buffer, copying only a chunk over a shared one. */
function view(chunk: Uint8Array): Uint8Array<ArrayBuffer> {
    const { buffer, byteOffset, byteLength } = chunk;

    return buffer instanceof ArrayBuffer
        ? new Uint8Array(buffer, byteOffset, byteLength)
        : new Uint8Array(chunk);
}

/** Write each entry's tar blocks followed by the two zero blocks ending the archive. */
async function* archive(
    entries: AsyncIterable<TarballEntry>,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    for await (const entry of entries) {
        yield* blocks(entry);
    }
    yield new Uint8Array(BLOCK_BYTES * 2);
}

/** Write one regular file as ustar blocks: its PAX records, its header and its padded bytes. */
async function* blocks(entry: TarballEntry): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    // split the path into a ustar prefix and name
    const encoded = new TextEncoder().encode(entry.path);
    const split = splitPath(encoded);
    const isLarge = entry.size > MAX_SIZE;

    // record a path and a size that do not fit in a PAX header
    const records = new TextEncoder().encode(
        [
            ...(split === undefined ? [paxRecord("path", entry.path)] : []),
            ...(isLarge ? [paxRecord("size", String(entry.size))] : []),
        ].join(""),
    );
    if (records.byteLength > 0) {
        yield header("PaxHeader", new Uint8Array(0), records.byteLength, "x");
        yield* pad(records);
    }

    // write the file's header, then its bytes, refusing a body of another size
    const { prefix, name } = split ?? {
        prefix: new Uint8Array(0),
        name: encoded.slice(0, NAME_BYTES),
    };
    yield header(name, prefix, isLarge ? 0 : entry.size, "0");
    let written = 0;
    for await (const chunk of entry.body) {
        written += chunk.byteLength;
        yield view(chunk);
    }
    if (written !== entry.size) {
        throw PackageError.of(
            "FILE_INVALID",
            `tarball entry is invalid: has ${written} of ${entry.size} bytes`,
        );
    }

    // pad the bytes to whole blocks
    const remainder = written % BLOCK_BYTES;
    if (remainder !== 0) {
        yield new Uint8Array(BLOCK_BYTES - remainder);
    }
}

/** Split an encoded path at a slash into a prefix and name that fit, absent when none fits. */
function splitPath(
    path: Uint8Array<ArrayBuffer>,
): { prefix: Uint8Array<ArrayBuffer>; name: Uint8Array<ArrayBuffer> } | undefined {
    // keep a short path whole
    if (path.byteLength <= NAME_BYTES) {
        return { prefix: new Uint8Array(0), name: path };
    }

    // take the first slash leaving a name short enough, with a prefix short enough
    const slash = "/".charCodeAt(0);
    for (let index = path.byteLength - NAME_BYTES - 1; index < path.byteLength; index++) {
        if (index > 0 && index <= PREFIX_BYTES && path[index] === slash) {
            return { prefix: path.slice(0, index), name: path.slice(index + 1) };
        }
    }

    return undefined;
}

/** Write a ustar header block for a name and prefix, a size and an entry type. */
function header(
    name: string | Uint8Array<ArrayBuffer>,
    prefix: Uint8Array<ArrayBuffer>,
    size: number,
    type: "0" | "x",
): Uint8Array<ArrayBuffer> {
    // fill the fields with fixed ownership and time
    const block = new Uint8Array(BLOCK_BYTES);
    const encoder = new TextEncoder();
    block.set(typeof name === "string" ? encoder.encode(name) : name, 0);
    block.set(encoder.encode(octal(FILE_MODE, 7)), 100);
    block.set(encoder.encode(octal(0, 7)), 108);
    block.set(encoder.encode(octal(0, 7)), 116);
    block.set(encoder.encode(octal(size, 11)), 124);
    block.set(encoder.encode(octal(0, 11)), 136);
    block.set(encoder.encode(type), 156);
    block.set(encoder.encode("ustar\u000000"), 257);
    block.set(prefix, 345);

    // sum the header with the checksum field read as spaces
    const sum = checksum(block);
    block.set(encoder.encode(`${sum.toString(8).padStart(6, "0")}\u0000 `), 148);

    return block;
}

/** Write a PAX extended header record: its length, key and value. */
function paxRecord(key: string, value: string): string {
    // count the record's own length digits into its length
    const body = ` ${key}=${value}\n`;
    const bytes = new TextEncoder().encode(body).byteLength;
    let length = bytes + String(bytes).length;
    if (String(length).length !== String(bytes).length) {
        length += 1;
    }

    return `${length}${body}`;
}

/** Pad contents with zeros to whole blocks. */
function pad(contents: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer>[] {
    const remainder = contents.byteLength % BLOCK_BYTES;

    return remainder === 0 ? [contents] : [contents, new Uint8Array(BLOCK_BYTES - remainder)];
}

/** Write a number in zero-padded octal of a width, followed by a NUL. */
function octal(value: number, width: number): string {
    return `${value.toString(8).padStart(width, "0")}\u0000`;
}

/** Join pieces into one array of their total size, keeping a lone piece as it is. */
function join(pieces: readonly Uint8Array<ArrayBuffer>[], size: number): Uint8Array<ArrayBuffer> {
    // keep one piece
    const [first] = pieces;
    if (pieces.length === 1 && first !== undefined) {
        return first;
    }

    // copy the pieces in order
    const joined = new Uint8Array(size);
    let offset = 0;
    for (const piece of pieces) {
        joined.set(piece, offset);
        offset += piece.byteLength;
    }

    return joined;
}
