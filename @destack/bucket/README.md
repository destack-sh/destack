# @destack/bucket

Store files in buckets on local disk, Cloudflare R2 or any S3 endpoint.

## Overview

`@destack/bucket` is file storage, like R2's bucket API on every host, with an S3 server.
You store files by key in a directory, R2, an S3 endpoint or memory, with the same code.

1. **Files**: store, read, list and delete files by key in the `Bucket` of a `defineBucket` declaration.
2. **Uploads**: send a large file in parts with a `MultipartUpload`.
3. **Backends**: store files in a directory, R2, an S3 endpoint or memory, such as with `LocalBucket`.
4. **Servers**: serve buckets over the S3 API with `S3Server`.

For example, this is how you declare a bucket, then store, read, list and delete a file.

```ts
import type { Bucket } from "@destack/bucket";
import { defineBucket } from "@destack/bucket/declare";

// declare the package's bucket
export const files = defineBucket({ name: "files" });

/** Store a note, read it back, list the notes, and delete it. */
export async function storeNote(bucket: Bucket) {
    // store the note with its content type
    const httpMetadata = { contentType: "text/plain" };
    await bucket.put("notes/first.txt", "Hello", { httpMetadata });

    // read it, and list the notes
    const file = await bucket.get("notes/first.txt");
    const text = await file?.text();
    const listing = await bucket.list({ prefix: "notes/" });

    // delete it
    await bucket.delete("notes/first.txt");

    return { text, keys: listing.files.map((entry) => entry.key) };
}
```

## Reference

### Files

Your server stores files by key in the `Bucket` of a declared bucket.
A key is 1 to 1024 UTF-8 bytes without NUL.

```ts
import type { Bucket } from "@destack/bucket";

/** Serve a stored photo with its own headers. */
export async function photo(bucket: Bucket, key: string): Promise<Response> {
    const file = await bucket.get(key);
    if (file === null) {
        return new Response(null, { status: 404 });
    }
    const headers = new Headers();
    file.writeHttpMetadata(headers);

    return new Response(file.body, { headers });
}
```

#### Bucket

`Bucket.put` replaces a file **whole**, and `Bucket.head` and `Bucket.get` return `null` for a missing key.

```ts excerpt src/bucket/bucket.ts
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
```

`Bucket.put` takes `BucketPutOptions`, and `Bucket.createMultipartUpload` takes the same options without `onlyIf` and the digests.

```ts excerpt src/bucket/bucket.ts
export interface BucketPutOptions {
    /** The time until which the file is locked against replacement and deletion. */
    retainUntil?: Date;
    /** The condition the stored file, or its absence, must meet for the write. */
    onlyIf?: BucketCondition;
    /** The HTTP headers the file is served with, such as `contentType`. */
    httpMetadata?: BucketHttpMetadata;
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
```

`Bucket.list` returns `truncated: true` and a `cursor` while more pages follow.

```ts excerpt src/bucket/bucket.ts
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
```

#### BucketCondition

`onlyIf` on `Bucket.get` and `Bucket.put` takes a `BucketCondition`: the conditions of HTTP's `If-Match` and `If-Unmodified-Since` headers.
A failed condition throws `PRECONDITION_BLOCKED`.

```ts
/** Store a file only where none exists yet. */
export async function create(bucket: Bucket, key: string, body: string) {
    return await bucket.put(key, body, { onlyIf: { etagDoesNotMatch: "*" } });
}
```

An entity tag condition overrides a date condition.

```ts excerpt src/bucket/condition.ts
export interface BucketCondition {
    /** The entity tag the file must have, unquoted, or `*` for any file. */
    etagMatches?: string;
    /** The entity tag the file must not have, unquoted, or `*` for no file. */
    etagDoesNotMatch?: string;
    /** The time the file must be uploaded before. */
    uploadedBefore?: Date;
    /** The time the file must be uploaded after. */
    uploadedAfter?: Date;
    /** Whether to compare upload times in whole seconds, as HTTP dates do. */
    secondsGranularity?: boolean;
}
```

#### BucketFile

`Bucket.head` returns a `BucketFile`, and `Bucket.get` returns a `BucketFileBody` with the body too.

```ts excerpt src/bucket/file.ts
export class BucketFile {
    /** The exact file key. */
    readonly key: string;
    /** The identifier of this upload of the file. */
    readonly version: string;
    /** The length in bytes. */
    readonly size: number;
    /** The unquoted entity tag. */
    readonly etag: string;
    /** The stored content digest. */
    readonly digest: ContentDigest;
    /** The upload time. */
    readonly uploaded: Date;
    /** The HTTP headers the file is served with. */
    readonly httpMetadata: BucketHttpMetadata;
    /** The names and values of your own. */
    readonly customMetadata: Record<string, string>;
    /** The time until which the file is locked against replacement and deletion. */
    readonly retainUntil: Date | undefined;
    /** The entity tag, quoted for HTTP. */
    get httpEtag(): string;
    /** Write the stored HTTP headers to the headers of a response. */
    writeHttpMetadata(headers: Headers): void;
}

export class BucketFileBody extends BucketFile {
    /** The bytes read, as a stream to consume or cancel. */
    readonly body: ReadableStream<Uint8Array>;
    /** The range read, when requested. */
    readonly range: { offset: number; length: number } | undefined;
    /** Read the body as UTF-8 text. */
    text(): Promise<string>;
    /** Read the body as a JSON value. */
    async json(): Promise<JsonValue>;
    /** Read the body as bytes. */
    async bytes(): Promise<Uint8Array<ArrayBuffer>>;
}
```

### Uploads

You upload a large file in parts: up to 10000, each but the last at least 5 MiB.

```ts
import type { Bucket } from "@destack/bucket";

/** Store a video from its parts in order. */
export async function storeVideo(bucket: Bucket, parts: readonly Uint8Array<ArrayBuffer>[]) {
    const upload = await bucket.createMultipartUpload("videos/talk.mp4");
    const uploaded = await Promise.all(
        parts.map((part, index) => upload.uploadPart(index + 1, part)),
    );

    return await upload.complete(uploaded);
}
```

`MultipartUpload.complete` assembles the parts in the order given, and `MultipartUpload.abort` discards them.

```ts excerpt src/bucket/multipart.ts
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
```

### Backends

Every backend is a `Bucket`, so the same code runs on a computer, on Cloudflare and in tests.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { LocalBucket } from "@destack/bucket/bun";

// store a space's files in a directory
export const bucket = await LocalBucket.open(
    "/var/destack/files",
    "space-0199…",
    BunEnvironment.system,
);
```

`LocalBucket.open` creates the bucket on first use, and `LocalBucket` also takes the S3 verbs of `S3Server`.

| Backend                                               | Entry                        | Where the files are                              |
| ----------------------------------------------------- | ---------------------------- | ------------------------------------------------ |
| `LocalBucket.open(directory, scope, environment)`     | `@destack/bucket/bun`        | a directory, with a SQLite catalogue             |
| `new R2Bucket(binding)`                               | `@destack/bucket/cloudflare` | an R2 binding                                    |
| `S3Client.of({ location, credentials }, environment)` | `@destack/bucket/s3`         | a bucket at an S3 endpoint, with signed requests |
| `new S3Client(url, fetch, environment)`               | `@destack/bucket/s3`         | a bucket's URL, with requests through a fetch    |
| `new MemoryBucket(environment)`                       | `@destack/bucket`            | memory, without multipart uploads                |

### Servers

`S3Server` serves buckets over the path-style S3 API, so S3 tools work with a local bucket too.

```ts
import type { S3Server } from "@destack/bucket/s3";

// serve S3 requests on port 9000
declare const server: S3Server;
Bun.serve({ port: 9000, fetch: (request) => server.fetch(request) });
```

`S3Server.fetch` checks Signature Version 4, and `S3Server.serve` serves a request that is already authorized.

```ts excerpt src/s3/server.ts
export interface S3ServerOptions {
    /** The region clients sign requests for. */
    region: string;
    /** Read the credentials of an access key, or `undefined` for an unknown key. */
    credentials: (accessKeyId: string) => Promise<S3Credentials | undefined>;
    /** Open a bucket by name for an access key, or `undefined` without such a bucket. */
    open: (bucketName: string, accessKeyId: string) => Promise<S3Bucket | undefined>;
    /** The CORS rules of every bucket. */
    cors?: CorsRule[];
    /** The clock and WebCrypto that check signed requests, and the telemetry that traces them. */
    environment: Pick<Environment, "clock" | "crypto" | "random" | "telemetry">;
}
```

## Examples

### Replace a file only if unchanged

`onlyIf` refuses a write when the file changed since it was read.

```ts
import { type Bucket, BucketError } from "@destack/bucket";

/** Write the index, unless another writer changed it since it was read. */
export async function writeIndex(bucket: Bucket, body: string): Promise<boolean> {
    // require the file as read, or no file at all
    const current = await bucket.head("index.json");
    const onlyIf = current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" };

    try {
        await bucket.put("index.json", body, { onlyIf });

        return true;
    } catch (error) {
        // report a lost race, and throw any other failure
        if (BucketError.is(error, "PRECONDITION_BLOCKED")) {
            return false;
        }
        throw error;
    }
}
```

### Upload a large file in parts

`abort` discards the parts of a failed upload.

```ts
import type { Bucket, UploadedPart } from "@destack/bucket";

/** Upload a video in parts of at least 5 MiB each but the last. */
export async function uploadVideo(bucket: Bucket, parts: Uint8Array<ArrayBuffer>[]) {
    const upload = await bucket.createMultipartUpload("media/video.mp4", {
        httpMetadata: { contentType: "video/mp4" },
    });

    try {
        // upload each numbered part
        const uploaded: UploadedPart[] = [];
        for (const [index, part] of parts.entries()) {
            uploaded.push(await upload.uploadPart(index + 1, part));
        }

        return await upload.complete(uploaded);
    } catch (error) {
        // discard the parts sent so far
        await upload.abort();
        throw error;
    }
}
```

### Call a bucket over S3

`S3Client.of` signs each request for the bucket's region with its credentials.

```ts
import { S3Client, S3Location } from "@destack/bucket/s3";
import { BunEnvironment } from "@destack/environment/bun";

// address the bucket and its credentials
const location = S3Location.parse({
    endpoint: "https://s3.example.com",
    bucket: "files",
    region: "eu-central-1",
});
const credentials = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" };

// store a file through the S3 API
const bucket = S3Client.of({ location, credentials }, BunEnvironment.system);
await bucket.put("notes/first.txt", "Hello");
```

### Test with a bucket in memory

`MemoryBucket` stores files in memory, on the clock and crypto of an environment, for tests and scenario pages.

```ts
import { MemoryBucket } from "@destack/bucket";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";

test("store a note in memory", async () => {
    // store a note in a bucket on the simulation's clock
    await using simulation = testSimulation();
    const bucket = new MemoryBucket(simulation.environment("host"));
    await bucket.put("a.txt", "a");

    expect(await (await bucket.get("a.txt"))?.text()).toBe("a");
});
```

## Comparison

### Cloudflare R2

`Bucket` is R2's Workers binding on every host, with the same verbs, options and conditions.
A failed `onlyIf` on `get` throws `PRECONDITION_BLOCKED`, where R2 returns the file without a body.

| R2                         | `@destack/bucket`              | Difference                      |
| -------------------------- | ------------------------------ | ------------------------------- |
| `R2Bucket`                 | `Bucket`                       |                                 |
| `R2Object`, `R2ObjectBody` | `BucketFile`, `BucketFileBody` | adds `digest` and `retainUntil` |
| `R2Conditional`            | `BucketCondition`              | entity tags unquoted            |
| R2's S3 API                | `S3Server`                     |                                 |
