import installationPackage from "@destack/installation/package";
import * as object from "@destack/installation/object";
import { accessRelationship, accessRole, principal } from "@destack/access";
import { BucketManifest } from "@destack/bucket/provider";
import { ne, Table, TABLE } from "@destack/db";
import { GitStorage } from "@destack/git/host";
import { tag } from "@destack/object";
import { ObjectFileClient } from "@destack/object/client";
import { type DatabaseConnection, SnapshotManifest, SnapshotPage } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import type { ContentStore } from "@destack/resource";
import { type Digest, Identifier, nth, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { join } from "node:path";
import { FORGE_HOME_OPTIONS } from "../test/home.ts";
import { ids, TestSpace } from "../test/index.ts";
import { Archive } from "./archive.ts";
import { SpaceManifest } from "./manifest.ts";

/** A space of the same account beside the fixture's. */
const OTHER_SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000f2");

/** Open a space with an empty bucket and an empty Git storage. */
async function openSpace(space: Identifier<"space"> = ids.space) {
    // declare both resources, which the space provisions
    const fixture = await TestSpace.open({ ...FORGE_HOME_OPTIONS, id: space });
    const { environment } = fixture;
    const now = environment.clock.now();
    const declared = (name: string) => ({
        scope: space,
        createdAt: now,
        updatedAt: now,
        owner: principal.space.reference(Scope.universe.id, space),
        name,
        definitionPackageId: ids.package,
        definitionVersion: "2026.9.0",
        definitionName: name,
        spec: {},
    });
    const files = Identifier.create("bucket", environment);
    const repositories = Identifier.create("git", environment);
    await fixture.database.transaction(async (transaction) => {
        for (const [table, row] of [
            [object.bucket.table, { ...declared("files"), id: files }],
            [object.gitStorage.table, { ...declared("repositories"), id: repositories }],
        ] as const) {
            await transaction
                .insert(table)
                .values(Table.completeRow(table, Table.values(table, row)));
        }
    });
    await fixture.serve();
    await fixture.simulation.idle();

    // open both
    const bucket = await (await fixture.buckets()).open({ bucketId: files });
    const storage = new GitStorage(join(fixture.resources, repositories), environment);

    return { fixture, bucket, storage };
}

/**
 * Read the pages of each table and the content of each resource in a space's snapshot.
 *
 * Two values belong to the place and are left out: the position in the log of each database, and
 * the row of the space's scope, whose ancestors are those its database knew at the recording.
 */
async function pagesOf(store: Pick<ContentStore, "read">, digest: Digest) {
    const { database, resources } = await SpaceManifest.read(store, digest);
    const rowsOf = async (snapshot: Digest) => {
        const { tables } = await SnapshotManifest.read(store, snapshot);

        return Object.fromEntries(
            Object.entries(tables).map(([name, { state, pages }]) => [
                name,
                { state, rows: pages.map((page) => page.rows) },
            ]),
        );
    };
    const { [Scope.table[TABLE].sqlName]: _place, ...rows } = await rowsOf(database);

    // read a bucket's catalogue and blobs, and any other resource by its digest
    const contents = await Promise.all(
        resources.map(async ({ resource, name, snapshot }) => {
            if (resource.type !== object.bucket.name) {
                return { name, snapshot };
            }
            const { catalogue, blobs } = await BucketManifest.read(store, snapshot);

            return { name, rows: await rowsOf(catalogue), blobs };
        }),
    );

    return { rows, resources: contents };
}

/** Read the roles and relationships of the other scopes in the space's database. */
async function outsideOf(database: DatabaseConnection) {
    return [
        await database.select().from(accessRole).where(ne(accessRole.scope, OTHER_SPACE)),
        await database
            .select()
            .from(accessRelationship)
            .where(ne(accessRelationship.scope, OTHER_SPACE)),
        await database.select().from(Scope.table).where(ne(Scope.table.scope, OTHER_SPACE)),
    ];
}

/** Read where each UUID of a space's rows stands first, as a table and a property. */
async function uuidsOf(
    store: Pick<ContentStore, "read">,
    digest: Digest,
    environment: Pick<Environment, "compression" | "crypto">,
) {
    const { database } = await SpaceManifest.read(store, digest);
    const { tables } = await SnapshotManifest.read(store, database);
    const found = new Map<string, string>();
    for (const [name, { pages }] of Object.entries(tables)) {
        for (const page of pages) {
            const rows = await SnapshotPage.encoded(store, page, environment);
            for (const [property, value] of rows.flatMap((row) => Object.entries(row))) {
                for (const [uuid] of JSON.stringify(value).matchAll(
                    /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu,
                )) {
                    if (!found.has(uuid)) {
                        found.set(uuid, `${name}.${property}`);
                    }
                }
            }
        }
    }

    return found;
}

test("export a space and restore it from its file", async () => {
    // store a tag, a file and a repository
    const source = await openSpace();
    const { environment, database } = source.fixture;
    const now = environment.clock.now();
    const person = principal.user.reference(
        Scope.universe.id,
        Identifier.create("user", environment),
    );
    await database.transaction(async (transaction) => {
        await transaction.insert(tag.table).values({
            id: tag.generateId(environment),
            scope: ids.space,
            name: "Urgent",
            createdByPackageId: person.packageId,
            createdByType: person.type,
            createdByScope: person.scope,
            createdById: person.id,
            createdAt: now,
            updatedAt: now,
        });
    });
    await source.bucket.put("notes/a.txt", "first");
    await source.storage.create("site");

    // write the space's file and read it into another space with the same identifier
    const space = await source.fixture.space;
    const digest = await space.snapshot();
    const file = await new Archive(space.blobs, environment).write(digest, now);
    const target = await openSpace();
    await target.fixture.simulation.sleep(60 * 60_000);
    const restored = await target.fixture.space;
    const read = await new Archive(restored.blobs, target.fixture.environment).read(file);
    const placesOf = () => target.fixture.database.select().from(Scope.table);
    const places = await placesOf();
    await restored.restore(read);

    // leave the scopes as this database knows them
    expect(await placesOf()).toEqual(places);

    // read the same content there, and the same pages in a snapshot of it
    const before = await pagesOf(restored.blobs, read);
    const after = await pagesOf(restored.blobs, await restored.snapshot());
    expect({
        rows: after.rows,
        tags: await target.fixture.database.select({ name: tag.table.name }).from(tag.table),
        file: await (await target.bucket.get("notes/a.txt"))?.text(),
        repositories: await target.storage.list(),
        resources: after.resources,
        reports: [...source.fixture.takeRefusals(), ...target.fixture.takeRefusals()],
    }).toEqual({
        rows: before.rows,
        tags: [{ name: "Urgent" }],
        file: "first",
        repositories: ["site"],
        resources: before.resources,
        reports: [],
    });

    // refuse to restore again, as the space now has a person's tag
    expect(await refusal(restored.requireEmpty())).toEqual([
        "PRECONDITION_FAILED",
        "RESTORE_BLOCKED",
        `cannot restore space '${ids.space}': it has rows in '${tag.table[TABLE].sqlName}'`,
    ]);
});

test("export a space and restore it into another", async () => {
    // store two tags, the second with the first one's identifier in its name
    const source = await openSpace();
    const { environment, database } = source.fixture;
    const now = environment.clock.now();
    const first = tag.generateId(environment);
    const row = { scope: ids.space, createdAt: now, updatedAt: now };
    await database.transaction(async (transaction) => {
        await transaction.insert(tag.table).values([
            { ...row, id: first, name: "Urgent" },
            { ...row, id: tag.generateId(environment), name: `After ${first}` },
        ]);
    });
    await source.bucket.put(`notes/${first}.txt`, "first");
    await source.storage.create(first);

    // write the space's file and restore it into a space with another identifier
    const space = await source.fixture.space;
    const digest = await space.snapshot();
    const file = await new Archive(space.blobs, environment).write(digest, now);
    const target = await openSpace(OTHER_SPACE);
    const restored = await target.fixture.space;
    const read = await new Archive(restored.blobs, environment).read(file);
    const outside = await outsideOf(target.fixture.database);
    await restored.restore(read);

    // leave the rows of the account and the universe
    expect(await outsideOf(target.fixture.database)).toEqual(outside);

    // read the same content with identifiers of its own
    const tags = await target.fixture.database
        .select({ id: tag.table.id, name: tag.table.name, scope: tag.table.scope })
        .from(tag.table)
        .orderBy(tag.table.name);
    const urgent = tags.find(({ name }) => name === "Urgent");
    const before = await uuidsOf(space.blobs, digest, environment);
    const after = await uuidsOf(restored.blobs, await restored.snapshot(), environment);
    expect({
        tags: tags.map(({ name, scope }) => ({ name, scope })),
        isSame: urgent?.id === first,
        file: await (await target.bucket.get(`notes/${urgent?.id}.txt`))?.text(),
        repositories: await target.storage.list(),
        shared: [...before].flatMap(([uuid, place]) => (after.has(uuid) ? [place] : [])),
        reports: [...source.fixture.takeRefusals(), ...target.fixture.takeRefusals()],
    }).toEqual({
        tags: [
            { name: `After ${urgent?.id}`, scope: OTHER_SPACE },
            { name: "Urgent", scope: OTHER_SPACE },
        ],
        isSame: false,
        file: "first",
        repositories: [urgent?.id],
        // the account, its owner and the package of its type
        shared: [
            "destack__sync__scope.ancestors",
            "destack__sync__scope.ancestors",
            "destack__sync__scope.packageId",
        ],
        reports: [],
    });
});

test("export a space through its backup and import the file", async () => {
    // store a file and take a backup as the owner
    const source = await openSpace();
    await source.bucket.put("notes/a.txt", "first");
    const from = source.fixture
        .as(source.fixture.owner.subject)
        .stepUp()
        .client(installationPackage);
    const taken = await from.backup.create({ spaceId: ids.space, title: "Before the trip" });
    await source.fixture.simulation.idle();

    // write its file
    await from.backup.export({ spaceId: ids.space, id: taken.id });
    await source.fixture.simulation.idle();
    const exported = nth(await source.fixture.database.select().from(object.backup.table), 0);
    const { parts } = present(exported.file, "the backup's file");
    const { blobs } = await source.fixture.space;
    const bytes = await Promise.all(parts.map((part) => blobs.bytes(part)));

    // send the file to another space and restore it there
    const target = await openSpace(OTHER_SPACE);
    const owner = target.fixture.as(target.fixture.owner.subject).stepUp();
    const to = owner.client(installationPackage);
    const { url, fetch } = owner.endpoint(installationPackage);
    const files = new ObjectFileClient({
        url: schema.string().parse(url),
        fetch,
        environment: target.fixture.environment,
    });
    const file = await files.upload(new Blob(bytes), {
        name: "home.destack",
        type: "application/gzip",
    }).done;
    const imported = await to.backup.create({ spaceId: OTHER_SPACE, file });
    await target.fixture.simulation.idle();
    await to.backup.restore({ spaceId: OTHER_SPACE, id: imported.id });
    await target.fixture.simulation.idle();

    // read the file there, and how both backups ended
    const restored = nth(await target.fixture.database.select().from(object.backup.table), 0);
    expect({
        file: await (await target.bucket.get("notes/a.txt"))?.text(),
        exported: [exported.title, exported.status, exported.failure],
        restored: [restored.status, restored.failure],
    }).toEqual({
        file: "first",
        exported: ["Before the trip", "ready", null],
        restored: ["restored", null],
    });
});
