import type { BucketBody } from "./bucket.ts";
import type { BucketFile, StorageClass } from "./file.ts";
import type { BucketHttpMetadata } from "./metadata.ts";
import { BucketError } from "../error/error.ts";

/** The highest part number of a multipart upload, the S3 and R2 limit. */
export const MAX_PART_NUMBER = 10000;

/** Metadata applied when a multipart upload completes. */
export interface MultipartOptions {
    /** The HTTP headers the file is served with, such as `contentType`. */
    httpMetadata?: BucketHttpMetadata;
    /** The names and values of your own, at most 2 KiB together. */
    customMetadata?: Record<string, string>;
    /** The storage class of the completed file, Standard by default. */
    storageClass?: StorageClass;
    /** The customer key encrypting every part, as 32 raw bytes or 64 hexadecimal digits. */
    ssecKey?: ArrayBuffer | string;
    /** The time until which the file is locked against replacement and deletion. */
    retainUntil?: Date;
}

/** Options of one part upload. */
export interface UploadPartOptions {
    /** The customer key the upload was created with. */
    ssecKey?: ArrayBuffer | string;
}

/** A successfully uploaded numbered part. */
export interface UploadedPart {
    /** The part number, from 1 through 10000. */
    partNumber: number;
    /** The entity tag returned by uploadPart. */
    etag: string;
}

/** A successfully uploaded numbered part. */
export const UploadedPart = { checkNumber };

/** An incomplete file upload retained by its bucket. */
export interface MultipartUpload {
    /** The key of the file. */
    readonly key: string;
    /** The identifier of the upload. */
    readonly uploadId: string;
    /** Store or replace one part, numbered from 1 to 10000. */
    readonly uploadPart: (
        partNumber: number,
        body: BucketBody,
        options?: UploadPartOptions,
    ) => Promise<UploadedPart>;
    /** Assemble the given parts in order into one file. */
    readonly complete: (uploaded: UploadedPart[]) => Promise<BucketFile>;
    /** Discard the upload and its parts. */
    readonly abort: () => Promise<void>;
}

/** Require a part number from 1 through 10000. */
function checkNumber(partNumber: number): void {
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PART_NUMBER) {
        throw BucketError.of(
            "PART_INVALID",
            `part number is invalid: must be an integer from 1 through ${MAX_PART_NUMBER}`,
        );
    }
}
