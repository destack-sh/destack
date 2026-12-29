import type { BucketFile, BucketFileBody, StorageClass } from "./file.ts";
import type { BucketHttpMetadata } from "./metadata.ts";
import type { MultipartOptions, MultipartUpload } from "./multipart.ts";
import type { BucketCondition } from "./condition.ts";
import type { BucketRange } from "./range.ts";
import type { BucketListing } from "./list.ts";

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
