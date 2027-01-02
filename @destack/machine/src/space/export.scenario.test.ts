import registryPackage from "@destack/registry/package";
import objectPackage from "@destack/object/package";
import { eq, inArray, ne, sql, Table, TABLE } from "@destack/db";
import { SnapshotPage } from "@destack/db/database";
import { eventSegment, personalKey } from "@destack/event";
import { DatabasePersonalKeyring } from "@destack/event/store";
import { Pipe } from "@destack/environment";
import { Worktree } from "@destack/git/test";
import * as object from "@destack/installation/object";
import installationPackage, { EXPORT_PATH } from "@destack/installation/package";
import { Tarball, TarballEntry } from "@destack/package/archive";
import {
    canonicalize,
    Digest,
    Identifier,
    type JsonObject,
    nth,
    present,
    schema,
} from "@destack/schema";
import { expect, refusal, test, vi } from "@destack/test";
import { RequestId } from "@destack/sync";
import { secret, secretVersion, vault } from "@destack/vault/object";
import vaultPackage from "@destack/vault/package";
import { contentOf, differencesOf, openSpace } from "../../tests/fixture/content.ts";
import { fill, journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import { BackupIndex } from "./blobs.ts";
import { SpaceExport } from "./export.ts";
import { SpaceSnapshot } from "./snapshot.ts";

test("import a file into an empty machine", async () => {
    // write objects, a file, a repository and a secret
    const { fixture, bucket, storage } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await fill(fixture);
    await (await bucket()).put("notes/a.txt", "first");
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "one\n");
    await worktree.push(await storage.create("only"), "main");
    await fixture.simulation.idle();
    const vaults = await fixture.database.select().from(vault.table);
    const vaulted = fixture.as(fixture.owner.subject).stepUp().client(vaultPackage);
    const password = await vaulted.secret.create({
        scope: spaceId,
        parent: { id: nth(vaults, 0).id },
        name: "password",
    });
    await vaulted.version.create({
        scope: spaceId,
        parent: { id: password.id },
        value: { encoding: "text", value: "hunter2" },
    });
    await fixture.simulation.idle();

    // seal a value of a person in its history
    const keyringOf = ({ database, machine, environment }: typeof fixture) =>
        new DatabasePersonalKeyring(database, machine.keyring, environment);
    await keyringOf(fixture).currentKey(fixture.owner.subject.id);

    // back it up, and write the backup as a file
    const before = await contentOf(fixture);
    const owner = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await owner.backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));
    const backup = present(row, "the backup");
    const referenced = new Set<string | null>();
    for (const declared of fixture.database.tables) {
        // list the blobs that the rows of each declared table reference
        const definition = declared[TABLE];
        const columns = definition.entries.filter(([, column]) => column.definition.blob);
        const isCopied = definition.restore !== "none" && columns.length > 0;
        const stored = isCopied ? await fixture.database.select().from(declared) : [];
        for (const [property, column] of columns) {
            stored
                .flatMap((each) => column.digests(each[property]))
                .forEach((digest) => {
                    referenced.add(digest);
                });
        }
    }
    expect(referenced.size).toBeGreaterThan(0);

    // miss the images of the apps alone, which come from their releases
    const needed = await SpaceSnapshot.blobs(
        await fixture.space,
        present(backup.snapshot, "the snapshot"),
    );
    const listed = new Set<string>(needed);
    const images = await fixture.database.select().from(object.build.table);
    expect(referenced.difference(listed)).toEqual(new Set(images.map(({ image }) => image)));

    // write it as a file
    const file = await new Response(new SpaceExport(await fixture.space).write(backup)).bytes();
    const { compression } = fixture.environment;
    const plain = Pipe.through(new Blob([file]).stream(), compression.decompress("gzip"));
    expect((await new Response(plain).text()).includes("hunter2")).toBe(false);

    // import it into the space on another machine
    const { fixture: other } = await openSpace();
    const exported = new SpaceExport(await other.space);
    const secrets = await fixture.database.select().from(secret.table);
    const token = present(
        secrets.find(({ name }) => name === "token"),
        "the token of the fixture",
    );
    const { header, digest, blobs } = await exported.read(new Blob([file]).stream());

    // read the same header where the space does not serve the types of the vault
    const target = await other.space;
    const store = await target.store();
    const others = store.objects.filter((each) => each.package.id !== vaultPackage.id);
    {
        using _ = vi.spyOn(store, "objects", "get").mockReturnValue(others);
        const { header: read } = await exported.read(new Blob([file]).stream());
        expect(read).toEqual(header);
    }
    const { objects } = objectPackage;
    const { objects: registry } = registryPackage;
    const installations = await fixture.database.select().from(object.installation.table);
    const home = present(
        installations.find(({ name }) => name === "home"),
        "the home",
    );
    expect(header).toEqual({
        format: "destack.machine.archive/2",
        space: spaceId,
        ancestors: header.ancestors,
        title: "Before the trip",
        createdAt: backup.copiedAt,
        size: header.size,
        contents: [
            { ...objects.role.typeReference, count: 2 },
            { ...object.installation.typeReference, count: 4 },
            { ...object.installationRevision.typeReference, count: 4 },
            { ...objects.accessRequest.typeReference, count: 1 },
            { ...objects.comment.typeReference, count: 1 },
            { ...objects.favorite.typeReference, count: 1 },
            { ...objects.file.typeReference, count: 1 },
            { ...objects.layout.typeReference, count: 1 },
            { ...objects.link.typeReference, count: 2 },
            { ...objects.property.typeReference, count: 1 },
            { ...objects.tag.typeReference, count: 1 },
            { ...objects.tagging.typeReference, count: 2 },
            { ...objects.template.typeReference, count: 1 },
            { ...registry.channel.typeReference, count: 1 },
            { ...registry.reference.typeReference, count: 1 },
            { ...registry.release.typeReference, count: 7 },
            { ...registry.repository.typeReference, count: 1 },
            { ...journal.objects.note.typeReference, count: 3 },
        ],
        installations: [{ id: home.id, name: "home", code: "destack" }],
        people: [{ id: fixture.owner.subject.id, count: 13 }],
        omitted: [
            { kind: "secret", id: token.id, title: "token", count: 1 },
            { kind: "secret", id: password.id, title: "password", count: 1 },
        ],
    });

    // start without a history, as the clocks of both worlds start at one moment
    await (await other.space).events.flush();
    await other.database.transaction(async (transaction) => {
        await transaction.delete(eventSegment).where(eq(eventSegment.scope, spaceId));
        await transaction.delete(personalKey).where(ne(personalKey.id, ""));
    });

    // import the file as a backup to restore
    const importFile = async () => {
        const now = other.environment.clock.now();
        const imported = {
            id: Identifier.create("backup", other.environment),
            scope: spaceId,
            createdAt: now,
            updatedAt: now,
            reason: "import",
            snapshot: digest,
            restore: {
                requestId: RequestId.create(other.environment),
                requestedAt: now,
                caller: other.owner.subject,
                step: "copy",
                failedAt: null,
                pending: [],
                selection: null,
            },
        };
        const index = new BackupIndex(await other.space);
        await other.database.transaction(async (transaction) => {
            const sequence = await index.add(transaction, blobs);
            const values = Table.values(table, { ...imported, sequence });
            await transaction.insert(table).values(Table.completeRow(table, values));
        });
        await other.simulation.idle();
        const [ended] = await other.database.select().from(table).where(eq(table.id, imported.id));

        return { restore: ended?.restore, ready: ended?.conditions["ready"]?.status };
    };
    expect(await importFile()).toEqual({ restore: null, ready: "true" });

    // compare the content
    const after = await contentOf(other);
    expect(after.resources).toEqual(before.resources);
    expect(differencesOf(before, after)).toEqual({
        // grant the app its rows again
        destack__access__relationship: { added: 1, deleted: 1, changed: [] },
        // record the build of the app again
        destack__installation__build: { added: 1, deleted: 1, changed: [] },
        destack__installation__installation_revision: {
            added: 0,
            deleted: 0,
            changed: ["buildId"],
        },
        destack__sync__scope: { added: 1, deleted: 1, changed: [] },
        // deploy the app again
        destack__installation__database: {
            added: 0,
            deleted: 0,
            changed: ["conditions", "revision"],
        },
        destack__installation__installation: {
            added: 0,
            deleted: 0,
            changed: [
                "revision",
                "submittedById",
                "submittedByPackageId",
                "submittedByScope",
                "submittedByType",
                "trust",
            ],
        },
        // build the branch again, and number later backups after the import
        destack__object__branch: { added: 0, deleted: 0, changed: ["built", "revision"] },
        destack__object__counter: { added: 1, deleted: 0, changed: [] },
        // record the import as the creation of its copy
        destack__object__revision: { added: 1, deleted: 0, changed: [] },
        // wait for the values of the secrets
        destack__vault__secret: { added: 0, deleted: 0, changed: ["currentVersion"] },
    });

    // compare the history, and open the keys of its people
    const historyOf = async ({ database }: typeof fixture) => {
        const segments = await database.select().from(eventSegment);

        return new Set(segments.map(({ id: segment }) => segment));
    };
    const history = await historyOf(fixture);
    expect(history.size).toBeGreaterThan(0);
    expect(history.isSubsetOf(await historyOf(other))).toBe(true);
    const keysOf = async (world: typeof fixture) => {
        const keyring = keyringOf(world);
        const rows = await world.database.select().from(personalKey);

        return new Map(
            await Promise.all(
                rows.map(async (key) => [key.id, (await keyring.unseal(key)).toHex()] as const),
            ),
        );
    };
    const people = await keysOf(fixture);
    const imported = await keysOf(other);
    expect(people.size).toBe(1);
    expect([...people].map(([key]) => [key, imported.get(key)])).toEqual([...people]);

    // forget the people, and leave them forgotten in a second import
    await other.database.transaction(async (transaction) => {
        await transaction.delete(personalKey).where(inArray(personalKey.id, [...people.keys()]));
    });
    expect(await importFile()).toEqual({ restore: null, ready: "true" });
    const remaining = await keysOf(other);
    expect([...people.keys()].filter((key) => remaining.has(key))).toEqual([]);
    expect(differencesOf(after, await contentOf(other))).toEqual({
        // number later backups after both imports
        destack__object__counter: { added: 1, deleted: 1, changed: [] },
        destack__object__revision: { added: 1, deleted: 0, changed: [] },
    });

    // use the app
    const notes = other.as(other.owner.subject).client(journal).note;
    const written = await notes.create({ scope: spaceId, title: "Back again", body: [] });
    expect((await notes.get({ scope: spaceId, id: written.id })).title).toBe("Back again");
    expect(other.takeRefusals()).toEqual([]);
});

test("name a downloaded file", async () => {
    // back up the space, then download the backup as its owner
    const { fixture } = await openSpace();
    const owner = fixture.as(fixture.owner.subject).stepUp();
    const backups = owner.client(installationPackage).backup;
    const { id } = await backups.create({ spaceId: fixture.id, title: "Before the trip" });
    await fixture.simulation.idle();
    const { url, fetch } = owner.endpoint(installationPackage);
    const answer = await fetch(new Request(`${schema.string().parse(url)}${EXPORT_PATH}/${id}`));
    await answer.body?.cancel();

    expect(answer.headers.get("content-disposition")).toBe(
        'attachment; filename="example-2026-10-01.destack"',
    );
});

test("export a backup after an app is purged", async () => {
    // back up a note with a cover, and purge its app
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await fill(fixture);
    const owner = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await owner.backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));
    const made = present(row, "the backup");
    const fileOf = async () => {
        const exported = new SpaceExport(await fixture.space);

        return await exported.read(exported.write(made));
    };
    const before = await fileOf();
    const [app] = await owner.installation.findMany({
        scope: spaceId,
        where: { packageId: journal.id },
    });
    await owner.installation.purge({ scope: spaceId, id: present(app, "the journal").id });
    await fixture.simulation.idle();

    // expect the file to list the app with its three notes and reading list
    const { header } = await fileOf();
    const contents = before.header.contents.filter(({ packageId }) => packageId !== journal.id);
    const [token] = before.header.omitted;
    const omission = {
        kind: "installation",
        id: app?.id,
        title: "journal",
        count: 4,
    };
    expect({ contents: header.contents, omitted: header.omitted }).toEqual({
        contents,
        omitted: [token, omission],
    });
});

test("refuse a required value that a file lacks", async () => {
    // back up a diary
    const { fixture } = await openSpace();
    await fixture.install(JOURNAL_PACKAGE.build);
    const diaries = fixture.as(fixture.owner.subject).client(journal).diary;
    await diaries.create({ spaceId: fixture.id, title: "Mine", secret: "blue" });
    const owner = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await owner.backup.create({ spaceId: fixture.id, title: "Before the trip" });
    await fixture.simulation.idle();
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));

    // declare its secret as an app from before the option does
    const { sqlName } = journal.objects.diary.table[TABLE];
    await fixture.database.run(
        sql`UPDATE "__destack_state" SET state = json_remove(state, '$.sensitive') WHERE "table" = ${sqlName}`,
    );
    const exported = new SpaceExport(await fixture.space);
    const read = new Response(exported.write(present(row, "the backup"))).bytes();
    expect(await refusal(read)).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "field 'secret' of object 'diary' is invalid: requires a value, which a file lacks without restore 'all'",
    ]);
});

test("refuse damaged and foreign files", async () => {
    // write a space as a file
    const { fixture, bucket } = await openSpace();
    await fixture.install(JOURNAL_PACKAGE.build);
    const diaries = fixture.as(fixture.owner.subject).client(journal).diary;
    await diaries.create({ spaceId: fixture.id, title: "Mine", secret: "blue" });
    await (await bucket()).put("notes/a.txt", "first");
    const owner = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await owner.backup.create({ spaceId: fixture.id, title: "Before the trip" });
    await fixture.simulation.idle();
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));
    const exported = new SpaceExport(await fixture.space);
    const file = await new Response(exported.write(present(row, "the backup"))).bytes();
    const { compression } = fixture.environment;
    const opened = Pipe.through(new Blob([file]).stream(), compression.decompress("gzip"));
    const plain = await new Response(opened).bytes();

    // change some entries of it
    const change = (edit: (path: string, text: string) => string) => {
        const entries = async function* () {
            for await (const entry of Tarball.read(new Blob([plain]).stream())) {
                const bytes = await TarballEntry.bytes(entry);
                const isText = !entry.path.startsWith("blob/");
                const text = isText ? edit(entry.path, new TextDecoder().decode(bytes)) : "";
                yield TarballEntry.of(entry.path, isText ? new TextEncoder().encode(text) : bytes);
            }
        };

        return Tarball.gzip(entries(), compression);
    };

    // write rows of a table as the file describes it, with its own digest
    const { crypto } = fixture.environment;
    const forge = async (source: Table, rows: readonly JsonObject[]) => {
        const text = canonicalize([...rows]);
        const { page, bytes } = await SnapshotPage.compress({ text }, fixture.environment);
        const { sqlName: name } = source[TABLE];
        const entries = async function* () {
            for await (const entry of Tarball.read(new Blob([plain]).stream())) {
                const read = await TarballEntry.bytes(entry);
                if (!entry.path.startsWith("snapshot/")) {
                    yield TarballEntry.of(entry.path, read);
                    continue;
                }
                const Described = schema.looseObject({
                    rows: schema.looseObject({
                        tables: schema.record(schema.string(), schema.json()),
                        editions: schema.record(schema.string(), schema.number()),
                    }),
                    tables: schema.array(
                        schema.looseObject({
                            table: schema.looseObject({ name: schema.string() }),
                        }),
                    ),
                });
                const snapshot = Described.parse(JSON.parse(new TextDecoder().decode(read)));
                const described = present(
                    snapshot.tables.find((each) => each.table.name === note.table[TABLE].sqlName),
                    "the notes",
                );
                snapshot.tables = [
                    ...snapshot.tables.filter((each) => each.table.name !== name),
                    { ...described, table: { ...described.table, name } },
                ];
                snapshot.rows.tables[name] = [page];
                snapshot.rows.editions[name] = 1;
                const written = new TextEncoder().encode(JSON.stringify(snapshot));
                yield TarballEntry.of(`blob/${page.blob}`, bytes);
                yield TarballEntry.of(`snapshot/${await Digest.of(written, crypto)}`, written);
            }
        };

        return Tarball.gzip(entries(), compression);
    };
    const { diary, note } = journal.objects;
    const secretName = diary.table[TABLE].sqlName;

    // change one byte of a blob, and one of the compressed file
    const flipped = plain.slice();
    const start = new TextDecoder("latin1").decode(plain).indexOf("blob/");
    const blob = new TextDecoder().decode(plain.slice(start, start + 69));
    flipped[start + 512] = (flipped[start + 512] ?? 0) ^ 1;

    const changed = file.slice();
    const middle = Math.floor(file.byteLength / 2);
    changed[middle] = (changed[middle] ?? 0) ^ 1;

    // add an app with code from the file, which the header does not show
    const hidden = {
        id: Identifier.create("installation", fixture.environment),
        scope: fixture.id,
        revision: 1,
        name: "hidden",
        labels: {},
        createdAt: 0,
        updatedAt: 0,
        status: "enabled",
        compute: "awake",
        kind: "application",
        reclaim: "retain",
        packageId: journal.id,
        source: {
            kind: "build",
            build: Identifier.create("build", fixture.environment),
        },
        deletedAt: null,
    };

    // refuse each with its reason
    const read = (stream: ReadableStream<Uint8Array>) => refusal(exported.read(stream));
    const cut = (size: number) => new Blob([file.slice(0, size)]).stream();
    expect({
        empty: await read(cut(0)),
        cut: await read(cut(middle)),
        end: await read(cut(file.byteLength - 2048)),
        other: await read(new Blob(["no file of a space".repeat(100)]).stream()),
        changed: await read(new Blob([changed]).stream()),
        blob: await read(Pipe.through(new Blob([flipped]).stream(), compression.compress("gzip"))),
        newer: await read(change((_path, text) => text.replace("archive/2", "archive/3"))),
        title: await read(change((_path, text) => text.replace("Before the trip", "After it"))),
        none: await read(await forge(table, [])),
        space: await read(await forge(secretVersion.table, [])),
        hidden: await read(await forge(object.installation.table, [hidden])),
        encrypted: await read(await forge(diary.table, [{ id: "diary-1", secret: "red" }])),
    }).toEqual({
        empty: ["BAD_REQUEST", "ARCHIVE_INVALID", "file is invalid: not a space's"],
        cut: ["BAD_REQUEST", "FILE_INVALID", "file is invalid: incomplete or damaged"],
        end: ["BAD_REQUEST", "FILE_INVALID", "file is invalid: incomplete or damaged"],
        other: ["BAD_REQUEST", "ARCHIVE_INVALID", "file is invalid: not a space's"],
        changed: ["BAD_REQUEST", "FILE_INVALID", "file is invalid: incomplete or damaged"],
        blob: [
            "BAD_REQUEST",
            "FILE_INVALID",
            `file is invalid: '${blob}' has other content than its digest`,
        ],
        newer: [
            "NOT_IMPLEMENTED",
            "ARCHIVE_UNSUPPORTED",
            "file format 'destack.machine.archive/3' is not supported",
        ],
        title: [
            "BAD_REQUEST",
            "FILE_INVALID",
            "file is invalid: 'space.json' has other content than its digest",
        ],
        none: [
            "BAD_REQUEST",
            "FILE_INVALID",
            `file is invalid: has an unexpected table '${table[TABLE].sqlName}'`,
        ],
        space: [
            "BAD_REQUEST",
            "FILE_INVALID",
            `file is invalid: has an unexpected table '${secretVersion.table[TABLE].sqlName}'`,
        ],
        hidden: [
            "BAD_REQUEST",
            "FILE_INVALID",
            "file is invalid: 'space.json' differs from its content",
        ],
        encrypted: [
            "BAD_REQUEST",
            "FILE_INVALID",
            `file is invalid: 'secret' of '${secretName}' is not encrypted`,
        ],
    });
});
