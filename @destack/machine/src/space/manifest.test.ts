import connectionPackage from "@destack/connection/package";
import { TABLE } from "@destack/db";
import messagePackage from "@destack/message/package";
import observabilityPackage from "@destack/observability/package";
import registryPackage from "@destack/registry/package";
import vaultPackage from "@destack/vault/package";
import type { ObjectType } from "@destack/object";
import { ENGINE_TYPES, SpaceDatabase } from "./database.ts";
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

/** List the tables of a space with the packages it may have. */
function tablesOf() {
    const { main } = SpaceDatabase.declare();
    const packages: { objects: Record<string, ObjectType> }[] = [
        connectionPackage,
        messagePackage,
        observabilityPackage,
        registryPackage,
        vaultPackage,
    ];
    const types = [...ENGINE_TYPES, ...packages.flatMap(({ objects }) => Object.values(objects))];

    return [...main.tables, ...types.flatMap((type) => type.tables)];
}

test("list the tables snapshots leave out", () => {
    // read the tables of a space
    const tables = tablesOf();
    const omitted = tables.filter((table) => table[TABLE].snapshot === "none");

    // compare the whole list, which a new table must join on purpose
    const names = new Set(omitted.map((table) => table[TABLE].sqlName));
    expect([...names].toSorted()).toEqual([
        "destack__access__grant",
        "destack__access__invitation",
        "destack__access__nonce",
        "destack__account__identity_key",
        "destack__build__attachment",
        "destack__build__cache",
        "destack__build__manifest",
        "destack__build__output",
        "destack__build__reference",
        "destack__build__root",
        "destack__connection__authorization_request",
        "destack__db__blob",
        "destack__db__destack_bucket",
        "destack__db__destack_lease",
        "destack__db__destack_lock",
        "destack__db__pack",
        "destack__installation__backup",
        "destack__installation__bucket",
        "destack__installation__build",
        "destack__installation__compile_run",
        "destack__installation__compile_step",
        "destack__installation__database",
        "destack__installation__database_state",
        "destack__installation__dependency",
        "destack__installation__deployment",
        "destack__installation__git",
        "destack__installation__installation",
        "destack__installation__installation_revision",
        "destack__installation__instance",
        "destack__installation__mail",
        "destack__installation__reading",
        "destack__installation__restore",
        "destack__installation__route",
        "destack__installation__snapshot",
        "destack__installation__socket",
        "destack__installation__transfer",
        "destack__installation__usage",
        "destack__message__attempt",
        "destack__message__message",
        "destack__message__task_run",
        "destack__message__task_step",
        "destack__object__claim_reservation",
        "destack__object__link",
        "destack__object__proof",
        "destack__object__replica_caller",
        "destack__object__replica_request",
        "destack__object__search_document",
        "destack__object__settlement",
        "destack__object__shape_follower",
        "destack__observability__alert",
        "destack__observability__issue",
        "destack__observability__issue_person",
        "destack__observability__metric",
        "destack__observability__respond_run",
        "destack__observability__respond_step",
        "destack__observability__span",
        "destack__observability__visitor_salt",
        "destack__sync__replica",
        "destack__sync__replica_gap",
        "destack__sync__replica_key",
        "destack__sync__replica_page",
        "destack__sync__replica_position",
        "destack__sync__replica_result",
        "destack__sync__replica_scope",
        "destack__sync__replica_subscription",
        "destack__sync__subscription",
        "destack__workflow__job",
    ]);
});

test("list the tables whose rows stay in their space", () => {
    // compare the whole list, which a new table must join on purpose
    const tables = tablesOf();
    const staying = tables.filter((table) => table[TABLE].snapshot === "space");
    expect([...new Set(staying.map((table) => table[TABLE].sqlName))].toSorted()).toEqual([
        "destack__event__person_key",
        "destack__event__segment",
        "destack__object__call",
        "destack__observability__action",
        "destack__observability__exception",
        "destack__observability__log",
        "destack__observability__session",
        "destack__observability__visit",
        "destack__vault__version",
    ]);

    // find no other row that requires a value a file leaves out, but sign-ins at the universe
    const requiring = tables.filter(
        ({ [TABLE]: { snapshot, columns } }) =>
            snapshot === "rows" &&
            Object.values(columns).some(
                ({ definition }) =>
                    definition.classification === "sensitive" && !definition.nullable,
            ),
    );
    expect([...new Set(requiring.map((table) => table[TABLE].sqlName))].toSorted()).toEqual([
        "destack__account__authorization_code",
        "destack__account__challenge",
        "destack__account__device_authorization",
        "destack__account__factor",
        "destack__account__recovery_code",
        "destack__account__refresh_token",
        "destack__account__session",
        "destack__account__suppression",
    ]);
});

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
        {
            resource: database.reference(ids.space, database.generateId(world)),
            name: "further",
            snapshot: rows,
        },
        {
            resource: bucket.reference(ids.space, bucket.generateId(world)),
            name: "files",
            snapshot: files,
        },
        {
            resource: gitStorage.reference(ids.space, gitStorage.generateId(world)),
            name: "repositories",
            snapshot: repositories,
        },
    ];
    const digest = await SpaceManifest.write(store, {
        space: ids.space,
        installations: [],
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
