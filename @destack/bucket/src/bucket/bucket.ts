import type { BucketFile, BucketFileBody, StorageClass } from "./file.ts";
import type { BucketHttpMetadata } from "./metadata.ts";
import type { MultipartOptions, MultipartUpload, UploadedPart } from "./multipart.ts";
import type { BucketCondition } from "./condition.ts";
import type { BucketRange } from "./range.ts";
import type { BucketListing } from "./list.ts";

/** Default part size for streamed multipart uploads: 5 MiB, the S3 and R2 minimum. */
const DEFAULT_PART_BYTES = 5 * 1024 * 1024;

/** File storage supplied by the host. */
export interface Bucket {
    /** Read the metadata of a file, or `null` for a missing key. */
    readonly head: (key: string) => Promise<BucketFile | null>;
    /** Read a file with its body, or `null` for a missing key. */
    readonly get: (key: string, options?: BucketGetOptions) => Promise<BucketFileBody | null>;
    /** Store a file whole, and replace any earlier file of the key at once. */
    readonly put: (
        key: string,
        body: BucketBody | null,
        options?: BucketPutOptions,
    ) => Promise<BucketFile>;
    /** Delete one file or up to 1000, and pass over missing keys. */
    readonly delete: (key: string | string[]) => Promise<void>;
    /** List a page of files in key order. */
    readonly list: (options?: BucketListOptions) => Promise<BucketListing>;
    /** Start a multipart upload to a key. */
    readonly createMultipartUpload: (
        key: string,
        options?: MultipartOptions,
    ) => Promise<MultipartUpload>;
    /** Continue a multipart upload; the next call checks that the upload exists. */
    readonly resumeMultipartUpload: (key: string, uploadId: string) => MultipartUpload;
}

/** Shared helpers operating over any `Bucket`. */
export const Bucket = {
    /** Store a streamed body as one put when under `partBytes`, else a multipart upload. */
    async putStream(
        bucket: Bucket,
        key: string,
        body: AsyncIterable<Uint8Array>,
        options: BucketPutOptions & {
            /** Bytes per multipart part, defaulting to 5 MiB. */
            readonly partBytes?: number;
        } = {},
    ): Promise<BucketFile> {
        // read up to two parts to tell a single put from a multipart upload
        const { partBytes = DEFAULT_PART_BYTES, ...putOptions } = options;
        const parts = streamParts(body, partBytes);
        const first = await parts.next();
        const second = await parts.next();
        if (first.done === true || second.done === true) {
            const bytes = first.done === true ? new Uint8Array() : first.value;

            return await bucket.put(key, bytes, putOptions);
        }

        // upload longer streams in parts and abort on any failure
        const multipartOptions: MultipartOptions = {
            ...(putOptions.retainUntil === undefined
                ? {}
                : { retainUntil: putOptions.retainUntil }),
            ...(putOptions.httpMetadata === undefined
                ? {}
                : { httpMetadata: putOptions.httpMetadata }),
            ...(putOptions.customMetadata === undefined
                ? {}
                : { customMetadata: putOptions.customMetadata }),
            ...(putOptions.storageClass === undefined
                ? {}
                : { storageClass: putOptions.storageClass }),
            ...(putOptions.ssecKey === undefined ? {} : { ssecKey: putOptions.ssecKey }),
        };
        const upload = await bucket.createMultipartUpload(key, multipartOptions);
        try {
            const uploaded: UploadedPart[] = [];
            for (const initial of [first.value, second.value]) {
                if (initial.byteLength > 0) {
                    uploaded.push(await upload.uploadPart(uploaded.length + 1, initial));
                }
            }
            for await (const part of parts) {
                if (part.byteLength > 0) {
                    uploaded.push(await upload.uploadPart(uploaded.length + 1, part));
                }
            }

            return await upload.complete(uploaded);
        } catch (error) {
            // abort the upload, surfacing any cleanup failure beside the original error
            try {
                await upload.abort();
            } catch (cleanup) {
                throw new AggregateError([error, cleanup], "multipart upload and abort failed", {
                    cause: cleanup,
                });
            }
            throw error;
        }
    },
};

/** Split an async byte stream into fixed-size parts and a final shorter or empty part. */
async function* streamParts(
    body: AsyncIterable<Uint8Array>,
    partBytes: number,
): AsyncGenerator<Uint8Array<ArrayBuffer>, void> {
    // buffer chunks until they fill a part
    let buffered: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body) {
        let rest = chunk;
        while (size + rest.byteLength >= partBytes) {
            const taken = partBytes - size;
            buffered.push(rest.subarray(0, taken));
            yield joinChunks(buffered, partBytes);
            buffered = [];
            size = 0;
            rest = rest.subarray(taken);
        }
        if (rest.byteLength > 0) {
            buffered.push(rest);
            size += rest.byteLength;
        }
    }
    yield joinChunks(buffered, size);
}

/** Join byte chunks into one contiguous array of `size` bytes. */
function joinChunks(chunks: readonly Uint8Array[], size: number): Uint8Array<ArrayBuffer> {
    // copy each chunk sequentially
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return bytes;
}

/** Read options. */
export interface BucketGetOptions {
    /** The preconditions the current file must meet to return its body. */
    onlyIf?: BucketCondition;
    /** The bytes to return. */
    range?: BucketRange;
    /** The customer key encrypting the file, as 32 raw bytes or 64 hexadecimal digits. */
    ssecKey?: ArrayBuffer | string;
}

/** Write options. */
export interface BucketPutOptions {
    /** The time until which the file is locked against replacement and deletion. */
    retainUntil?: Date;
    /** The condition the stored file, or its absence, must meet for the write. */
    onlyIf?: BucketCondition;
    /** The HTTP headers the file is served with, such as `contentType`. */
    httpMetadata?: BucketHttpMetadata;
    /** Exact byte length of a streamed body so S3 sets Content-Length without chunked transfer. */
    contentLength?: number;
    /** The names and values of your own, at most 2 KiB together. */
    customMetadata?: Record<string, string>;
    /** The MD5 digest the body must match, as hexadecimal text or bytes. */
    md5?: string | ArrayBuffer | ArrayBufferView;
    /** The SHA-1 digest the body must match, as hexadecimal text or bytes. */
    sha1?: string | ArrayBuffer | ArrayBufferView;
    /** The SHA-256 digest the body must match, as hexadecimal text or bytes. */
    sha256?: string | ArrayBuffer | ArrayBufferView;
    /** The storage class: `"Standard"` by default, or `"InfrequentAccess"`. */
    storageClass?: StorageClass;
    /** The customer key encrypting the file, as 32 raw bytes or 64 hexadecimal digits. */
    ssecKey?: ArrayBuffer | string;
}

/** Listing options. */
export interface BucketListOptions {
    /** The prefix of every listed key. */
    prefix?: string;
    /** The `cursor` of the page before, with the same prefix. */
    cursor?: string;
    /** The key to list after, unless a `cursor` is given. */
    startAfter?: string;
    /** The most files on the page, from 1 to 1000. */
    limit?: number;
    /** The delimiter that groups the keys after the prefix into `delimitedPrefixes`. */
    delimiter?: string;
}

/** Bytes accepted by file storage. */
export type BucketBody =
    | ReadableStream<Uint8Array>
    | ArrayBufferView<ArrayBuffer>
    | ArrayBuffer
    | string
    | Blob;
