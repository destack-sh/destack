import { S3Client } from "@destack/bucket/s3";
import { defineBucket } from "@destack/bucket/declare";
import { Failure } from "@destack/error";
import { CallError, Egress } from "@destack/object";
import { present, schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { TestRuntime } from "../test/runtime.ts";
import { ids, TestSpace } from "../test/space.ts";
import { FILES, JOTTER, TestRelease } from "../test/release.ts";

/** The bucket the workload declares. */
const files = defineBucket({ name: "files", spec: {} }, import.meta.destack);

/** A bucket of the space the instance binds none of. */
const UNBOUND_ID = schema.identifier("bucket").parse("bucket-01996ab0-0000-7000-8000-0000000000b2");

test("connect a workload to its bucket", async () => {
    // install jotter with its files bucket, and read the bucket its instance binds
    let runtime: TestRuntime | undefined;
    const space = await TestSpace.open({
        runtimes: (machine) => [(runtime ??= new TestRuntime(machine))],
    });
    await space.install(
        await TestRelease.of(JOTTER, space.environment.crypto, { resources: [FILES] }),
    );
    const run = present(runtime?.started[0], "jotter's instance");
    const bucket = present(
        run.resources.find((resource) => resource.kind === "bucket"),
        "jotter's bucket",
    );

    // serve the gateway's egress over loopback
    const gateway = await (await space.space).gateway();
    const host = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) =>
            gateway
                .egress(request)
                .catch((error: unknown) => CallError.response(error, testHost().telemetry)),
    });
    onTestFinished(() => host.stop(true));

    // connect as the instance, identified by its id, to the bound bucket and to an unbound one
    const egress = `http://127.0.0.1:${host.url.port}${Egress.path}`;
    const binding = {
        resource: bucket.id,
        kind: "bucket",
        provider: "s3",
        reference: Egress.url(egress, bucket.id),
        credential: run.instanceId,
        scope: ids.space,
    };
    const client = await S3Client.connector.connect(binding, files, testHost());
    const unbound = await S3Client.connector.connect(
        { ...binding, resource: UNBOUND_ID, reference: Egress.url(egress, UNBOUND_ID) },
        files,
        testHost(),
    );

    // put, read, list and delete a file
    const stored = await client.put("notes/first.txt", "Hello, space", {
        httpMetadata: { contentType: "text/plain" },
    });
    const read = present(await client.get("notes/first.txt", { range: { offset: 7 } }), "read");
    const listed = await client.list({ prefix: "notes/" });
    await client.delete("notes/first.txt");
    expect({
        stored: [stored.size, stored.httpMetadata],
        read: [read.version, read.range, await read.text()],
        listed: listed.files.map((file) => [file.key, file.size]),
        remaining: await client.head("notes/first.txt"),
    }).toEqual({
        stored: [12, { contentType: "text/plain" }],
        read: [stored.version, { offset: 7, length: 5 }, "space"],
        listed: [["notes/first.txt", 12]],
        remaining: null,
    });

    // refuse a bucket of the space the instance binds none of
    const refused = await unbound
        .put("notes/first.txt", "Hello")
        .catch((error: unknown) => Failure.of(error));
    expect(refused).toEqual({
        code: "FORBIDDEN",
        reason: "BUCKET_DENIED",
        domain: "@destack/machine",
        message: `bucket '${UNBOUND_ID}' is forbidden: unbound`,
    });
});
