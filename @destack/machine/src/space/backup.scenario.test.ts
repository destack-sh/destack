import installationPackage from "@destack/installation/package";
import * as object from "@destack/installation/object";
import { AccessContext, accessRelationship, accessRole, Caller, principal } from "@destack/access";
import { BucketManifest } from "@destack/bucket/provider";
import { PackageId } from "@destack/package";
import { eq, ne, sql, Table, TABLE } from "@destack/db";
import { Account } from "@destack/account/object";
import { GitStorage, RepositorySnapshot, StorageSnapshot } from "@destack/git/host";
import { ObjectFile, tag } from "@destack/object";
import { ObjectFileClient } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import objectPackage from "@destack/object/package";
import { type DatabaseConnection, SnapshotManifest, SnapshotPage } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { type Environment, TaskGroup } from "@destack/environment";
import type { ContentStore } from "@destack/resource";
import { type Digest, Identifier, nth, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { join } from "node:path";
import { differencesOf, textsOf, UUID } from "../../tests/fixture/comparison.ts";
import { fill, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import { CONNECTION, FORGE, FORGE_HOME_OPTIONS, VAULT } from "../test/home.ts";
import { TestPackage } from "../test/package.ts";
import type { TestSpaceOptions } from "../test/space.ts";
import { fixtureBuild, ids, TestSpace } from "../test/index.ts";
import { Archive } from "./archive.ts";
import { SpaceManifest } from "./manifest.ts";

/** A space of the same account beside the fixture's. */
const OTHER_SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000f2");

/** The options of a space that serves the journal beside the forge. */
const JOURNAL_OPTIONS: TestSpaceOptions = {
    ...FORGE_HOME_OPTIONS,
    ...TestPackage.options([VAULT, CONNECTION, FORGE, JOURNAL_PACKAGE]),
};

/** Open a space with an empty bucket and an empty Git storage. */
async function openSpace(
    space: Identifier<"space"> = ids.space,
    options: TestSpaceOptions = FORGE_HOME_OPTIONS,
) {
    // declare both resources, which the space provisions
    const fixture = await TestSpace.open({ ...options, id: space });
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
 * Rows that stay in their space are left out, as a file has none.
 * Two values belong to the place and are left out too: the position in the log of each database,
 * and the row of the space's scope, whose ancestors are those its database knew at the recording.
 */
async function pagesOf(store: Pick<ContentStore, "read">, digest: Digest) {
    const { database, resources } = await SpaceManifest.read(store, digest);
    const rowsOf = async (snapshot: Digest) => {
        const { tables } = await SnapshotManifest.read(store, snapshot);

        return Object.fromEntries(
            Object.entries(tables).flatMap(([name, { state, pages }]) =>
                state.snapshot === "space"
                    ? []
                    : [[name, { state, rows: pages.map((page) => page.rows) }] as const],
            ),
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

/** List a space's objects that a word finds, as its owner. */
async function foundOf(fixture: TestSpace, text: string): Promise<readonly string[]> {
    const store = await fixture.store();
    const caller = AccessContext.of(
        Caller.of(fixture.owner.subject),
        fixture.environment.clock.now(),
    );
    const { hits } = await store.search(caller, fixture.id, text, { limit: 10 });

    return hits.map((hit) => hit.reference.id);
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

/** Read the rows and the content of a space's snapshot. */
async function contentOf(fixture: TestSpace) {
    const space = await fixture.space;
    const { database, resources } = await SpaceManifest.read(space.blobs, await space.snapshot());
    const contents = await Promise.all(
        resources.map(async ({ resource, name, snapshot }) => {
            if (resource.type === object.bucket.name) {
                const { catalogue, blobs } = await BucketManifest.read(space.blobs, snapshot);

                return {
                    name,
                    blobs,
                    rows: [
                        ...(await textsOf(space.blobs, catalogue, fixture.environment)).values(),
                    ].flat(),
                };
            }
            const repositories = await StorageSnapshot.read(space.blobs, snapshot);

            return {
                name,
                repositories: await Promise.all(
                    Object.entries(repositories).map(async ([repository, digest]) => [
                        repository,
                        await RepositorySnapshot.read(space.blobs, digest),
                    ]),
                ),
            };
        }),
    );

    return { rows: await textsOf(space.blobs, database, fixture.environment), contents };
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

/** Read the entries of the restores of a space. */
async function entriesOf({ database }: TestSpace) {
    const rows = await database.select().from(object.backup.table);

    return rows.flatMap(({ status, before }) => (before === null ? [] : [{ status, before }]));
}

/** Read the backup of a space that was not made before a restore. */
async function backupOf(fixture: TestSpace) {
    const rows = await fixture.database.select().from(object.backup.table);

    return nth(
        rows.filter((row) => row.before === null),
        0,
    );
}

/** Follow a space's tags on its owner's device. */
async function followTags(fixture: TestSpace) {
    // open a device replica of the space
    const environment = fixture.simulation.environment("device");
    const local = await TestDatabase.create(DeviceReplica.tables({ tag }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, fixture.id, { tag });
    const client = await DeviceReplica.open({
        environment,
        database: local.database,
        objects: { tag },
        scope: fixture.id,
        caller: fixture.owner.subject,
        remote: fixture.as(fixture.owner.subject).connect(objectPackage, { scope: fixture.id }),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await client.$close();
    });

    // follow every tag by name
    const tags = client.tag.findMany({ orderBy: { name: "asc" } }).subscribe();
    await tags.ready;

    return tags;
}

/** Export a space with a file in its bucket, answering the bytes of the export. */
async function exportOf(source: Awaited<ReturnType<typeof openSpace>>): Promise<Uint8Array[]> {
    // take a backup, then write its file
    const { fixture, bucket } = source;
    await bucket.put("notes/a.txt", "first");
    const { id } = await backupsOf(fixture).create({
        spaceId: fixture.id,
        title: "Before the trip",
    });
    await fixture.simulation.idle();
    await backupsOf(fixture).export({ spaceId: fixture.id, id });
    await fixture.simulation.idle();

    // read the bytes of its parts
    const { file } = await backupOf(fixture);
    const { blobs } = await fixture.space;

    return await Promise.all(present(file, "the file").parts.map((part) => blobs.bytes(part)));
}

/** Send a file to a space and read it as a backup. */
async function importTo(
    fixture: TestSpace,
    bytes: readonly Uint8Array[],
): Promise<Identifier<"backup">> {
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

    return schema.identifier("backup").parse(id);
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
    const { createdAt, snapshot, blobs } = exporter;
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
        },
        entries: await entriesOf(target.fixture),
        content: await (await target.bucket.get("notes/a.txt"))?.text(),
    }).toEqual({
        exporter: {
            title: "Before the trip",
            status: "ready",
            failure: null,
            file: `space-${day}.destack`,
            isRetained: true,
        },
        importer: { status: "restored", failure: null, file: null },
        entries: [{ status: "ready", before: { method: "restore", target: id } }],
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
        earlier: 401,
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

test("restore into a space with a suspended app", async () => {
    // import a space with an app that is suspended in the other one
    const source = await openSpace();
    const build = await fixtureBuild(ids.package, "2026.9.0", source.fixture.environment.crypto);
    await source.fixture.install(build);
    const bytes = await exportOf(source);
    const { fixture, bucket } = await openSpace(OTHER_SPACE);
    const app = await fixture.install(build);
    const installations = fixture
        .as(fixture.owner.subject)
        .client(installationPackage).installation;
    await installations.update({ scope: OTHER_SPACE, id: app, status: "suspended" });
    const id = await importTo(fixture, bytes);
    await backupsOf(fixture).restore({ spaceId: OTHER_SPACE, id });
    await fixture.simulation.idle();

    // leave it suspended, with the content restored
    const { status, failure } = await backupOf(fixture);
    expect({
        status,
        failure,
        app: (await installations.get({ scope: OTHER_SPACE, id: app })).status,
        file: await (await bucket.get("notes/a.txt"))?.text(),
    }).toEqual({ status: "restored", failure: null, app: "suspended", file: "first" });
});

test("say which app a restore waits for", async () => {
    // import a space with an app that does not run on the other machine
    const source = await openSpace();
    const { crypto } = source.fixture.environment;
    const engines = { destack: ">=2026.9.0" };
    const build = await fixtureBuild(ids.package, "2026.12.2", crypto, "@example/notes", engines);
    await source.fixture.install(build);
    const bytes = await exportOf(source);
    const { fixture, bucket } = await openSpace(OTHER_SPACE, {
        ...FORGE_HOME_OPTIONS,
        destack: "2026.1.0",
    });
    await fixture.publish(build);
    const id = await importTo(fixture, bytes);
    await backupsOf(fixture).restore({ spaceId: OTHER_SPACE, id });
    await fixture.simulation.idle();

    // write nothing while it waits, with the reason
    const { status, failure } = await backupOf(fixture);
    expect({
        status,
        failure: [failure?.reason, failure?.message],
        file: await bucket.get("notes/a.txt"),
    }).toEqual({
        status: "installing",
        failure: [
            "RELEASE_UNAVAILABLE",
            "installation 'notes' is unavailable: release '2026.12.2' does not run on Destack '2026.1.0'",
        ],
        file: null,
    });
});

test("restore again after a failure halfway", async () => {
    // put a file where the space's repository goes
    const source = await openSpace();
    await source.storage.create("site");
    const bytes = await exportOf(source);
    const target = await openSpace(OTHER_SPACE);
    const id = await importTo(target.fixture, bytes);
    const { files } = target.fixture.environment;
    const blocking = `${target.storage.directory}/site.git`;
    await files.writeFile(blocking, new Uint8Array());
    await backupsOf(target.fixture).restore({ spaceId: OTHER_SPACE, id });
    await target.fixture.simulation.idle();
    const { status } = await backupOf(target.fixture);

    // make room, and restore again as the person
    await files.remove(blocking);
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
    const blocking = `${storage.directory}/site.git`;
    await files.writeFile(blocking, new Uint8Array());
    await backupsOf(fixture).restore({ spaceId: OTHER_SPACE, id });
    await fixture.simulation.idle();
    const before = [await (await bucket.get("notes/a.txt"))?.text(), await rolesOf(fixture)];

    // stop the machine with the step still recorded as running, as a crash leaves it
    await files.remove(blocking);
    await fixture.stop();
    await fixture.database.transaction(async (transaction) => {
        const { table } = object.backup;
        const [row] = await transaction.select().from(table).where(eq(table.id, id));
        const failed = present(row, "the backup");
        await transaction
            .update(table)
            .set({ status: "restoring", failure: null })
            .where(eq(table.id, id));
        await transaction.insert(table).values({
            ...failed,
            id: Identifier.create("backup", fixture.environment),
            status: "waiting",
            failure: null,
            before: { method: "restore", target: id },
        });
    });
    await fixture.restart({});
    await fixture.simulation.idle();

    // read the same content, once
    const { id: bucketId } = nth(await fixture.database.select().from(object.bucket.table), 0);
    const reopened = await (await fixture.buckets()).open({ bucketId });
    const { status, failure } = await backupOf(fixture);
    expect(before).toEqual(["first", 8]);
    expect({
        status,
        failure,
        entries: await entriesOf(fixture),
        repositories: await storage.list(),
        after: [await (await reopened.get("notes/a.txt"))?.text(), await rolesOf(fixture)],
    }).toEqual({
        status: "restored",
        failure: null,
        entries: [{ status: "ready", before: { method: "restore", target: id } }],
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

test("take a backup after one that failed or was deleted", async () => {
    // refuse a second copy while one is pending, but read a file
    const source = await openSpace();
    const bytes = await exportOf(source);
    const { fixture, storage } = await openSpace(OTHER_SPACE);
    const backups = backupsOf(fixture);
    const pending = await backups.create({ spaceId: OTHER_SPACE });
    const secondId = Identifier.create("backup", fixture.environment);
    const second = await refusal(backups.create({ spaceId: OTHER_SPACE, id: secondId }));
    const imported = await importTo(fixture, bytes);
    await backups.delete({ spaceId: OTHER_SPACE, id: pending.id });

    // fail a copy at repositories nothing can read
    await fixture.environment.files.remove(storage.directory, { recursive: true, force: true });
    await fixture.environment.files.writeFile(storage.directory, new Uint8Array());
    const broken = await backups.create({ spaceId: OTHER_SPACE });
    await fixture.simulation.idle();

    // take another once they are back
    await fixture.environment.files.remove(storage.directory);
    await fixture.environment.files.mkdir(storage.directory);
    const next = await backups.create({ spaceId: OTHER_SPACE });
    await fixture.simulation.idle();
    const rows = await fixture.database.select().from(object.backup.table);
    expect({
        second,
        statuses: Object.fromEntries(rows.map(({ id, status }) => [id, status])),
    }).toEqual({
        second: [
            "PRECONDITION_FAILED",
            "RESTORE_BLOCKED",
            `cannot take backup '${secondId}': backup '${pending.id}' is 'pending'`,
        ],
        statuses: { [imported]: "ready", [broken.id]: "failed", [next.id]: "ready" },
    });
    fixture.takeRefusals();
});

test("stop a restore by deleting its backup", async () => {
    // delete the backup before its apps serve
    const source = await openSpace();
    const bytes = await exportOf(source);
    const { fixture, bucket } = await openSpace(OTHER_SPACE);
    const id = await importTo(fixture, bytes);
    await backupsOf(fixture).restore({ spaceId: OTHER_SPACE, id });
    await backupsOf(fixture).delete({ spaceId: OTHER_SPACE, id });
    await fixture.simulation.idle();

    // leave neither an entry nor content
    expect({
        backups: await fixture.database.select().from(object.backup.table),
        file: await bucket.get("notes/a.txt"),
    }).toEqual({ backups: [], file: null });
});

test("refuse a file with apps this universe has no release of", async () => {
    // export a space with an app that nobody published where the other space is
    const source = await openSpace();
    const { crypto } = source.fixture.environment;
    const ledger = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000bb");
    const build = await fixtureBuild(ledger, "2026.9.0", crypto, "@example/ledger");
    await source.fixture.install(build);
    const { fixture } = await openSpace(OTHER_SPACE);
    await importTo(fixture, await exportOf(source));

    // name it before the space changes
    const { status, failure } = await backupOf(fixture);
    expect([status, failure?.reason, failure?.message]).toEqual([
        "failed",
        "RELEASE_UNAVAILABLE",
        "release of 'ledger' is unavailable: publish it first",
    ]);
    fixture.takeRefusals();
});

test("restore while a copy is pending, and refuse to delete it halfway", async () => {
    // restore beside a copy, and delete the entry
    const source = await openSpace();
    const bytes = await exportOf(source);
    const { fixture } = await openSpace(OTHER_SPACE);
    const id = await importTo(fixture, bytes);
    const backups = backupsOf(fixture);
    await backups.create({ spaceId: OTHER_SPACE });
    await backups.restore({ spaceId: OTHER_SPACE, id });
    const { table } = object.backup;
    const rows = await fixture.database.select().from(table);
    const entry = present(
        rows.find((row) => row.before !== null),
        "the entry",
    );
    const waiting = await refusal(backups.delete({ spaceId: OTHER_SPACE, id: entry.id }));

    // end the restore, and delete the backup as if it still wrote, without its entry
    const statusOf = async () =>
        (await fixture.database.select().from(table).where(eq(table.id, id)))[0]?.status;
    await fixture.simulation.idle();
    const ended = await statusOf();
    await fixture.database.transaction(async (transaction) => {
        await transaction.update(table).set({ status: "restoring" }).where(eq(table.id, id));
    });
    const writing = await refusal(backups.delete({ spaceId: OTHER_SPACE, id }));
    fixture.telemetry.take();
    expect({ waiting, writing, ended }).toEqual({
        waiting: [
            "PRECONDITION_FAILED",
            "RESTORE_BLOCKED",
            `cannot delete backup '${entry.id}': delete backup '${id}' to stop its restore`,
        ],
        writing: [
            "PRECONDITION_FAILED",
            "RESTORE_BLOCKED",
            `cannot delete backup '${id}': it is 'restoring'`,
        ],
        ended: "restored",
    });
});

test("give a home's whole content to another space", async () => {
    // fill a home with two apps, a person's rows, files and a repository with a commit
    const home = Account.home(ids.account);
    const source = await openSpace(home, JOURNAL_OPTIONS);
    const { fixture } = source;
    const { environment } = fixture;
    const ledger = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000bb");
    const builds = [
        await fixtureBuild(ids.package, "2026.9.0", environment.crypto),
        await fixtureBuild(ledger, "2026.9.0", environment.crypto, "@example/ledger"),
    ];
    for (const build of builds) {
        await fixture.install(build);
    }
    const now = environment.clock.now();
    const person = fixture.owner.subject;
    const tags = ["Urgent", "Later"].map((name) => ({
        id: tag.generateId(environment),
        scope: home,
        name,
        createdByPackageId: person.packageId,
        createdByType: person.type,
        createdByScope: person.scope,
        createdById: person.id,
        createdAt: now,
        updatedAt: now,
    }));
    await fixture.database.transaction(async (transaction) => {
        await transaction.insert(tag.table).values(tags);
    });
    await source.bucket.put(`notes/${nth(tags, 0).id}.txt`, "first");
    await source.bucket.put("large.bin", "0123456789".repeat(100_000));
    await source.storage.create("site");
    const path = join(source.storage.directory, "site.git");
    const git = async (...words: string[]) => {
        const { stdout } = await environment.process.run([
            "git",
            "-C",
            path,
            "-c",
            "user.name=A",
            "-c",
            "user.email=a@example.com",
            ...words,
        ]);

        return new TextDecoder().decode(stdout).trim();
    };
    const tree = await git("hash-object", "-w", "-t", "tree", "/dev/null");
    await git("update-ref", "refs/heads/main", await git("commit-tree", tree, "-m", "first"));

    // write an object of each type
    await fixture.install(JOURNAL_PACKAGE.build);
    await fill(fixture);
    await fixture.simulation.idle();

    // import its file into another space of the same person
    const bytes = await exportOf(source);
    const target = await openSpace(OTHER_SPACE, {
        ...JOURNAL_OPTIONS,
        world: fixture,
        owner: fixture.owner,
        account: ids.account,
        name: "copy",
    });
    await target.fixture.simulation.sleep(60 * 60_000);
    const id = await importTo(target.fixture, bytes);
    const followed = await followTags(target.fixture);
    await backupsOf(target.fixture).restore({ spaceId: OTHER_SPACE, id });
    await target.fixture.simulation.idle();

    // compare every row and all content
    const before = await contentOf(source.fixture);
    const after = await contentOf(target.fixture);
    const { differences, pairs } = differencesOf(before.rows, after.rows);
    const urgent = nth(tags, 0).id.replaceAll(UUID, (uuid) => pairs.get(uuid) ?? uuid);
    const expected: unknown = JSON.parse(
        JSON.stringify(before.contents).replaceAll(UUID, (uuid) => pairs.get(uuid) ?? uuid),
    );
    expect({
        status: (await backupOf(target.fixture)).status,
        differences,
        empty: [...before.rows].flatMap(([name, rows]) => (rows.length === 0 ? [name] : [])),
        makers: await target.fixture.database
            .select({ name: tag.table.name, person: tag.table.createdById })
            .from(tag.table)
            .orderBy(tag.table.name),
        found: await foundOf(target.fixture, "Urgent"),
        logged: await target.fixture.database.all(
            sql`SELECT key FROM __destack_log WHERE kind = 'change' AND "table" = ${tag.table[TABLE].sqlName}`,
        ),
        contents: after.contents,
        reports: [...fixture.takeRefusals(), ...target.fixture.takeRefusals()],
    }).toEqual({
        status: "restored",
        differences: [
            // the relationships that the installations declare, the events and the vault are the space's own
            "destack__access__relationship: 3 lost, 3 new, changed ''",
            "destack__event__segment: 1 lost, 1 new, changed ''",
            // the space replays the calls of a branch
            "destack__object__branch: 0 lost, 0 new, changed 'built, revision, updatedAt, updatedById, updatedByType'",
            "destack__object__branch_change: 2 lost, 2 new, changed ''",
            // the value of a secret stays in its space
            "destack__vault__secret: 0 lost, 0 new, changed 'currentVersion, parentId'",
            "destack__vault__vault: 1 lost, 1 new, changed ''",
            "destack__vault__version: 1 lost, 0 new, changed ''",
        ],
        empty: [
            // the keys of people in events, which stay in their space
            "destack__event__person_key",
            // the platform's schedule, which only a compile service has
            "destack__installation__compile_trigger",
            // drafts, which belong to a person's scope
            "destack__object__draft",
            // the index of long texts, which triggers fill
            "destack__object__text_chunk_run_entry",
        ],
        found: [urgent],
        // readers list the restored rows, as the log has none
        logged: [],
        makers: [
            { name: "Later", person: person.id },
            { name: "Travel", person: person.id },
            { name: "Urgent", person: person.id },
        ],
        contents: expected,
        reports: [],
    });

    // write a tag, which search and a device following since before the restore both read
    const tagged = await target.fixture
        .as(target.fixture.owner.subject)
        .client(objectPackage)
        .tag.create({ scope: OTHER_SPACE, name: "Fresh" });
    await target.fixture.simulation.until(async () => (await followed.read()).length === 4, 5000);
    expect({
        found: await foundOf(target.fixture, "Fresh"),
        followed: (await followed.read()).map((row) => row.name),
    }).toEqual({ found: [tagged.id], followed: ["Fresh", "Later", "Travel", "Urgent"] });
});
