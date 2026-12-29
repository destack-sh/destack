import installationPackage from "@destack/installation/package";
import * as object from "@destack/installation/object";
import { accessRelationship, accessRole, principal } from "@destack/access";
import { BucketManifest } from "@destack/bucket/provider";
import { eq, ne, Table, TABLE } from "@destack/db";
import { GitStorage } from "@destack/git/host";
import { ObjectFile, tag } from "@destack/object";
import { ObjectFileClient } from "@destack/object/client";
import { type DatabaseConnection, SnapshotManifest, SnapshotPage } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import type { ContentStore } from "@destack/resource";
import { type Digest, Identifier, nth, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { join } from "node:path";
import { FORGE_HOME_OPTIONS } from "../test/home.ts";
import { fixtureBuild, ids, TestSpace } from "../test/index.ts";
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

/** Call a space's backups as its owner after a fresh sign-in. */
function backupsOf(fixture: TestSpace) {
    return fixture.as(fixture.owner.subject).stepUp().client(installationPackage).backup;
}

/** Read the only backup of a space. */
async function backupOf(fixture: TestSpace) {
    return nth(await fixture.database.select().from(object.backup.table), 0);
}

/** Export a space with a file in its bucket, answering the bytes of the export. */
async function exportOf(source: Awaited<ReturnType<typeof openSpace>>): Promise<Uint8Array[]> {
    // take a backup, then write its file
    const { fixture, bucket } = source;
    await bucket.put("notes/a.txt", "first");
    const { id } = await backupsOf(fixture).create({
        spaceId: ids.space,
        title: "Before the trip",
    });
    await fixture.simulation.idle();
    await backupsOf(fixture).export({ spaceId: ids.space, id });
    await fixture.simulation.idle();

    // read the bytes of its parts
    const { file } = await backupOf(fixture);
    const { blobs } = await fixture.space;

    return await Promise.all(present(file, "the file").parts.map((part) => blobs.bytes(part)));
}

/** Send a file to a space and read it as a backup. */
async function importTo(fixture: TestSpace, bytes: readonly Uint8Array[]): Promise<string> {
    const { url, fetch } = fixture.as(fixture.owner.subject).endpoint(installationPackage);
    const files = new ObjectFileClient({
        url: schema.string().parse(url),
        fetch,
        environment: fixture.environment,
    });
    const file = await files.upload(new Blob(bytes.map((part) => new Uint8Array(part))), {
        name: "home.destack",
        type: "application/gzip",
    }).done;
    const { id } = await backupsOf(fixture).create({ spaceId: fixture.id, file });
    await fixture.simulation.idle();

    return id;
}

test("export a space through its backup and import the file", async () => {
    // export one space, and restore it in another
    const source = await openSpace();
    const bytes = await exportOf(source);
    const exporter = await backupOf(source.fixture);
    const target = await openSpace(OTHER_SPACE);
    const id = await importTo(target.fixture, bytes);
    await backupsOf(target.fixture).restore({ spaceId: OTHER_SPACE, id });
    await target.fixture.simulation.idle();

    // compare both rows, and the file of the bucket
    const { createdAt, snapshot, blobs, installations } = exporter;
    const day = new Date(createdAt).toISOString().slice(0, 10);
    const importer = await backupOf(target.fixture);
    expect({
        exporter: {
            title: exporter.title,
            status: exporter.status,
            failure: exporter.failure,
            file: exporter.file?.name,
            isRetained: blobs.includes(present(snapshot, "the snapshot")),
        },
        importer: {
            status: importer.status,
            failure: importer.failure,
            file: importer.file,
            installations: importer.installations,
        },
        content: await (await target.bucket.get("notes/a.txt"))?.text(),
    }).toEqual({
        exporter: {
            title: "Before the trip",
            status: "ready",
            failure: null,
            file: `space-${day}.destack`,
            isRetained: true,
        },
        importer: { status: "restored", failure: null, file: null, installations },
        content: "first",
    });

    // delete the export after a day
    await source.fixture.simulation.sleep(24 * 60 * 60_000);
    await source.fixture.simulation.idle();
    const { file, fileExpiresAt } = await backupOf(source.fixture);
    expect({ file, fileExpiresAt }).toEqual({ file: null, fileExpiresAt: null });
});

test("read the file of an export only after a fresh sign-in", async () => {
    // read the row and its file with an earlier sign-in, then with a fresh one
    const { fixture, ...rest } = await openSpace();
    await exportOf({ fixture, ...rest });
    const { id } = await backupOf(fixture);
    const reference = object.backup.reference(ids.space, id);
    const owner = fixture.as(fixture.owner.subject);
    const read = async (caller: typeof owner) => {
        const { url, fetch } = caller.endpoint(installationPackage);
        const address = ObjectFile.address(schema.string().parse(url), reference, "file");
        const response = await present(fetch, "the caller's fetch")(new Request(address));
        await response.body?.cancel();

        return response.status;
    };
    expect({ earlier: await read(owner), fresh: await read(owner.stepUp()) }).toEqual({
        earlier: 404,
        fresh: 200,
    });

    // refuse a second step while one runs
    await backupsOf(fixture).export({ spaceId: ids.space, id });
    const running = await refusal(backupsOf(fixture).restore({ spaceId: ids.space, id }));
    expect(running).toEqual([
        "PRECONDITION_FAILED",
        "RESTORE_BLOCKED",
        `cannot change backup '${id}': it is 'exporting'`,
    ]);
});

/** Read the names of a space's apps. */
function appsOf({ database }: TestSpace) {
    const { name } = object.installation.table;

    return database.select({ name }).from(object.installation.table).orderBy(name);
}

test("install the apps of a backup before its restore", async () => {
    // export a space with an app, and publish the app where the other space is
    const source = await openSpace();
    const { crypto } = source.fixture.environment;
    const build = await fixtureBuild(ids.package, "2026.9.0", crypto);
    await source.fixture.install(build);
    const bytes = await exportOf(source);
    const target = await openSpace(OTHER_SPACE);
    await target.fixture.publish(build);
    const id = await importTo(target.fixture, bytes);
    await backupsOf(target.fixture).restore({ spaceId: OTHER_SPACE, id });
    await target.fixture.simulation.idle();

    // read the apps of both
    const { status, failure } = await backupOf(target.fixture);
    expect({
        status,
        failure,
        apps: await appsOf(target.fixture),
    }).toEqual({
        status: "restored",
        failure: null,
        apps: await appsOf(source.fixture),
    });
});

test("restore again after a failure halfway", async () => {
    // put a file where the space's repositories go
    const source = await openSpace();
    await source.storage.create("site");
    const bytes = await exportOf(source);
    const target = await openSpace(OTHER_SPACE);
    const id = await importTo(target.fixture, bytes);
    const { files } = target.fixture.environment;
    const { directory } = target.storage;
    await files.remove(directory, { recursive: true, force: true });
    await files.writeFile(directory, new Uint8Array());
    await backupsOf(target.fixture).restore({ spaceId: OTHER_SPACE, id });
    await target.fixture.simulation.idle();
    const { status } = await backupOf(target.fixture);

    // make room, and restore again as the person
    await files.remove(directory);
    await files.mkdir(directory);
    await backupsOf(target.fixture).restore({ spaceId: OTHER_SPACE, id });
    await target.fixture.simulation.idle();
    expect({
        status: [status, (await backupOf(target.fixture)).status],
        file: await (await target.bucket.get("notes/a.txt"))?.text(),
        repositories: await target.storage.list(),
    }).toEqual({
        status: ["failed", "restored"],
        file: "first",
        repositories: ["site"],
    });
    target.fixture.takeRefusals();
});

/** Count the roles of a space. */
async function rolesOf({ database }: TestSpace): Promise<number> {
    return (await database.select().from(accessRole)).length;
}

test("go on with a restore after a stop halfway", async () => {
    // write the bucket's file, but neither the repositories nor the rows
    const source = await openSpace();
    await source.storage.create("site");
    const bytes = await exportOf(source);
    const { fixture, bucket, storage } = await openSpace(OTHER_SPACE);
    const id = await importTo(fixture, bytes);
    const { files } = fixture.environment;
    await files.remove(storage.directory, { recursive: true, force: true });
    await files.writeFile(storage.directory, new Uint8Array());
    await backupsOf(fixture).restore({ spaceId: OTHER_SPACE, id });
    await fixture.simulation.idle();
    const before = [await (await bucket.get("notes/a.txt"))?.text(), await rolesOf(fixture)];

    // stop the machine with the step still recorded as running, as a crash leaves it
    await files.remove(storage.directory);
    await files.mkdir(storage.directory);
    await fixture.stop();
    await fixture.database.transaction(async (transaction) => {
        const { table } = object.backup;
        const row = nth(await transaction.select().from(table), 0);
        await transaction
            .update(table)
            .set({ status: "restoring", failure: null })
            .where(eq(table.id, row.id));
    });
    await fixture.restart({});
    await fixture.simulation.idle();

    // read the same content, once
    const { id: bucketId } = nth(await fixture.database.select().from(object.bucket.table), 0);
    const reopened = await (await fixture.buckets()).open({ bucketId });
    const { status, failure } = await backupOf(fixture);
    expect({
        before,
        status,
        failure,
        repositories: await storage.list(),
        after: [await (await reopened.get("notes/a.txt"))?.text(), await rolesOf(fixture)],
    }).toEqual({
        before,
        status: "restored",
        failure: null,
        repositories: ["site"],
        after: before,
    });
    fixture.takeRefusals();
});

test("refuse a program that takes, exports or restores a backup", async () => {
    // install an app, and take a backup as the owner
    const source = await openSpace();
    const { fixture } = source;
    const { crypto } = fixture.environment;
    const app = await fixture.install(await fixtureBuild(ids.package, "2026.9.0", crypto));
    await exportOf(source);
    const { id } = await backupOf(fixture);
    const program = fixture
        .as(principal.installation.reference(ids.space, app))
        .client(installationPackage).backup;

    // refuse each call of its own
    const input = { spaceId: ids.space, id };
    const refused = [
        await refusal(program.create({ spaceId: ids.space })),
        await refusal(program.export(input)),
        await refusal(program.restore(input)),
    ];
    expect(refused).toEqual([
        ["NOT_FOUND", "OBJECT_NOT_FOUND", "backup not found"],
        ["NOT_FOUND", "OBJECT_NOT_FOUND", `backup '${id}' not found`],
        ["NOT_FOUND", "OBJECT_NOT_FOUND", `backup '${id}' not found`],
    ]);
});
