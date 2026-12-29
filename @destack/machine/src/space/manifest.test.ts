import { BucketManifest } from "@destack/bucket/provider";
import { SnapshotManifest } from "@destack/db/database";
import { RepositorySnapshot, StorageSnapshot } from "@destack/git/host";
import { bucket, database, gitStorage } from "@destack/installation/object";
import { MemoryContentStore } from "@destack/resource";
import { Digest, Uuid } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { ids } from "../test/index.ts";
import { SpaceManifest } from "./manifest.ts";

test("list the blobs of a space's resources", async () => {
    // store a snapshot of a database, a bucket and a repository, sharing one catalogue
    const world = testSimulation().environment("test");
    const store = new MemoryContentStore(world.crypto);
    const position = { log: Uuid.v7(world), epoch: Uuid.v7(world), sequence: 0 };
    const rows = await SnapshotManifest.write(store, { position, tables: {} });
    const [file, pack] = [Digest.parse("1".repeat(64)), Digest.parse("2".repeat(64))];
    const files = await BucketManifest.write(store, { catalogue: rows, blobs: [file] });
    const repository = await RepositorySnapshot.write(store, {
        head: "refs/heads/main",
        references: {},
        packs: [{ name: "pack-1", blob: pack }],
    });
    const repositories = await StorageSnapshot.write(store, { notes: repository });
    const resources = [
        { resource: database.reference(ids.space, database.generateId(world)), snapshot: rows },
        { resource: bucket.reference(ids.space, bucket.generateId(world)), snapshot: files },
        {
            resource: gitStorage.reference(ids.space, gitStorage.generateId(world)),
            snapshot: repositories,
        },
    ];
    const digest = await SpaceManifest.write(store, {
        space: ids.space,
        database: rows,
        resources,
    });

    // list each blob once
    expect(await Array.fromAsync(SpaceManifest.blobs(store, digest, world))).toEqual([
        digest,
        rows,
        files,
        file,
        repositories,
        repository,
        pack,
    ]);
});
