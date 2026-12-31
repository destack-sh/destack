import { buildManifest } from "@destack/build/table";
import { blobTable, eq, inArray, ne, TABLE } from "@destack/db";
import { DatabaseHandle, RowReference } from "@destack/db/database";
import * as object from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { t } from "@destack/locale";
import { approval, grantRequest, revision } from "@destack/object";
import objectPackage from "@destack/object/package";
import { Identifier, nth, present } from "@destack/schema";
import settingPackage from "@destack/setting/package";
import { expect, test } from "@destack/test";
import { openSpace } from "../../tests/fixture/content.ts";
import { fill, journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import { SpaceDifference } from "./difference.ts";
import { SpaceSnapshot } from "./snapshot.ts";

/** The tables without an owner whose rows only change with an object or an app. */
const FOLLOWING = [
    "destack__build__attachment",
    "destack__build__manifest",
    "destack__build__output",
    "destack__build__reference",
    "destack__build__root",
    "destack__object__counter",
    "destack__object__merge_change",
    "destack__sync__scope",
];

test("compare each kind of change", async () => {
    // back up a space with a note, a role, a tag, a layout, a property and a setting
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await fill(fixture);
    const owner = fixture.as(fixture.owner.subject).stepUp();
    const { backup } = owner.client(installationPackage);
    const { note } = owner.client(journal);
    const { layout, property, role, tag } = owner.client(objectPackage);
    const { setting } = settingPackage.objects;
    const scope = spaceId;
    const plans = nth(await note.findMany({ scope, where: { title: "Trips" } }), 0);
    const travel = nth(await tag.findMany({ scope }), 0);
    const editor = nth(await role.findMany({ scope, where: { name: "Editor", scope } }), 0);
    const of = journal.objects.note.typeReference;
    const board = await layout.create({
        scope,
        of,
        name: "board",
        title: t`Board`,
        layout: { display: { kind: "list" } },
    });
    const place = await property.create({
        scope,
        of,
        key: "place",
        name: "Place",
        field: [{ builder: "string", arguments: [] }],
    });
    const { id } = await backup.create({ spaceId });
    await fixture.simulation.idle();

    // change one at a time, compare it, and restore it
    const changes = {
        text: async () =>
            await note.replace({
                scope,
                id: plans.id,
                field: "body",
                text: [{ text: "Pack nothing" }],
                run: "later",
            }),
        permission: async () => await role.update({ scope, id: editor.id, permissions: [] }),
        tag: async () => await tag.update({ scope, id: travel.id, name: "Journeys" }),
        layout: async () => await layout.update({ scope, id: board.id, title: t`Plans` }),
        property: async () => await property.update({ scope, id: place.id, name: "City" }),
        setting: async () =>
            await fixture.database.transaction(async (transaction) => {
                await transaction.update(setting.table).set({ value: { note: "none" } });
            }),
    };
    const compared: Record<string, unknown> = {};
    for (const [name, change] of Object.entries(changes)) {
        await change();
        await fixture.simulation.idle();
        const { changes: types, other } = await backup.compare({ spaceId, id });
        await backup.restore({ spaceId, id });
        await fixture.simulation.idle();
        const after = await backup.compare({ spaceId, id });
        compared[name] = {
            types: types.map(({ packageId: _package, objects: _, ...each }) => each),
            other,
            after: [after.changes, after.other],
        };
    }
    const none = { added: 0, changed: 0, deleted: 0 };
    const one = { ...none, changed: 1, trashed: 0 };
    const after = [[], none];
    expect(compared).toEqual({
        text: { types: [{ type: "note", ...one }], other: none, after },
        permission: {
            types: [{ type: "role", ...one }],
            other: none,
            after,
        },
        tag: { types: [{ type: "tag", ...one }], other: none, after },
        layout: { types: [{ type: "layout", ...one }], other: none, after },
        property: { types: [{ type: "property", ...one }], other: none, after },
        setting: { types: [], other: none, after },
    });
});

test("list the titles of changed objects", async () => {
    // write a diary of the owner and one of another person before a backup
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    const owner = fixture.as(fixture.owner.subject).stepUp();
    const { backup } = owner.client(installationPackage);
    const { diary, note } = owner.client(journal);
    const { table } = journal.objects.diary;
    const stranger = Identifier.create("user", fixture.environment);
    const write = async (own: string, other: string) => {
        await diary.create({ spaceId, title: own, secret: "one" });
        const { id } = await diary.create({ spaceId, title: other, secret: "two" });
        await fixture.database.transaction(async (transaction) => {
            await transaction.update(table).set({ ownerId: stranger }).where(eq(table.id, id));
        });

        return id;
    };
    await write("Own", "Private");
    const given = await write("Shared", "Former");
    const plans = await note.create({ scope: spaceId, title: "Plans", body: [] });
    const { id } = await backup.create({ spaceId });
    await fixture.simulation.idle();

    // give one diary to the owner, delete the others, write two, and change the notes
    await fixture.database.transaction(async (transaction) => {
        await transaction.delete(table).where(ne(table.id, given));
        const ownerId = fixture.owner.subject.id;
        await transaction.update(table).set({ ownerId, title: "Given" }).where(eq(table.id, given));
    });
    await write("Later", "Secret");
    await note.update({ scope: spaceId, id: plans.id, title: "Trips" });
    const text = [{ text: "Pack the tent" }];
    await note.replace({ scope: spaceId, id: plans.id, field: "body", text, run: "later" });
    await note.create({ scope: spaceId, title: "New", body: [] });
    await fixture.simulation.idle();

    // count every object, and list the titles that the owner reads
    const { changes } = await backup.compare({ spaceId, id });
    const listed = changes.map(({ type, added, changed, trashed, deleted, objects }) => ({
        type,
        counts: [added, changed, trashed, deleted],
        titles: objects.map(({ kind, title }) => `${kind} ${title}`).toSorted(),
    }));
    expect(listed).toEqual([
        {
            type: "diary",
            counts: [3, 1, 0, 2],
            titles: ["added Own", "added Shared", "deleted Later"],
        },
        { type: "note", counts: [0, 1, 1, 0], titles: ["changed Trips", "deleted New"] },
    ]);

    // list what changes in the note, and who changed it
    const edited = changes[1]?.objects.find((each) => each.edit !== null);
    expect([edited?.edit, edited?.author]).toEqual([
        {
            edition: journal.objects.note.edition,
            fields: { title: { before: "Trips", after: "Plans" } },
            texts: ["body"],
            others: 0,
        },
        fixture.owner.subject,
    ]);

    // store the counts alone
    const rows = await fixture.database.select().from(object.backup.table);
    const stored = JSON.stringify(rows);
    expect(
        ["Own", "Later", "Plans", "Trips", "New"].filter((title) => stored.includes(title)),
    ).toEqual([]);
});

test("leave grant requests as they are", async () => {
    // request two grants, and approve the first before a backup
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    const owner = fixture.as(fixture.owner.subject).stepUp();
    const { backup } = owner.client(installationPackage);
    const { note } = owner.client(journal);
    const access = owner.client(objectPackage);
    const scope = spaceId;
    const permission = journal.objects.note.permission("read");
    const request = async () =>
        await access.grantRequest.create({
            scope,
            delegate: fixture.owner.subject,
            permissions: [{ permission, scope }],
            reason: t`Read the notes`,
        });
    const approvalOf = async (id: string) =>
        nth(await access.approval.findMany({ scope, where: { parent: { id } } }), 0).id;
    const first = await request();
    await request();
    await fixture.simulation.idle();
    await access.approval.approve({ scope, id: await approvalOf(first.id) });
    const { id } = await backup.create({ spaceId });
    await fixture.simulation.idle();

    // reject the first, request a third, and write a note
    await access.approval.reject({ scope, id: await approvalOf(first.id) });
    await request();
    await note.create({ scope, title: "New", body: [] });
    await fixture.simulation.idle();
    const read = async () => ({
        requests: await fixture.database.select().from(grantRequest.table),
        approvals: await fixture.database.select().from(approval.table),
    });
    const before = await read();
    expect(before.approvals.map(({ state }) => state).toSorted()).toEqual([
        "rejected",
        "requested",
        "requested",
    ]);

    // restore the backup, which changes the note alone
    const { changes } = await backup.compare({ spaceId, id });
    await backup.restore({ spaceId, id });
    await fixture.simulation.idle();
    expect([changes.map(({ type }) => type), await read()]).toEqual([["note"], before]);
});

test("undo the restore of a text", async () => {
    // back up a note, and change its text alone
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    const owner = fixture.as(fixture.owner.subject).stepUp();
    const { backup } = owner.client(installationPackage);
    const { note } = owner.client(journal);
    const scope = spaceId;
    const body = [{ text: "Pack the tent" }];
    const { id: noteId } = await note.create({ scope, title: "Plans", body });
    const { id } = await backup.create({ spaceId });
    await fixture.simulation.sleep(3_600_000);
    const later = [{ text: "Pack nothing" }];
    await note.replace({ scope, id: noteId, field: "body", text: later, run: "later" });
    await fixture.simulation.idle();

    // read the text and the revisions, before and after a restore and its undo
    const read = async () => {
        await fixture.simulation.idle();
        const { table } = revision;
        const rows = await fixture.database
            .select({ kind: table.kind, texts: table.texts })
            .from(table)
            .where(eq(table.parentId, noteId))
            .orderBy(table.createdAt);

        return { body: (await note.get({ scope, id: noteId })).body, revisions: rows };
    };
    const states = [await read()];
    await backup.restore({ spaceId, id });
    states.push(await read());
    const { table } = object.backup;
    const [copy] = await fixture.database.select().from(table).where(eq(table.undoesId, id));
    await backup.restore({ spaceId, id: present(copy, "the copy").id });
    states.push(await read());
    const texts = ["body"];
    const revisions = ["create", "update", "restore", "restore"].map((kind) => ({ kind, texts }));
    expect(states).toEqual([
        { body: later, revisions: revisions.slice(0, 2) },
        { body, revisions: revisions.slice(0, 3) },
        { body: later, revisions },
    ]);
});

test("skip builds without their files", async () => {
    // copy a space with a build, and one whose files are deleted later
    const { fixture } = await openSpace();
    const space = await fixture.space;
    const [retained, deleted] = await Promise.all(
        ["present", "deleted"].map(async (name) => await space.blobs.writeJson({ name })),
    );
    const rows = [retained, deleted].map((digest) => ({
        digest: present(digest, "the build"),
        size: 1,
        isComplete: false,
        layer: null,
    }));
    const written = rows.map(({ digest }) => digest);
    const isWritten = inArray(buildManifest.digest, written);
    await fixture.database.transaction(async (transaction) => {
        await transaction.insert(buildManifest).values(rows);
    });
    const { digest: wanted } = await SpaceSnapshot.create(space);
    await fixture.database.transaction(async (transaction) => {
        await transaction.delete(buildManifest).where(isWritten);
        await transaction.delete(blobTable).where(eq(blobTable.digest, nth(rows, 1).digest));
    });

    // restore the build whose files are there
    const { digest: base } = await SpaceSnapshot.create(space);
    const { subject: caller } = fixture.owner;
    const time = fixture.environment.clock.now();
    const restore = { undone: null, caller, time };
    const compared = await SpaceDifference.of(space, {
        base: { digest: base, store: space.blobs },
        wanted: { digest: wanted, store: space.blobs },
        selection: null,
        restore,
    });
    const difference = await compared.database([buildManifest]);
    await fixture.database.transaction((transaction) => difference.write(transaction), {
        constraints: "deferred",
    });
    const restored = await fixture.database.select().from(buildManifest).where(isWritten);
    expect(restored).toEqual(rows.slice(0, 1));
});

test("know the owner of each table", async () => {
    // list the tables that a restore writes and whose rows are no object's
    const { fixture } = await openSpace();
    await fixture.install(JOURNAL_PACKAGE.build);
    await fixture.simulation.idle();
    const { blobs, database } = await fixture.space;
    const { digest } = await SpaceSnapshot.create(await fixture.space);
    const { types } = await SpaceSnapshot.read(blobs, digest);
    const tables = await DatabaseHandle.applied(database);
    const states = await DatabaseHandle.states(database);
    const references = [...RowReference.foreignKeys(states), ...RowReference.dependents(states)];
    const owned = new Set(
        references
            .filter(({ table, onDelete }) => onDelete === "cascade" && table in types)
            .map(({ source }) => source),
    );
    const names = tables.flatMap((table) => {
        const { sqlName, restore } = table[TABLE];
        const isWritten = restore !== "none" && restore !== "history";

        return isWritten && !(sqlName in types) && !owned.has(sqlName) ? [sqlName] : [];
    });
    expect(names.toSorted()).toEqual(FOLLOWING);
});
