import { type Environment, FileSystemError } from "@destack/environment";
import { MachineError } from "../error/index.ts";

/** Size in bytes of the SQLite WAL file header. */
export const WAL_HEADER_BYTES = 32;

/** Size in bytes of each SQLite WAL frame header. */
export const WAL_FRAME_HEADER_BYTES = 24;

/** WAL magic number indicating little-endian 32-bit checksum words. */
const WAL_MAGIC_LE = 0x377f0682;

/** WAL magic number indicating big-endian 32-bit checksum words. */
const WAL_MAGIC_BE = 0x377f0683;

/** Parsed 32-byte SQLite WAL file header. */
export interface WalHeader {
    /** Whether checksum words are read as big-endian (magic `0x377f0683`). */
    readonly isBigEndian: boolean;
    /** Database page size in bytes. */
    readonly pageSize: number;
    /** Checkpoint sequence number. */
    readonly checkpoint: number;
    /** First WAL salt identifying the current WAL generation. */
    readonly salt1: number;
    /** Second WAL salt identifying the current WAL generation. */
    readonly salt2: number;
    /** First 32-bit header checksum word. */
    readonly checksum1: number;
    /** Second 32-bit header checksum word. */
    readonly checksum2: number;
}

/** Result of scanning committed frames from a SQLite WAL. */
export interface WalScan {
    /** Parsed 32-byte WAL header. */
    readonly header: WalHeader;
    /** Current WAL file size in bytes when read from disk. */
    readonly fileSize: number;
    /** Byte offset immediately after the last valid committed frame. */
    readonly toOffset: number;
    /** Cumulative checksum at `toOffset`, passed to the next incremental scan. */
    readonly checksum: readonly [number, number];
    /** Number of frames included in `segment`. */
    readonly frameCount: number;
    /** Standalone valid SQLite WAL bytes for `[fromOffset..toOffset]`, absent if no commits. */
    readonly segment: Uint8Array | undefined;
}

/** SQLite WAL header parsing, positional tail reading, and standalone segment assembly. */
export const Wal = {
    /** Parse and checksum-verify a 32-byte SQLite WAL header, absent when invalid or truncated. */
    readHeader(bytes: Uint8Array): WalHeader | undefined {
        // require a complete 32-byte header with a recognized WAL magic number
        if (bytes.byteLength < WAL_HEADER_BYTES) {
            return undefined;
        }
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const magic = view.getUint32(0, false);
        if (magic !== WAL_MAGIC_LE && magic !== WAL_MAGIC_BE) {
            return undefined;
        }
        const isBigEndian = magic === WAL_MAGIC_BE;
        const pageSize = view.getUint32(8, false);
        if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0) {
            return undefined;
        }

        // verify header checksum over bytes 0..23
        const [expected1, expected2] = walChecksum(bytes, 0, 24, isBigEndian, 0, 0);
        const checksum1 = view.getUint32(24, false);
        const checksum2 = view.getUint32(28, false);
        if (checksum1 !== expected1 || checksum2 !== expected2) {
            return undefined;
        }

        return {
            isBigEndian,
            pageSize,
            checkpoint: view.getUint32(12, false),
            salt1: view.getUint32(16, false),
            salt2: view.getUint32(20, false),
            checksum1,
            checksum2,
        };
    },

    /** Read only the 32-byte WAL header from disk, absent when missing or invalid. */
    async readFileHeader(
        files: Environment<"files">["files"],
        walPath: string,
    ): Promise<{ readonly header: WalHeader; readonly fileSize: number } | undefined> {
        // open the WAL file and read only its 32-byte header
        try {
            await using handle = await files.open(walPath, { read: true });
            const { size } = await handle.stat();
            if (size < WAL_HEADER_BYTES) {
                return undefined;
            }
            const headerBytes = await readExact(handle, WAL_HEADER_BYTES);
            const header = Wal.readHeader(headerBytes);

            return header === undefined ? undefined : { header, fileSize: size };
        } catch (error) {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return undefined;
            }
            throw error;
        }
    },

    /** Read the 32-byte header and every published frame up to `maxFrames`. */
    async readRange(
        files: Environment<"files">["files"],
        walPath: string,
        options: {
            readonly maxFrames: number;
            readonly expectedSalts: readonly [number, number];
            readonly fromOffset?: number | undefined;
            readonly previousChecksum?: readonly [number, number] | undefined;
        },
    ): Promise<WalScan | "salts-changed" | undefined> {
        // open the WAL file and read only its 32-byte header plus the unread published tail
        const {
            maxFrames,
            expectedSalts,
            fromOffset = WAL_HEADER_BYTES,
            previousChecksum,
        } = options;
        try {
            await using handle = await files.open(walPath, { read: true });
            const { size } = await handle.stat();
            if (size < WAL_HEADER_BYTES) {
                if (maxFrames > 0) {
                    throw MachineError.of(
                        "ARCHIVE_BROKEN",
                        `WAL '${walPath}' is ${size} bytes, shorter than '${maxFrames}' frames`,
                    );
                }

                return undefined;
            }
            const headerBytes = await readExact(handle, WAL_HEADER_BYTES);
            const header = Wal.readHeader(headerBytes);
            if (header === undefined) {
                if (maxFrames > 0) {
                    throw MachineError.of(
                        "ARCHIVE_BROKEN",
                        `WAL '${walPath}' has an invalid header with '${maxFrames}' frames`,
                    );
                }

                return undefined;
            }
            if (header.salt1 !== expectedSalts[0] || header.salt2 !== expectedSalts[1]) {
                return "salts-changed";
            }
            const startOffset = Math.max(fromOffset, WAL_HEADER_BYTES);
            const fallbackChecksum: readonly [number, number] = previousChecksum ?? [
                header.checksum1,
                header.checksum2,
            ];
            const frameBytes = WAL_FRAME_HEADER_BYTES + header.pageSize;
            const publishedEnd = WAL_HEADER_BYTES + maxFrames * frameBytes;
            if (startOffset > publishedEnd || size < publishedEnd) {
                throw MachineError.of(
                    "ARCHIVE_BROKEN",
                    `WAL '${walPath}' stopped at ${Math.min(size, startOffset)} bytes, shorter than ${publishedEnd} bytes`,
                );
            }
            if (startOffset === publishedEnd) {
                return {
                    header,
                    fileSize: size,
                    toOffset: startOffset,
                    checksum: fallbackChecksum,
                    frameCount: 0,
                    segment: undefined,
                };
            }
            const tailLength = publishedEnd - startOffset;
            await handle.seek(startOffset);
            const tailBytes = await readExact(handle, tailLength);
            const scanned = scanTail(
                headerBytes,
                header,
                tailBytes,
                startOffset,
                size,
                previousChecksum,
            );
            if (scanned === undefined || scanned.toOffset !== publishedEnd) {
                throw MachineError.of(
                    "ARCHIVE_BROKEN",
                    `WAL '${walPath}' stopped at ${scanned?.toOffset ?? startOffset} bytes, shorter than ${publishedEnd} bytes`,
                );
            }

            return scanned;
        } catch (error) {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                if (maxFrames > 0) {
                    throw MachineError.of(
                        "ARCHIVE_BROKEN",
                        `WAL '${walPath}' is missing with '${maxFrames}' frames`,
                    );
                }

                return undefined;
            }
            throw error;
        }
    },

    /** Read only the 32-byte header and unread committed tail from a WAL file on disk. */
    async readCommittedFile(
        files: Environment<"files">["files"],
        walPath: string,
        options?: {
            readonly expectedSalts?: readonly [number, number];
            readonly fromOffset?: number;
            readonly previousChecksum?: readonly [number, number];
        },
    ): Promise<WalScan | "missing" | "reset" | "invalid"> {
        // open the WAL file and read only the 32-byte header plus bytes from startOffset to EOF
        try {
            await using handle = await files.open(walPath, { read: true });
            const { size } = await handle.stat();
            if (size < WAL_HEADER_BYTES) {
                return "invalid";
            }
            const headerBytes = await readExact(handle, WAL_HEADER_BYTES);
            const header = Wal.readHeader(headerBytes);
            if (header === undefined) {
                return "invalid";
            }
            const expectedSalts = options?.expectedSalts;
            const fromOffset = options?.fromOffset ?? WAL_HEADER_BYTES;
            if (
                expectedSalts !== undefined &&
                (header.salt1 !== expectedSalts[0] ||
                    header.salt2 !== expectedSalts[1] ||
                    size < fromOffset)
            ) {
                return "reset";
            }
            const startOffset = Math.max(fromOffset, WAL_HEADER_BYTES);
            const tailLength = Math.max(0, size - startOffset);
            if (tailLength > 0 && startOffset > WAL_HEADER_BYTES) {
                await handle.seek(startOffset);
            }
            const tailBytes =
                tailLength === 0 ? new Uint8Array(0) : await readExact(handle, tailLength);
            const scanned = scanTail(
                headerBytes,
                header,
                tailBytes,
                startOffset,
                size,
                options?.previousChecksum,
            );

            return scanned ?? "reset";
        } catch (error) {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return "missing";
            }
            throw error;
        }
    },

    /** Scan committed frames from an in-memory WAL buffer starting at `fromOffset`. */
    readCommitted(
        bytes: Uint8Array,
        fromOffset: number = WAL_HEADER_BYTES,
        previousChecksum?: readonly [number, number],
    ): WalScan | undefined {
        // validate header and delegate to the shared tail scanner
        const header = Wal.readHeader(bytes);
        if (header === undefined) {
            return undefined;
        }
        const startOffset = Math.max(fromOffset, WAL_HEADER_BYTES);
        const headerBytes = bytes.subarray(0, WAL_HEADER_BYTES);
        const tailBytes = bytes.subarray(startOffset);

        return scanTail(
            headerBytes,
            header,
            tailBytes,
            startOffset,
            bytes.byteLength,
            previousChecksum,
        );
    },
};

/** Scan frames in `tailBytes` starting at `startOffset` and assemble a standalone WAL segment. */
function scanTail(
    headerBytes: Uint8Array,
    header: WalHeader,
    tailBytes: Uint8Array,
    startOffset: number,
    fileSize: number,
    previousChecksum?: readonly [number, number],
): WalScan | undefined {
    // require startOffset to sit on a frame boundary
    const frameBytes = WAL_FRAME_HEADER_BYTES + header.pageSize;
    if ((startOffset - WAL_HEADER_BYTES) % frameBytes !== 0) {
        return undefined;
    }

    // walk frames sequentially, validating salts and cumulative checksums
    const view = new DataView(tailBytes.buffer, tailBytes.byteOffset, tailBytes.byteLength);
    let [s0, s1] =
        previousChecksum !== undefined && startOffset > WAL_HEADER_BYTES
            ? previousChecksum
            : [header.checksum1, header.checksum2];
    let relative = 0;
    let lastCommitRelative = 0;
    let lastCommitChecksum: readonly [number, number] = [s0, s1];
    let frames = 0;
    let committedFrames = 0;
    while (relative + frameBytes <= tailBytes.byteLength) {
        const salt1 = view.getUint32(relative + 8, false);
        const salt2 = view.getUint32(relative + 12, false);
        if (salt1 !== header.salt1 || salt2 !== header.salt2) {
            break;
        }
        const [next0, next1] = walFrameChecksum(
            tailBytes,
            relative,
            header.pageSize,
            header.isBigEndian,
            s0,
            s1,
        );
        const frameChecksum1 = view.getUint32(relative + 16, false);
        const frameChecksum2 = view.getUint32(relative + 20, false);
        if (frameChecksum1 !== next0 || frameChecksum2 !== next1) {
            break;
        }
        s0 = next0;
        s1 = next1;
        frames += 1;
        const dbSize = view.getUint32(relative + 4, false);
        relative += frameBytes;
        if (dbSize > 0) {
            lastCommitRelative = relative;
            lastCommitChecksum = [s0, s1];
            committedFrames = frames;
        }
    }

    // assemble a standalone valid WAL file containing only the committed frames
    const segment =
        lastCommitRelative > 0
            ? buildStandaloneWal(
                  headerBytes,
                  header,
                  tailBytes.subarray(0, lastCommitRelative),
                  startOffset > WAL_HEADER_BYTES,
              )
            : undefined;

    return {
        header,
        fileSize,
        toOffset: startOffset + lastCommitRelative,
        checksum: lastCommitChecksum,
        frameCount: committedFrames,
        segment,
    };
}

/** Read up to `length` bytes from a file handle starting at its current cursor. */
async function readExact(
    handle: Awaited<ReturnType<Environment<"files">["files"]["open"]>>,
    length: number,
): Promise<Uint8Array> {
    // loop until the buffer is full or EOF is reached
    const buffer = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
        const chunk = await handle.read(buffer.subarray(offset));
        if (chunk === null || chunk === 0) {
            return buffer.subarray(0, offset);
        }
        offset += chunk;
    }

    return buffer;
}

/** Compute SQLite's cumulative 64-bit WAL checksum over an 8-byte-aligned slice. */
function walChecksum(
    bytes: Uint8Array,
    offset: number,
    length: number,
    isBigEndian: boolean,
    initial0: number,
    initial1: number,
): readonly [number, number] {
    // accumulate pairs of 32-bit unsigned words in the WAL header's endianness
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, length);
    const isLittleEndian = !isBigEndian;
    let s0 = initial0 >>> 0;
    let s1 = initial1 >>> 0;
    for (let position = 0; position < length; position += 8) {
        const x0 = view.getUint32(position, isLittleEndian);
        const x1 = view.getUint32(position + 4, isLittleEndian);
        s0 = (s0 + x0 + s1) >>> 0;
        s1 = (s1 + x1 + s0) >>> 0;
    }

    return [s0, s1];
}

/** Compute SQLite's cumulative checksum for one WAL frame (bytes 0..7 + page data). */
function walFrameChecksum(
    bytes: Uint8Array,
    frameOffset: number,
    pageSize: number,
    isBigEndian: boolean,
    s0: number,
    s1: number,
): readonly [number, number] {
    const [afterHeader0, afterHeader1] = walChecksum(bytes, frameOffset, 8, isBigEndian, s0, s1);

    return walChecksum(
        bytes,
        frameOffset + WAL_FRAME_HEADER_BYTES,
        pageSize,
        isBigEndian,
        afterHeader0,
        afterHeader1,
    );
}

/** Assemble a standalone valid SQLite WAL buffer with re-chained frame checksums. */
function buildStandaloneWal(
    headerBytes: Uint8Array,
    header: WalHeader,
    frames: Uint8Array,
    shouldRechain: boolean,
): Uint8Array {
    // copy the 32-byte WAL header followed by the committed frames
    const output = new Uint8Array(WAL_HEADER_BYTES + frames.byteLength);
    output.set(headerBytes, 0);
    output.set(frames, WAL_HEADER_BYTES);

    // re-chain cumulative frame checksums from the header checksum when starting past byte 32
    if (shouldRechain) {
        const frameBytes = WAL_FRAME_HEADER_BYTES + header.pageSize;
        const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
        let s0 = header.checksum1;
        let s1 = header.checksum2;
        for (let offset = WAL_HEADER_BYTES; offset < output.byteLength; offset += frameBytes) {
            const [next0, next1] = walFrameChecksum(
                output,
                offset,
                header.pageSize,
                header.isBigEndian,
                s0,
                s1,
            );
            view.setUint32(offset + 16, next0, false);
            view.setUint32(offset + 20, next1, false);
            s0 = next0;
            s1 = next1;
        }
    }

    return output;
}
