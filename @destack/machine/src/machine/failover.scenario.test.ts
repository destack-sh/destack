import { join } from "node:path";
import { CatalogueBucket } from "@destack/bucket/catalogue";
import { S3Client, S3Server } from "@destack/bucket/s3";
import { eq } from "@destack/db";
import { LocalKeyring } from "@destack/identity";
import * as accountObject from "@destack/account/object";
import * as stackObject from "@destack/installation/object";
import { Digest } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { SpaceArchiveIndex, SpaceArchiveStore } from "../space/archive/index.ts";
import { echo, openComputers } from "../test/transfer.ts";

test("fail over a space and fence server 1", async () => {
    // serve a real S3 HTTP endpoint inside the simulation network shared by two regional servers
    const host = testHost();
    const credentials = { accessKeyId: "test-key", secretAccessKey: "test-secret" };
    let sharedStorage: CatalogueBucket | undefined;
    let s3Listener:
        | { readonly url: URL; readonly stop: (isImmediate?: boolean) => void }
        | undefined;
    const makeS3Bucket = (world: Awaited<ReturnType<typeof openComputers>>["world"]) => {
        // serve S3 inside the simulation network so HTTP and bucket I/O stay tracked by the simulated clock
        const s3Environment = world.simulation.environment("s3");
        if (s3Listener === undefined) {
            const opening = s3Environment.files
                .makeTemporaryDirectory("destack-failover-s3-")
                .then(async (directory) => {
                    onTestFinished(() =>
                        s3Environment.files.remove(directory, { recursive: true, force: true }),
                    );
                    const opened = await CatalogueBucket.open(
                        join(directory, "region-eu"),
                        "region-eu",
                        s3Environment,
                    );
                    onTestFinished(() => opened[Symbol.asyncDispose]());
                    sharedStorage = opened;

                    return opened;
                });
            const s3Server = new S3Server({
                region: "eu-central-1",
                environment: s3Environment,
                open: async (name) => (name === "region-eu" ? await opening : undefined),
                credentials: async () => credentials,
            });
            s3Listener = s3Environment.server.http({
                hostname: "s3.region-eu.test",
                port: 443,
                fetch: (request) => s3Server.fetch(request),
            });
            onTestFinished(() => s3Listener?.stop(true));
        }

        return S3Client.of(
            {
                location: {
                    endpoint: s3Listener.url,
                    bucket: "region-eu",
                    region: "eu-central-1",
                },
                credentials,
            },
            s3Environment,
        );
    };

    const sharedKeyring = await LocalKeyring.read(LocalKeyring.generate(host), host);
    const { world, source, caller, call } = await openComputers({
        buckets: {
            source: (opened) => makeS3Bucket(opened),
            caller: (opened) => makeS3Bucket(opened),
        },
        keyring: sharedKeyring,
    });

    // write objects (bucket resource), a blob, and verify the app responds on server 1
    const bucketId = await source.computer.provision(source.space, {
        name: "failover-app",
        spec: {},
        package: echo,
    });
    const server1Space = await source.computer.machine.space(source.space);
    const blobContent = new TextEncoder().encode("failover-blob-payload");
    const blobDigest = await Digest.of(blobContent, host.crypto);
    await server1Space.blobs.put([
        {
            digest: blobDigest,
            size: blobContent.byteLength,
            open: async () => ({
                async *[Symbol.asyncIterator]() {
                    yield blobContent;
                },
            }),
        },
    ]);
    const beforeCall = await call("/failover-app");

    // flush and drain server 1 so it stops serving before failover (simulating a stopped server 1)
    await server1Space.archive?.sync();
    await source.computer.machine.alarm.stop();
    await source.computer.machine.pool.closeAll();
    if (sharedStorage === undefined) {
        throw new Error("expected shared S3 storage to be opened");
    }
    const takeoverStore = new SpaceArchiveStore(
        sharedStorage,
        world.simulation.environment("takeover"),
        source.space,
    );
    const closingSnapshot = await takeoverStore.markClosing(2);
    if (closingSnapshot !== null) {
        await takeoverStore.confirmClosing(2, closingSnapshot);
    }

    // promote server 2 as the new primary at epoch 2 in one transaction while server 1 keeps its old disk
    const reassigned = await accountObject.Placement.replace(
        world.universe.storage.database,
        source.computer.machine.id,
        caller.computer.machine.id,
    );
    await caller.computer.waitUntil(caller.computer.machine.database, async () => {
        const placed = await caller.computer.machine.directory.snapshot
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: source.space } } });

        return placed?.machine.id === caller.computer.machine.id && placed.epoch === 2;
    });

    // server 2 has an empty disk for this space: it restores from S3 over real HTTP and serves
    const server2Space = await caller.computer.machine.space(source.space);
    await server2Space.health.waitUp(caller.computer.clock.timeout(15_000));
    await server2Space.archive?.sync();

    // compare objects and blobs on server 2 with what server 1 confirmed
    const restoredBuckets = await server2Space.database
        .select({ id: stackObject.bucket.table.id })
        .from(stackObject.bucket.table);
    const restoredChunks: Uint8Array[] = [];
    for await (const chunk of server2Space.blobs.read(blobDigest)) {
        restoredChunks.push(chunk);
    }
    const restoredBlobText = new TextDecoder().decode(Buffer.concat(restoredChunks));

    // let server 1 come back with its old disk: attempt a write, assert exact refusal, and verify server 2 lacks it
    const indexBeforeReturn = await sharedStorage.get(`archives/${source.space}/index.json`);
    const epochBeforeReturn = indexBeforeReturn
        ? SpaceArchiveIndex.parse(JSON.parse(await new Response(indexBeforeReturn.body).text()))
              .current?.position.epoch
        : undefined;
    let server1WriteRefusal = "";
    try {
        await server1Space.database
            .update(stackObject.bucket.table)
            .set({ name: "stale-server1-write" })
            .where(eq(stackObject.bucket.table.id, bucketId));
    } catch (error) {
        server1WriteRefusal = error instanceof Error ? error.message : String(error);
    }
    const indexAfterReturn = await sharedStorage.get(`archives/${source.space}/index.json`);
    const epochAfterReturn = indexAfterReturn
        ? SpaceArchiveIndex.parse(JSON.parse(await new Response(indexAfterReturn.body).text()))
              .current?.position.epoch
        : undefined;
    const server2BucketsAfterReturn = await server2Space.database
        .select({ id: stackObject.bucket.table.id, name: stackObject.bucket.table.name })
        .from(stackObject.bucket.table);

    const captured = world.telemetry.take().map((entry) => entry.message);

    expect({
        beforeStatus: beforeCall[0],
        reassignedSpace: reassigned.find((entry) => entry.space === source.space),
        hasBucket: restoredBuckets.some((row) => row.id === bucketId),
        restoredBlobText,
        epochBeforeReturn,
        epochAfterReturn,
        server1WriteRefusal,
        hasStaleWriteOnServer2: server2BucketsAfterReturn.some(
            (row) => row.name === "stale-server1-write",
        ),
        captured,
    }).toEqual({
        beforeStatus: 200,
        reassignedSpace: { space: source.space, epoch: 2 },
        hasBucket: true,
        restoredBlobText: "failover-blob-payload",
        epochBeforeReturn: 2,
        epochAfterReturn: 2,
        server1WriteRefusal: `space '${source.space}' is unavailable: archive is closed`,
        hasStaleWriteOnServer2: false,
        captured: [],
    });
});
