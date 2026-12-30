import { testSimulation } from "@destack/test/world";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { present, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { BucketBlobStorage } from "../blob/storage.ts";
import { MemoryBucket } from "../bucket/memory.ts";
import { BucketError } from "../error/index.ts";
import { S3Location, S3Server, S3Signature } from "../s3/index.ts";
import { CatalogueBucketHost } from "./host.ts";

/** The bucket the scenarios keep. */
const BUCKET_ID = "bucket-01996ab0-0000-7000-8000-000000000002";

/** The space the scenarios' buckets belong to. */
const SPACE_ID = "space-01996ab0-0000-7000-8000-000000000001";

test("serve buckets over S3", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("buckets-");

    // serve the buckets the host keeps, and no other name, with one space's credentials
    const credentials = { accessKeyId: SPACE_ID, secretAccessKey: "space-secret" };
    await using buckets = new CatalogueBucketHost({
        environment: world,
        directory,
        endpoint: new URL("http://s3.localhost:4200"),
        region: "local",
        credentials: async (space) => (space === SPACE_ID ? credentials : undefined),
    });
    const server = new S3Server({
        region: "local",
        environment: world,
        credentials: async (id) => (id === credentials.accessKeyId ? credentials : undefined),
        open: (name) => buckets.named(name),
    });
    const reference = {
        scope: schema.identifier("space").parse(SPACE_ID),
        bucketId: schema.identifier("bucket").parse("bucket-01996ab0-0000-7000-8000-000000000002"),
    };
    const other = schema.identifier("bucket").parse("bucket-01996ab0-0000-7000-8000-000000000003");
    expect([await buckets.named(other), await buckets.named("files")]).toEqual([
        undefined,
        undefined,
    ]);
    await (await buckets.open(reference, "space-test")).put("notes/a.txt", "first");

    // read the file through a URL presigned at the located endpoint with the space's credentials
    const located = await buckets.locate(reference, "read");
    const presigned = await new S3Signature({
        region: located.location.region,
        crypto: world.crypto,
    }).presign(
        new Request(S3Location.url(located.location, "notes/a.txt").href),
        located.credentials,
        60,
        world.clock.now(),
    );
    const response = await server.fetch(presigned);

    // refuse locating a bucket of a space without credentials on the host
    const foreign = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000009");
    const refused = await refusal(buckets.locate({ ...reference, scope: foreign }, "read"));
    expect([
        located.credentials,
        new URL(presigned.url).origin,
        response.status,
        await response.text(),
        refused,
    ]).toEqual([
        credentials,
        "http://s3.localhost:4200",
        200,
        "first",
        ["NOT_FOUND", "BUCKET_NOT_FOUND", `credentials for '${foreign}' on this host not found`],
    ]);
});

test("prune on open", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("buckets-");

    // keep a file and a blob no file references, as an interrupted write leaves it
    await using buckets = new CatalogueBucketHost({
        environment: world,
        directory,
        endpoint: new URL("http://s3.localhost:4200"),
        region: "local",
        credentials: async () => ({ accessKeyId: "HOST", secretAccessKey: "host-secret" }),
    });
    const bucketId = schema
        .identifier("bucket")
        .parse("bucket-01996ab0-0000-7000-8000-000000000002");
    const bucket = await buckets.open({ bucketId }, "space-test");
    await bucket.put("notes/a.txt", "kept");
    const files = join(buckets.path({ bucketId }), "files");
    const stored = (await world.files.readDirectory(files)).map((entry) => entry.name);
    await world.files.writeTextFile(join(files, digestOf("abandoned")), "abandoned");

    // prune the abandoned pack no row points into once the bucket opens again, leaving the written one
    await buckets.close({ bucketId });
    await buckets.open({ bucketId });
    const kept = (await world.files.readDirectory(files)).map((entry) => entry.name);
    expect({ kept, count: stored.length }).toEqual({ kept: stored, count: 1 });
});

test("leave packs of another host", async () => {
    // serve one bucket's blobs from two hosts with catalogues of their own
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("buckets-");
    const regional = new MemoryBucket(world);
    const hostOf = (name: string) =>
        new CatalogueBucketHost({
            environment: world,
            directory: join(directory, name),
            endpoint: new URL("http://s3.localhost:4200"),
            region: "local",
            credentials: async () => ({ accessKeyId: "HOST", secretAccessKey: "host-secret" }),
            blobs: ({ bucketId }) =>
                new BucketBlobStorage(regional, `buckets/${bucketId}/`, world, { kind: "file" }),
        });
    await using source = hostOf("source");
    await using target = hostOf("target");
    const bucket = { bucketId: schema.identifier("bucket").parse(BUCKET_ID) };

    // write on the first host, then open the bucket on the second
    const served = await source.open(bucket, "space-test");
    await served.put("notes/a.txt", "first");
    const stored = (await regional.list()).files.map((file) => file.key);
    await target.open(bucket, "space-test");
    const left = (await regional.list()).files.map((file) => file.key);

    expect({ left, count: stored.length }).toEqual({ left: stored, count: 1 });
    expect(await (await served.get("notes/a.txt"))?.text()).toBe("first");
});

test("reopen after failure", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("buckets-");
    await using buckets = new CatalogueBucketHost({
        environment: world,
        directory,
        endpoint: new URL("http://s3.localhost:4200"),
        region: "local",
        credentials: async () => ({ accessKeyId: "HOST", secretAccessKey: "host-secret" }),
    });
    const bucket = { bucketId: schema.identifier("bucket").parse(BUCKET_ID) };

    // refuse a bucket never created, then create it in its scope and reuse it
    expect(await refusal(buckets.open(bucket))).toEqual([
        "NOT_FOUND",
        "BUCKET_NOT_FOUND",
        `bucket at '${buckets.path(bucket)}' not found`,
    ]);
    const created = await buckets.open(bucket, "space-test");
    expect(await buckets.open(bucket)).toBe(created);
});

test("fence during transfer", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("buckets-");
    const credentials = { accessKeyId: "HOST", secretAccessKey: "host-secret" };
    const options = {
        directory,
        endpoint: new URL("http://s3.localhost:4200"),
        region: "local",
        credentials: async () => credentials,
    };
    const reference = {
        scope: schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001"),
        bucketId: schema.identifier("bucket").parse(BUCKET_ID),
    };

    // keep a file and an upload with one part, and stream another file's body
    const buckets = new CatalogueBucketHost({ ...options, environment: world });
    const bucket = await buckets.open(reference, "space-test");
    await bucket.put("notes/a.txt", "first");
    const upload = await bucket.createMultipartUpload("notes/b.txt");
    const part = await upload.uploadPart(1, "part");
    const pulled = Promise.withResolvers<void>();
    let body: ReadableStreamDefaultController<Uint8Array> | undefined;
    const streamed = new ReadableStream<Uint8Array>({
        start: (controller) => {
            body = controller;
        },
        pull: () => pulled.resolve(),
    });
    const writing = bucket.put("notes/c.txt", streamed);
    await pulled.promise;

    // fence while the write streams, which the fence waits for
    const fencing = buckets.fence(reference);
    const waited = await Promise.race([fencing.then(() => "fenced"), setImmediate("waiting")]);
    present(body, "body").enqueue(new TextEncoder().encode("third"));
    present(body, "body").close();
    await fencing;
    await writing;

    // refuse direct writes, multipart writes, presigned writes and their leases, while reads go on
    const server = new S3Server({
        region: "local",
        environment: world,
        credentials: async (id) => (id === credentials.accessKeyId ? credentials : undefined),
        open: (name) => buckets.named(name),
    });
    const { location } = await buckets.locate(reference, "read");
    const signer = new S3Signature({ region: location.region, crypto: world.crypto });
    const url = S3Location.url(location, "notes/d.txt").href;
    const presigned = await signer.presign(
        new Request(url, { method: "PUT" }),
        credentials,
        60,
        world.clock.now(),
    );
    const put = await server.fetch(new Request(presigned.url, { method: "PUT", body: "fourth" }));
    const fenced = BucketError.of(
        "BUCKET_UNAVAILABLE",
        "bucket is unavailable: fenced for a transfer",
    );
    const refusals = await Promise.all(
        [
            bucket.put("notes/d.txt", "fourth"),
            bucket.copy("notes/a.txt", "notes/d.txt"),
            bucket.delete("notes/a.txt"),
            bucket.createMultipartUpload("notes/d.txt"),
            upload.uploadPart(2, "part"),
            upload.complete([part]),
            upload.abort(),
            buckets.locate(reference, "write"),
        ].map((refused) =>
            refused.then(
                () => "accepted",
                (error: unknown) => error,
            ),
        ),
    );
    expect({
        waited,
        written: await (await bucket.get("notes/c.txt"))?.text(),
        refusals,
        put: [put.status, await put.text()],
        read: await (await bucket.get("notes/a.txt"))?.text(),
    }).toEqual({
        waited: "waiting",
        written: "third",
        refusals: Array.from({ length: 8 }, () => fenced),
        put: [
            503,
            `<?xml version="1.0" encoding="UTF-8"?><Error><Code>ServiceUnavailable</Code><Message>${fenced.message}</Message><Resource>/${BUCKET_ID}/notes/d.txt</Resource><RequestId>${put.headers.get("x-amz-request-id")}</RequestId></Error>`,
        ],
        read: "first",
    });

    // keep refusing writes after a restart, until the fence lifts
    await buckets[Symbol.asyncDispose]();
    await using restarted = new CatalogueBucketHost({ ...options, environment: world });
    const reopened = await restarted.open(reference);
    const refused = await reopened.put("notes/d.txt", "fourth").catch((error: unknown) => error);
    await restarted.lift(reference);
    await reopened.put("notes/d.txt", "fourth");
    expect([refused, await (await reopened.get("notes/d.txt"))?.text()]).toEqual([
        fenced,
        "fourth",
    ]);
});

/** Name a blob by the SHA-256 digest of its text. */
function digestOf(text: string): string {
    return createHash("sha256").update(text).digest("hex");
}
