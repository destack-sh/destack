import { join } from "node:path";
import { MemoryContentStore } from "@destack/resource";
import { testSimulation } from "@destack/test/world";
import { createHash } from "node:crypto";
import { ResourceId } from "@destack/resource";
import { nth, schema, present } from "@destack/schema";
import { expect, test, refusal } from "@destack/test";
import { CatalogueBucketHost } from "../catalogue/index.ts";
import { segment } from "../catalogue/stack/index.ts";
import { bucketProvider } from "./provider.ts";

/** The bucket resource both hosts keep. */
const record = {
    id: ResourceId.parse("bucket-01996ab0-0000-7000-8000-000000000002"),
    scope: schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001"),
    spec: {},
    reference: null,
};

/** The credentials both hosts presign with. */
const CREDENTIALS = { accessKeyId: "TRANSFER", secretAccessKey: "transfer-secret" };

/** Rename a file as a restore does. */
const rename = (name: string): string => name.replace("/a.", "/b.");

test("provision and destroy once", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-provider-");
    await using buckets = new CatalogueBucketHost({
        environment: world,
        directory,
        endpoint: new URL("http://s3.localhost"),
        region: "local",
        credentials: async () => CREDENTIALS,
    });
    const provider = bucketProvider(buckets, null);

    // provision twice under one reference, keeping a file
    const provision = await provider.provision.provision(record);
    expect(await provider.provision.provision(record)).toEqual(provision);
    const bucket = await buckets.open({ bucketId: schema.identifier("bucket").parse(record.id) });
    await bucket.put("notes/a.txt", "first");
    expect((await world.files.readDirectory(directory)).map((entry) => entry.name)).toEqual([
        record.id,
    ]);

    // destroy the bucket's directory with its files
    await provider.provision.destroy({ ...record, ...provision });
    expect((await world.files.readDirectory(directory)).map((entry) => entry.name)).toEqual([]);
});

test("refer by identifier", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const host = (directory: string) =>
        new CatalogueBucketHost({
            environment: world,
            directory,
            endpoint: new URL("http://s3.localhost"),
            region: "local",
            credentials: async () => CREDENTIALS,
        });

    // provision a bucket below one directory and write a file into it
    const before = await world.files.makeTemporaryDirectory("bucket-provider-");
    const after = join(await world.files.makeTemporaryDirectory("bucket-provider-"), "moved");
    await using first = host(before);
    const { reference } = await bucketProvider(first, null).provision.provision(record);
    const bucketId = schema.identifier("bucket").parse(record.id);
    await (await first.open({ bucketId })).put("notes/a.txt", "first");

    // move the files, then read the file through a host below the new directory
    await world.files.copy(before, after);
    await using moved = host(after);
    const read = await (await moved.open({ bucketId })).get("notes/a.txt");
    expect({ reference, read: await read?.text() }).toEqual({
        reference: record.id,
        read: "first",
    });
});

test("fence and declare prunes", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-provider-");
    await using buckets = new CatalogueBucketHost({
        environment: world,
        directory,
        endpoint: new URL("http://s3.localhost"),
        region: "local",
        credentials: async () => CREDENTIALS,
    });
    const provider = bucketProvider(buckets, null);
    const provisioned = { ...record, ...(await provider.provision.provision(record)) };
    const bucket = await buckets.open({ bucketId: schema.identifier("bucket").parse(record.id) });

    // refuse a write while fenced, report that one of two concurrent fences set it, and accept writes once lifted
    const set = await Promise.all([
        provider.fence.fence(provisioned),
        provider.fence.fence(provisioned),
    ]);
    const refused = await refusal(bucket.put("notes/a.txt", "first"));
    await provider.fence.lift(provisioned);
    await bucket.put("notes/a.txt", "first");
    expect({
        set: set.toSorted(),
        refused,
        written: await (await bucket.get("notes/a.txt"))?.text(),
    }).toEqual({
        set: [false, true],
        refused: [
            "SERVICE_UNAVAILABLE",
            "BUCKET_UNAVAILABLE",
            "bucket is unavailable: fenced for a transfer",
        ],
        written: "first",
    });
});

test("open the catalogue by scope", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-provider-");
    await using buckets = new CatalogueBucketHost({
        environment: world,
        directory,
        endpoint: new URL("http://s3.localhost"),
        region: "local",
        credentials: async () => CREDENTIALS,
    });
    const provider = bucketProvider(buckets, null);
    const provision = await provider.provision.provision(record);
    const bucket = await buckets.open({ bucketId: schema.identifier("bucket").parse(record.id) });
    await bucket.put("notes/a.txt", "first");

    // read the file's segment, logged under the space, and its blob's bytes
    const handle = await provider.open.open({ ...record, ...provision }, []);
    const stored = nth(await handle.database.select().from(segment), 0);
    const changes = await handle.database.log.read({ tables: [segment], after: 0 });
    const read: Uint8Array[] = [];
    for await (const chunk of present(handle.blobs, "blobs").read(stored.blob)) {
        read.push(chunk);
    }
    expect([
        stored.blob,
        changes.changes.map((change) => change.scope),
        new TextDecoder().decode(Buffer.concat(read)),
    ]).toEqual([createHash("sha256").update("first").digest("hex"), [record.scope], "first"]);
});

test("snapshot and restore across hosts", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    // keep a file in a bucket on the source host
    const options = {
        endpoint: new URL("http://s3.localhost"),
        region: "local",
        credentials: async () => CREDENTIALS,
    };
    await using source = new CatalogueBucketHost({
        environment: world,
        directory: await world.files.makeTemporaryDirectory("bucket-provider-"),
        ...options,
    });
    await using target = new CatalogueBucketHost({
        environment: world,
        directory: await world.files.makeTemporaryDirectory("bucket-provider-"),
        ...options,
    });
    const store = new MemoryContentStore(world.crypto);
    const sending = bucketProvider(source, null);
    const receiving = bucketProvider(target, null);
    const bucketId = schema.identifier("bucket").parse(record.id);
    const sent = { ...record, ...(await sending.provision.provision(record)) };
    await (await source.open({ bucketId })).put("notes/a.txt", "first");

    // snapshot it, provision the bucket on the target and restore the snapshot there
    const digest = await sending.snapshot.snapshot(sent, [], store);
    const received = { ...record, ...(await receiving.provision.provision(record)) };
    await receiving.snapshot.restore(received, [], digest, store, {
        mode: "replace",
        copiedAt: 0,
    });

    // read the file on the target
    expect(await (await (await target.open({ bucketId })).get("notes/a.txt"))?.text()).toBe(
        "first",
    );
});

test("rename restored files", async () => {
    // copy a bucket with a file
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    await using buckets = new CatalogueBucketHost({
        environment: world,
        directory: await world.files.makeTemporaryDirectory("bucket-provider-"),
        endpoint: new URL("http://s3.localhost"),
        region: "local",
        credentials: async () => CREDENTIALS,
    });
    const store = new MemoryContentStore(world.crypto);
    const { provision, snapshot } = bucketProvider(buckets, null);
    const placed = { ...record, ...(await provision.provision(record)) };
    const bucket = await buckets.open({ bucketId: schema.identifier("bucket").parse(record.id) });
    await bucket.put("notes/a.txt", "first");
    const digest = await snapshot.snapshot(placed, [], store);
    await bucket.delete("notes/a.txt");

    // restore it under another name, which the comparison reads too
    const resource = { record: placed, states: [] };
    const compare = async () =>
        await snapshot.compare(resource, digest, store, { copiedAt: 0, rename });
    const before = await compare();
    await snapshot.restore(placed, [], digest, store, { mode: "add", copiedAt: 0, rename });
    const { files } = await bucket.list();
    expect({ before, after: await compare(), keys: files.map(({ key }) => key) }).toEqual({
        before: { added: 1, changed: 0, deleted: 0 },
        after: { added: 0, changed: 0, deleted: 0 },
        keys: ["notes/b.txt"],
    });
});

test("mark each write", async () => {
    // open a bucket with a file
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    await using buckets = new CatalogueBucketHost({
        environment: world,
        directory: await world.files.makeTemporaryDirectory("bucket-provider-"),
        endpoint: new URL("http://s3.localhost"),
        region: "local",
        credentials: async () => CREDENTIALS,
    });
    const { provision, snapshot } = bucketProvider(buckets, null);
    const placed = { ...record, ...(await provision.provision(record)) };
    const bucket = await buckets.open({ bucketId: schema.identifier("bucket").parse(record.id) });
    await bucket.put("notes/a.txt", "first");
    const marks = [await snapshot.mark(placed, [])];

    // change with a write and a delete, and stay the same with a read
    await bucket.get("notes/a.txt");
    marks.push(await snapshot.mark(placed, []));
    await bucket.put("notes/a.txt", "other");
    marks.push(await snapshot.mark(placed, []));
    await bucket.delete("notes/a.txt");
    marks.push(await snapshot.mark(placed, []));
    expect(marks[1]).toBe(marks[0]);
    expect(new Set(marks).size).toBe(3);
});
