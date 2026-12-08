# @destack/bucket

Store files in buckets on local disk, Cloudflare R2 or any S3 endpoint.

## Overview

`@destack/bucket` is R2's bucket API on every host: local directories, R2, S3 endpoints and memory, plus an S3 server.

1. **Files**: declare a bucket with `defineBucket`, then store, read, list and delete files by key through a `Bucket`.
2. **Uploads**: send a large file in parts with a `MultipartUpload`.
3. **Backends**: keep files in a directory, R2, an S3 endpoint or memory, such as with `LocalBucket`.
4. **Serving**: serve buckets over the S3 API with `S3Server`.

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

#### Bucket

A `Bucket` keeps files by key, and `Bucket.put` replaces a file whole with a string, bytes, a `Blob` or a stream.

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

A key is 1 to 1024 UTF-8 bytes without NUL.

| Verb                                          | What it does                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `Bucket.head(key)`                            | reads a file's metadata, or `null` for a missing key                                                          |
| `Bucket.get(key, { onlyIf, range, ssecKey })` | reads a file with its body, or `null` for a missing key, a `range` being `{ offset, length }` or `{ suffix }` |
| `Bucket.put(key, body, options)`              | stores a file, replacing any earlier one                                                                      |
| `Bucket.delete(key)`, `Bucket.delete(keys)`   | deletes one file or up to 1000, passing missing keys                                                          |
| `Bucket.list(options)`                        | lists a page of files in key order                                                                            |
| `Bucket.createMultipartUpload(key, options)`  | starts a multipart upload                                                                                     |
| `Bucket.resumeMultipartUpload(key, uploadId)` | continues a multipart upload, checking it exists on its next call                                             |

`Bucket.put` takes these options, and `Bucket.createMultipartUpload` the same without `onlyIf` and the digests.

| Option                  | What it does                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `onlyIf`                | refuses the write unless the stored file, or its absence, meets a condition                                        |
| `httpMetadata`          | stores `contentType`, `contentLanguage`, `contentDisposition`, `contentEncoding`, `cacheControl` and `cacheExpiry` |
| `customMetadata`        | stores names and values of your own, at most 2 KiB together                                                        |
| `md5`, `sha1`, `sha256` | refuses a body unlike the digest, given as hexadecimal text or bytes                                               |
| `storageClass`          | `"Standard"`, the default, or `"InfrequentAccess"`                                                                 |
| `ssecKey`               | encrypts the file with your key, 32 bytes or 64 hexadecimal digits                                                 |
| `retainUntil`           | locks the file against replacement and deletion until a time                                                       |

`Bucket.list` takes these options, and answers `{ files, delimitedPrefixes, truncated, cursor }`.

| Option       | What it does                                            |
| ------------ | ------------------------------------------------------- |
| `prefix`     | lists only keys with the prefix                         |
| `delimiter`  | groups the keys after the prefix up to the delimiter    |
| `cursor`     | continues from the page before, with the same prefix    |
| `startAfter` | lists only keys after a key, unless a `cursor` is given |
| `limit`      | lists at most 1 to 1000 files                           |

#### BucketCondition

A `BucketCondition` works as HTTP's conditional requests, and a failed one throws `PRECONDITION_BLOCKED`.

```ts
import type { Bucket } from "@destack/bucket";

/** Store a file only where none exists yet. */
export async function create(bucket: Bucket, key: string, body: string) {
    return await bucket.put(key, body, { onlyIf: { etagDoesNotMatch: "*" } });
}
```

An entity tag condition overrides a date condition.

| Condition            | Holds when                                                          |
| -------------------- | ------------------------------------------------------------------- |
| `etagMatches`        | the file's entity tag is the given one, or any file for `*`         |
| `etagDoesNotMatch`   | the file's entity tag differs, or no file exists for `*`            |
| `uploadedBefore`     | the file was uploaded before a time                                 |
| `uploadedAfter`      | the file was uploaded after a time                                  |
| `secondsGranularity` | compares upload times in whole seconds, the precision of HTTP dates |

#### BucketFile

A `BucketFile` describes one upload of a file, and a `BucketFileBody` adds its body.

| Field or verb                                             | What it is                                                  |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| `key`, `size`, `uploaded`                                 | the file's key, its length in bytes and its upload time     |
| `version`                                                 | the upload's identifier                                     |
| `etag`, `httpEtag`                                        | the entity tag, unquoted and quoted for HTTP                |
| `httpMetadata`, `customMetadata`                          | the stored HTTP headers and your own metadata               |
| `digest`, `storageClass`, `retainUntil`                   | the stored digests, the storage class and the lock's end    |
| `BucketFile.writeHttpMetadata(headers)`                   | writes the stored HTTP headers to a response's headers      |
| `body`, `range`                                           | the body's stream and the range read, on a `BucketFileBody` |
| `BucketFileBody.text()`, `.json()`, `.bytes()`, `.blob()` | read the body                                               |

### Uploads

A `MultipartUpload` sends up to 10000 parts, each but the last at least 5 MiB.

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

`MultipartUpload.complete` assembles the parts in the order given.

| Verb                                           | What it does                                      |
| ---------------------------------------------- | ------------------------------------------------- |
| `MultipartUpload.uploadPart(partNumber, body)` | stores one part, answering `{ partNumber, etag }` |
| `MultipartUpload.complete(parts)`              | assembles the given parts in order into one file  |
| `MultipartUpload.abort()`                      | discards the upload and its parts                 |

### Backends

Every backend is a `Bucket`, and `LocalBucket` also has the S3 verbs `S3Server` serves.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { LocalBucket } from "@destack/bucket/bun";

// keep a space's files in a directory
export const bucket = await LocalBucket.open(
    "/var/destack/files",
    "space-0199…",
    BunEnvironment.system,
);
```

`LocalBucket.open` creates the bucket on first use.

| Backend                                               | Entry                        | What it keeps                                     |
| ----------------------------------------------------- | ---------------------------- | ------------------------------------------------- |
| `LocalBucket.open(directory, scope, environment)`     | `@destack/bucket/bun`        | a SQLite catalogue and the files in a directory   |
| `new R2Bucket(binding)`                               | `@destack/bucket/cloudflare` | the files of an R2 binding                        |
| `S3Client.of({ location, credentials }, environment)` | `@destack/bucket/s3`         | the files of a bucket at an S3 endpoint, signed   |
| `new S3Client(url, fetch, environment)`               | `@destack/bucket/s3`         | the files at a bucket's URL, sent through a fetch |
| `new MemoryBucket(environment)`                       | `@destack/bucket`            | the files in memory, without multipart uploads    |

### Serving

`new S3Server(options)` serves buckets over the path-style S3 API, and `S3Server.fetch` checks Signature Version 4.

```ts
import type { S3Server } from "@destack/bucket/s3";

// answer S3 requests on port 9000
declare const server: S3Server;
Bun.serve({ port: 9000, fetch: (request) => server.fetch(request) });
```

`S3Server.serve(request, accessKeyId)` answers an already authorized request.

| Option        | What it is                                                            |
| ------------- | --------------------------------------------------------------------- |
| `region`      | the region clients sign requests for                                  |
| `credentials` | a function answering an access key's credentials, or `undefined`      |
| `open`        | a function opening a bucket by name for an access key, or `undefined` |
| `cors`        | the CORS rules of every bucket                                        |
| `environment` | the clock, WebCrypto and randomness it checks requests with           |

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

### Keep a bucket in a directory

`LocalBucket.open` creates a bucket in a directory, or opens the one already there.

```ts
import { LocalBucket } from "@destack/bucket/bun";
import { BunEnvironment } from "@destack/environment/bun";

// open the space's bucket, and store a file
await using bucket = await LocalBucket.open("/var/files", "space-1", BunEnvironment.system);
await bucket.put("hello.txt", "Hello");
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

### Keep files in memory

`MemoryBucket` keeps files in memory, on an environment's clock and crypto, for tests and scenario pages.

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

The `Bucket` interface follows R2's Workers binding, with the same verbs, options and conditions.
It adds S3 Object Lock's `retainUntil`.

| R2                                               | `@destack/bucket`              | Difference                                                                       |
| ------------------------------------------------ | ------------------------------ | -------------------------------------------------------------------------------- |
| `R2Bucket`                                       | `Bucket`                       | The same, on every host.                                                         |
| `head`, `get`, `put`, `delete`, `list`           | the same                       | The same.                                                                        |
| `R2Object`, `R2ObjectBody`                       | `BucketFile`, `BucketFileBody` | The same, plus `digest` and `retainUntil`.                                       |
| `onlyIf` on `get`                                | `onlyIf` on `get`              | Throws `PRECONDITION_BLOCKED` instead of answering a file without a body.        |
| `R2Conditional`                                  | `BucketCondition`              | The same, with entity tags unquoted.                                             |
| `createMultipartUpload`, `resumeMultipartUpload` | the same                       | The same.                                                                        |
| `ssecKey`, `storageClass`                        | the same                       | The same.                                                                        |
| none                                             | `retainUntil`                  | S3 Object Lock's compliance mode: locks a file against replacement and deletion. |
| R2's S3 API                                      | `S3Server`                     | Serves any bucket, so S3 tools reach a local one too.                            |
