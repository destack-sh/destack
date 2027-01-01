import { canonicalize, Digest, type DigestCrypto, type JsonValue } from "@destack/schema";

/** A blob to store: digest, size and byte stream read when the store lacks the blob. */
export interface BlobUpload {
    /** The blob digest. */
    readonly digest: Digest;
    /** The size in bytes. */
    readonly size: number;
    /** Read the bytes. */
    readonly open: () => Promise<AsyncIterable<Uint8Array>>;
}

/** How blobs to store are made. */
export const BlobUpload = {
    /** Create an upload from bytes. */
    async bytes(bytes: Uint8Array<ArrayBuffer>, crypto: DigestCrypto): Promise<BlobUpload> {
        const digest = await Digest.of(bytes, crypto);

        return { digest, size: bytes.byteLength, open: async () => chunks(bytes) };
    },

    /** Create an upload from a JSON value's canonical form. */
    json(value: JsonValue, crypto: DigestCrypto): Promise<BlobUpload> {
        return BlobUpload.bytes(new TextEncoder().encode(canonicalize(value)), crypto);
    },
};

/** Yield one byte array as an async iterable. */
export async function* chunks(bytes: Uint8Array): AsyncIterable<Uint8Array> {
    yield bytes;
}
