import type { Environment } from "@destack/environment";
import assert from "node:assert/strict";
import { Digest } from "@destack/schema";
import type { Bucket } from "../../src/bucket/index.ts";
import { BucketBlobStorage } from "../../src/blob/index.ts";

/** The bytes of one stored part, as the store splits long bodies. */
const PART_BYTES = 8 * 1024 * 1024;

/** The SHA-256 digest of "short body". */
const SHORT_DIGEST = Digest.parse(
    "7e2e6dcff29af8ad6739aa1004ef7b42d319eff908018b4058a3ab4aed5524f2",
);

/** The SHA-256 digest of the long body: one part and 1 KiB of bytes counting modulo 251. */
const LONG_DIGEST = Digest.parse(
    "04c406f52c861202b6eda815818baa62cbe71d750ea921fd66088f90595726cb",
);

/** Stream bytes in chunks of at most a mebibyte, as a request body arrives. */
async function* chunked(bytes: Uint8Array): AsyncIterable<Uint8Array> {
    for (let offset = 0; offset < bytes.byteLength; offset += 1024 * 1024) {
        yield bytes.subarray(offset, offset + 1024 * 1024);
    }
}

/** Read every chunk into one array. */
async function joined(chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
    const read = await Array.fromAsync(chunks);
    const bytes = new Uint8Array(read.reduce((size, chunk) => size + chunk.byteLength, 0));
    let offset = 0;
    for (const chunk of read) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return bytes;
}

/** Store blobs in packs below a prefix, and read, list and delete them. */
export async function exerciseBlobStorage(
    bucket: Bucket,
    environment: Pick<Environment, "clock" | "random">,
): Promise<void> {
    // store a short body alone, and a long one in two parts
    const store = new BucketBlobStorage(bucket, "bucket-source/", environment, { kind: "file" });
    const short = new TextEncoder().encode("short body");
    const long = new Uint8Array(PART_BYTES + 1024).map((_, index) => index % 251);
    const {
        placements: [alone],
    } = await store.write(
        [{ body: chunked(short), digest: SHORT_DIGEST, size: short.byteLength }],
        null,
    );
    const {
        placements: [longAlone],
    } = await store.write([{ body: chunked(long) }], null);

    // store both in one pack of fresh name, the short body first
    const { placements: packed } = await store.write(
        [{ body: chunked(short) }, { body: chunked(long) }],
        null,
    );
    const pack = packed[0]?.pack ?? "";
    const shortPack = alone?.pack ?? "";

    // refuse a body read under another digest, leaving the packs as they were
    const before = (await Array.fromAsync(store.packs())).toSorted();
    await assert.rejects(store.write([{ body: chunked(long), digest: SHORT_DIGEST }], null), {
        message: `blob '${LONG_DIGEST}' is invalid: its digest must be '${SHORT_DIGEST}'`,
    });
    assert.deepStrictEqual((await Array.fromAsync(store.packs())).toSorted(), before);

    // read a lone blob whole, and a range across the packed long blob's parts
    assert.deepStrictEqual(
        [
            alone,
            longAlone?.digest,
            packed.map(({ digest, offset }) => [digest, offset]),
            [pack.startsWith("pack-"), shortPack.startsWith("pack-")],
            await joined(store.slice(shortPack, 0, short.byteLength)),
            await joined(store.slice(pack, short.byteLength + PART_BYTES - 2, 4)),
        ],
        [
            { digest: SHORT_DIGEST, pack: shortPack, offset: 0, size: short.byteLength },
            LONG_DIGEST,
            [
                [SHORT_DIGEST, 0],
                [LONG_DIGEST, short.byteLength],
            ],
            [true, true],
            short,
            long.subarray(PART_BYTES - 2, PART_BYTES + 2),
        ],
    );

    // write a stored lone blob again under another key, then delete a pack and clear the prefix
    const {
        placements: [again],
    } = await store.write(
        [{ body: chunked(short), digest: SHORT_DIGEST, size: short.byteLength }],
        null,
    );
    const listed = (await Array.fromAsync(store.packs())).toSorted();
    await store.delete(pack);
    const left = (await Array.fromAsync(store.packs())).toSorted();
    await store.clear();
    const longPack = longAlone?.pack ?? "";
    const againPack = again?.pack ?? "";
    assert.notStrictEqual(againPack, shortPack);
    assert.deepStrictEqual(
        [listed, left, (await bucket.list()).files.map((file) => file.key)],
        [
            [pack, shortPack, againPack, longPack].toSorted(),
            [shortPack, againPack, longPack].toSorted(),
            [],
        ],
    );
}
