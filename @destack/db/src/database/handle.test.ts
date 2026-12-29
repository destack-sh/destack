import { Digest, present, schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test, testOn } from "@destack/test";
import { TEST_SCOPE, TestDatabase } from "../test/database.ts";
import { MemoryBlobStorage, MemoryContentStore } from "@destack/resource";
import { BlobStore } from "../blob/store.ts";
import { BLOB_TABLES } from "../blob/table.ts";
import {
    DatabaseError,
    defineTable,
    eq,
    inArray,
    ne,
    integer,
    sql,
    TABLE,
    Table,
    text,
    unique,
    uniqueIndex,
} from "../index.ts";
import { blob, blobMap, blobs, json } from "../table/column.ts";
import { index } from "../table/constraint.ts";
import { playlist } from "../multikey/test/fixture.ts";
import { declareState } from "../migration/state.ts";
import { DatabaseHandle } from "./handle.ts";
import { SnapshotManifest, SnapshotPage } from "./page.ts";
import { testSimulation } from "@destack/test/world";

/** Attachments with a title and the digest of their file. */
const attachment = defineTable("attachment", {
    /** The attachment's identifier. */
    id: text("id").primaryKey(),
    /** The space with the attachment. */
    scope: text("scope").notNull(),
    /** The attachment's title. */
    title: text("title").notNull(),
    /** The digest of the file's bytes. */
    file: text("file").notNull(),
});

/** Leases of attachments, which end with their host. */
const attachmentLease = defineTable(
    "attachment_lease",
    {
        /** The leased attachment. */
        id: text("id").primaryKey(),
    },
    { snapshot: "none" },
);

/** Keys of attachments, which stay in their space. */
const attachmentKey = defineTable(
    "attachment_key",
    {
        /** The attachment with the key. */
        id: text("id").primaryKey(),
    },
    { snapshot: "space" },
);

/** A step of the plan SQLite explains. */
const Plan = schema.looseObject({
    /** What the step reads, and by which index. */
    detail: schema.string(),
});

/** The digest of the file most attachments share. */
const SHARED = "a".repeat(64);

/** Repeat a digit as a digest. */
function digestOf(digit: string): Digest {
    return Digest.parse(digit.repeat(64));
}

/** Open two migrated SQLite databases of attachments, closed after the test. */
async function openPair() {
    const environment = testSimulation().environment("test");
    const [source, target] = await Promise.all([
        TestDatabase.create([attachment], { environment, isMigrated: true }),
        TestDatabase.create([attachment], { environment, isMigrated: true }),
    ]);
    onTestFinished(async () => {
        await Promise.all([source.close(), target.close()]);
    });

    return [source, target] as const;
}

/** Read the digests of a snapshot's pages. */
async function pagesOf(store: MemoryContentStore, snapshot: Digest): Promise<string[]> {
    const { tables } = await SnapshotManifest.read(store, snapshot);

    return Object.values(tables).flatMap(({ pages }) => pages.map((page) => page.blob));
}

test("snapshot and restore rows", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const [source, target] = await openPair();
    const store = new MemoryContentStore(world.crypto);
    await source.database
        .insert(attachment)
        .values({ id: "a", scope: "space", title: "notes", file: SHARED });

    // snapshot it with its title wrapped, and restore it unwrapped
    const digest = await DatabaseHandle.snapshot(source, store, {
        rewrite: async (_table, row) => ({
            ...row,
            title: `wrapped ${schema.string().parse(row["title"])}`,
        }),
    });
    await DatabaseHandle.restore(target, digest, store, {
        rewrite: async (_table, row) => ({
            ...row,
            title: schema.string().parse(row["title"]).replace("wrapped ", ""),
        }),
    });

    // restore the same rows in the target, in the same pages again
    expect([
        await target.database.select().from(attachment),
        await pagesOf(store, await DatabaseHandle.snapshot(source, store)),
    ]).toEqual([
        [{ id: "a", scope: "space", title: "notes", file: SHARED }],
        await pagesOf(store, await DatabaseHandle.snapshot(target, store)),
    ]);
});

testOn("sqlite")("read the pages of a space along the key", async () => {
    // index attachments by their space and title, as a list of them reads
    const environment = testSimulation().environment("test");
    const listed = defineTable(
        "attachment",
        {
            id: text("id").primaryKey(),
            scope: text("scope").notNull(),
            title: text("title").notNull(),
        },
        { constraints: (table) => [index("attachment_title").on(table.scope, table.title)] },
    );
    const opened = await TestDatabase.create([listed], { environment, isMigrated: true });
    onTestFinished(() => opened.close());
    const { database } = opened;

    // explain the read of the rows after one
    const select = SnapshotPage.select(database, listed, {
        where: inArray(listed.scope, ["space"]),
        after: { id: "a", scope: "space", title: "notes" },
    });
    const plan = await database.all(sql`EXPLAIN QUERY PLAN ${select.getSQL()}`);

    // seek in the key's index without a sort
    expect(plan.map((row) => Plan.parse(row).detail)).toEqual([
        "SEARCH destack__db__attachment USING INDEX sqlite_autoindex_destack__db__attachment_1 (id>?)",
    ]);
});

test("store the pages a store lacks in one pack", async () => {
    // count the blobs of each pack a store writes
    const environment = testSimulation().environment("test");
    const opened = await TestDatabase.create([attachment, ...BLOB_TABLES], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const storage = new MemoryBlobStorage(environment.crypto);
    const packs: number[] = [];
    const write = storage.write.bind(storage);
    storage.write = (bodies, lockedUntil) => {
        packs.push(bodies.length);

        return write(bodies, lockedUntil);
    };
    const store = new BlobStore({ storage, database, environment });
    const handle = { database, tables: [attachment] };
    const row = { scope: "space", title: "notes", file: SHARED };
    await database
        .insert(attachment)
        .values(Array.from({ length: 1000 }, (_, id) => ({ ...row, id: String(id) })));

    // snapshot the rows, again without a change, and again with one row changed
    const taken: { readonly pages: number; readonly packs: number[] }[] = [];
    const take = async () => {
        const snapshot = await DatabaseHandle.snapshot(handle, store);
        const { tables } = await SnapshotManifest.read(store, snapshot);
        const { pages } = present(tables[attachment[TABLE].sqlName], "the table");
        taken.push({ pages: pages.length, packs: packs.splice(0) });
    };
    await take();
    await take();
    await database.update(attachment).set({ title: "plan" }).where(eq(attachment.id, "500"));
    await take();

    // write the pages in one pack, then the changed page alone, each beside the manifest
    expect(taken).toEqual([
        { pages: 9, packs: [9, 1] },
        { pages: 9, packs: [1] },
        { pages: 9, packs: [1, 1] },
    ]);
});

test("leave out the rows of a table without snapshots", async () => {
    // store an attachment and its lease
    const environment = testSimulation().environment("test");
    const tables = [attachment, attachmentLease];
    const storage = await TestDatabase.create(tables, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const store = new MemoryContentStore(environment.crypto);
    const row = { id: "a", scope: "space", title: "notes", file: SHARED };
    await database.insert(attachment).values(row);
    await database.insert(attachmentLease).values({ id: "a" });

    // snapshot the tables as declared and as their applied states describe them
    const digest = await DatabaseHandle.snapshot({ database, tables }, store);
    const described = declareState(tables, database.dialect).map((state) => Table.describe(state));
    const again = await DatabaseHandle.snapshot({ database, tables: described }, store);

    // restore the attachment and leave the lease as it is
    await database.delete(attachment);
    await DatabaseHandle.restore({ database, tables }, digest, store);
    expect({
        tables: Object.keys((await SnapshotManifest.read(store, digest)).tables),
        isSame: (await pagesOf(store, digest)).join() === (await pagesOf(store, again)).join(),
        attachments: await database.select().from(attachment),
        leases: await database.select().from(attachmentLease),
    }).toEqual({
        tables: [attachment[TABLE].sqlName],
        isSame: true,
        attachments: [row],
        leases: [{ id: "a" }],
    });
});

test("refuse rows that reference a table without snapshots", async () => {
    // reference a lease from a table with snapshots
    const environment = testSimulation().environment("test");
    const referencing = defineTable("attachment_note", {
        id: text("id").primaryKey(),
        lease: text("lease").references(() => attachmentLease.id),
    });
    const storage = await TestDatabase.create([attachmentLease], { environment });
    onTestFinished(() => storage.close());

    // refuse it when the database applies both
    const tables = [attachmentLease, referencing];
    expect(await refusal(storage.database.migrate(tables, { scope: TEST_SCOPE }))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "MIGRATION_BROKEN",
        `table '${referencing[TABLE].sqlName}' is invalid: references '${attachmentLease[TABLE].sqlName}', which snapshots leave out`,
    ]);
});

test("leave rows that stay in their space as they are", async () => {
    // store an attachment and its key
    const environment = testSimulation().environment("test");
    const tables = [attachment, attachmentKey];
    const storage = await TestDatabase.create(tables, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const store = new MemoryContentStore(environment.crypto);
    const row = { id: "a", scope: "space", title: "notes", file: SHARED };
    await database.insert(attachment).values(row);
    await database.insert(attachmentKey).values({ id: "a" });

    // take the key out of a snapshot, as a file does
    const digest = await DatabaseHandle.snapshot({ database, tables }, store);
    const { position, tables: all } = await SnapshotManifest.read(store, digest);
    const { [attachmentKey[TABLE].sqlName]: _key, ...included } = all;
    const file = await SnapshotManifest.write(store, { position, tables: included });

    // restore the attachment beside a newer key, then both from the whole snapshot
    await database.delete(attachment);
    await database.insert(attachmentKey).values({ id: "b" });
    const read = async () => ({
        attachments: await database.select().from(attachment),
        keys: await database.select().from(attachmentKey).orderBy(attachmentKey.id),
    });
    await DatabaseHandle.restore({ database, tables }, file, store);
    const beside = await read();
    await DatabaseHandle.restore({ database, tables }, digest, store);
    expect({ beside, whole: await read() }).toEqual({
        beside: { attachments: [row], keys: [{ id: "a" }, { id: "b" }] },
        whole: { attachments: [row], keys: [{ id: "a" }] },
    });
});

test("refuse a required reference to rows that stay in their space", async () => {
    // reference a key from two tables, one of them without need
    const environment = testSimulation().environment("test");
    const optional = defineTable("attachment_note", {
        id: text("id").primaryKey(),
        key: text("key").references(() => attachmentKey.id),
    });
    const required = defineTable("attachment_seal", {
        id: text("id").primaryKey(),
        key: text("key")
            .notNull()
            .references(() => attachmentKey.id),
    });
    const storage = await TestDatabase.create([attachmentKey], { environment });
    onTestFinished(() => storage.close());

    // apply the optional one, and refuse the other
    const { database } = storage;
    await database.migrate([attachmentKey, optional], { scope: TEST_SCOPE });
    const refused = database.migrate([attachmentKey, optional, required], { scope: TEST_SCOPE });
    expect(await refusal(refused)).toEqual([
        "INTERNAL_SERVER_ERROR",
        "MIGRATION_BROKEN",
        `table '${required[TABLE].sqlName}' is invalid: references '${attachmentKey[TABLE].sqlName}', which snapshots leave out`,
    ]);
});

test("restore changed pages only", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store 6001 attachments
    const [source, target] = await openPair();
    const store = new MemoryContentStore(world.crypto);
    const rows = Array.from({ length: 6001 }, (_, position) => ({
        id: `a${String(position).padStart(4, "0")}`,
        scope: "space",
        title: `attachment ${position}`,
        file: SHARED,
    }));
    for (let start = 0; start < rows.length; start += 500) {
        await source.database.insert(attachment).values(rows.slice(start, start + 500));
    }

    // restore a first snapshot, then edit, insert and delete one attachment each
    const base = await DatabaseHandle.snapshot(source, store);
    await DatabaseHandle.restore(target, base, store);
    await source.database
        .update(attachment)
        .set({ title: "renamed" })
        .where(eq(attachment.id, "a1500"));
    await source.database
        .insert(attachment)
        .values({ id: "a0500x", scope: "space", title: "inserted", file: SHARED });
    await source.database.delete(attachment).where(eq(attachment.id, "a6000"));

    // restore the second snapshot onto the first, reading only the manifests and the changed pages
    const digest = await DatabaseHandle.snapshot(source, store);
    const read: Digest[] = [];
    await DatabaseHandle.restore(
        target,
        digest,
        { read: (object) => (read.push(object), store.read(object)) },
        { base },
    );
    const [before, after] = [await pagesOf(store, base), await pagesOf(store, digest)];
    const left = before.filter((page) => !after.includes(page));
    const arrived = after.filter((page) => !before.includes(page));
    expect({
        rows: await target.database.select().from(attachment).orderBy(attachment.id),
        pages: [before.length, left.length, arrived.length],
        read,
    }).toEqual({
        rows: await source.database.select().from(attachment).orderBy(attachment.id),
        pages: [50, 3, 3],
        read: [digest, base, ...left.flatMap((page, position) => [page, arrived[position]])],
    });
});

/** Projects with a key and tasks. */
const project = defineTable(
    "project",
    {
        /** The project's identifier. */
        id: text("id").primaryKey(),
        /** The project's key, unique among the projects. */
        key: text("key").notNull(),
        /** The project's private note. */
        note: text("note").sensitive(),
    },
    {
        constraints: (table) => [uniqueIndex("project_key").on(table.key)],
        dependents: [
            { from: () => share, key: "objectId", where: {}, onDelete: "cascade" },
            { from: (): Table => comment, key: "parentId", where: {}, onDelete: "cascade" },
        ],
        log: {},
    },
);

/** Tasks numbered in their project. */
const task = defineTable(
    "task",
    {
        /** The task's identifier. */
        id: text("id").primaryKey(),
        /** The task's project. */
        projectId: text("project_id")
            .notNull()
            .references(() => project.id, { onDelete: "cascade" }),
        /** The task's number, unique among the tasks. */
        number: integer("number").notNull(),
    },
    {
        constraints: (table) => [unique("task_number").on(table.number)],
        dependents: [
            { from: () => share, key: "objectId", where: {}, onDelete: "cascade" },
            { from: (): Table => comment, key: "parentId", where: {}, onDelete: "cascade" },
        ],
        log: {},
    },
);

/** Comments on a project, a task or another comment. */
const comment = defineTable(
    "comment",
    {
        /** The comment's identifier. */
        id: text("id").primaryKey(),
        /** The commented object. */
        parentId: text("parent_id").notNull(),
        /** The comment's text. */
        text: text("text").notNull(),
    },
    {
        dependents: [
            { from: (): Table => comment, key: "parentId", where: {}, onDelete: "cascade" },
        ],
        log: {},
    },
);

/** Shares of an object, which no snapshot has. */
const share = defineTable("share", {
    /** The share's identifier. */
    id: text("id").primaryKey(),
    /** The shared object. */
    objectId: text("object_id").notNull(),
});

/** The tables a snapshot has. */
const OBJECTS = [project, task, comment] as const;

/** The rows of a small workspace. */
const WORKSPACE = {
    project: [
        { id: "p1", key: "ONE", note: "first" },
        { id: "p2", key: "TWO", note: null },
        { id: "p3", key: "THREE", note: null },
    ],
    task: [
        { id: "t1", projectId: "p1", number: 1 },
        { id: "t2", projectId: "p1", number: 2 },
        { id: "t3", projectId: "p2", number: 3 },
    ],
    comment: [
        { id: "c1", parentId: "t1", text: "thread" },
        { id: "c2", parentId: "c1", text: "answer" },
        { id: "c3", parentId: "p1", text: "on the project" },
    ],
    share: [
        { id: "s1", objectId: "p1" },
        { id: "s2", objectId: "t3" },
    ],
};

/** Open a workspace with its rows, its snapshot in a store, and the verbs a test uses. */
async function openWorkspace(rows: Partial<typeof WORKSPACE> = {}) {
    // create the workspace
    const environment = testSimulation().environment("test");
    const opened = await TestDatabase.create([...OBJECTS, share], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const seeded = { ...WORKSPACE, ...rows };
    await database.transaction(async (transaction) => {
        await transaction.insert(project).values(seeded.project);
        await transaction.insert(task).values(seeded.task);
        await transaction.insert(comment).values(seeded.comment);
    });
    if (seeded.share.length > 0) {
        await database.transaction(async (transaction) => {
            await transaction.insert(share).values(seeded.share);
        });
    }

    // read every table in key order
    const read = async () => ({
        project: await database.select().from(project).orderBy(project.id),
        task: await database.select().from(task).orderBy(task.id),
        comment: await database.select().from(comment).orderBy(comment.id),
        share: await database.select().from(share).orderBy(share.id),
    });

    // snapshot the objects without the shares
    const store = new MemoryContentStore(environment.crypto);
    const handle = { database, tables: OBJECTS };
    const digest = await DatabaseHandle.snapshot(handle, store);

    return { environment, database, store, handle, digest, before: await read(), read };
}

test("restore changed, deleted, new and moved objects in place", async () => {
    // change a project, delete a task, and move its comment to a new project's task
    const { database, store, handle, digest, before, read } = await openWorkspace();
    await database.transaction(async (transaction) => {
        await transaction.update(project).set({ note: "changed" }).where(eq(project.id, "p1"));
        await transaction.insert(project).values({ id: "p4", key: "FOUR", note: null });
        await transaction.insert(task).values({ id: "t4", projectId: "p4", number: 4 });
        await transaction.update(comment).set({ parentId: "t4" }).where(eq(comment.id, "c1"));
        await transaction.insert(comment).values({ id: "c4", parentId: "t4", text: "new" });
        await transaction.insert(share).values({ id: "s4", objectId: "t4" });
        await transaction.delete(task).where(eq(task.id, "t2"));
    });

    // restore every row, the shares of the new task gone with it
    await DatabaseHandle.restore(handle, digest, store);
    expect(await read()).toEqual(before);
});

test("restore a deleted object with its children and without its shares", async () => {
    const { database, store, handle, digest, before, read } = await openWorkspace();
    await database.transaction(async (transaction) => {
        await transaction.delete(project).where(eq(project.id, "p1"));
    });
    await DatabaseHandle.restore(handle, digest, store);

    expect(await read()).toEqual({
        ...before,
        share: before.share.filter((row) => row.id !== "s1"),
    });
});

test("delete rows of a table the base lacks", async () => {
    // add a task after a base of the projects alone
    const { database, store, handle, digest, before, read } = await openWorkspace();
    const base = await DatabaseHandle.snapshot({ database, tables: [project] }, store);
    await database.transaction(async (transaction) => {
        await transaction.insert(task).values({ id: "t4", projectId: "p2", number: 4 });
    });
    await DatabaseHandle.restore(handle, digest, store, { base });

    expect(await read()).toEqual(before);
});

test("write nothing where nothing differs", async () => {
    const { database, store, handle, digest } = await openWorkspace();
    const position = await database.log.position();
    await DatabaseHandle.restore(handle, digest, store);

    expect(await database.log.position()).toEqual(position);
});

test("restore a renamed project whose key a new project took", async () => {
    const { database, store, handle, digest, before, read } = await openWorkspace();
    await database.transaction(async (transaction) => {
        await transaction.update(project).set({ key: "RENAMED" }).where(eq(project.id, "p1"));
        await transaction.insert(project).values({ id: "p4", key: "ONE", note: null });
    });
    await DatabaseHandle.restore(handle, digest, store);

    expect(await read()).toEqual(before);
});

test("restore swapped keys and a circle of three numbers", async () => {
    // swap two keys and turn three numbers, each through a free value
    const { database, store, handle, digest, before, read } = await openWorkspace({ share: [] });
    for (const [id, key] of [
        ["p1", "FREE"],
        ["p2", "ONE"],
        ["p1", "TWO"],
    ] as const) {
        await database.transaction(async (transaction) => {
            await transaction.update(project).set({ key }).where(eq(project.id, id));
        });
    }
    for (const [id, number] of [
        ["t1", 9],
        ["t3", 1],
        ["t2", 3],
        ["t1", 2],
    ] as const) {
        await database.transaction(async (transaction) => {
            await transaction.update(task).set({ number }).where(eq(task.id, id));
        });
    }

    // restore them with the children their deletions took
    await DatabaseHandle.restore(handle, digest, store);
    expect(await read()).toEqual(before);
});

test("restore a task that waits for its number while its present project goes", async () => {
    // move a task into a new project, whose other task takes its number
    const { database, store, handle, digest, before, read } = await openWorkspace();
    await database.transaction(async (transaction) => {
        await transaction.insert(project).values({ id: "p4", key: "FOUR", note: null });
        await transaction.update(task).set({ projectId: "p4", number: 9 }).where(eq(task.id, "t1"));
        await transaction.insert(task).values({ id: "t4", projectId: "p4", number: 1 });
    });
    await DatabaseHandle.restore(handle, digest, store);

    expect(await read()).toEqual(before);
});

test("refuse to delete a returning row that a share depends on", async () => {
    // swap the keys of two shared projects
    const { database, store, handle, digest, read } = await openWorkspace({
        share: [
            { id: "s1", objectId: "p1" },
            { id: "s2", objectId: "p2" },
        ],
    });
    await database.transaction(async (transaction) => {
        await transaction.update(project).set({ key: "FREE" }).where(eq(project.id, "p1"));
        await transaction.update(project).set({ key: "ONE" }).where(eq(project.id, "p2"));
        await transaction.update(project).set({ key: "TWO" }).where(eq(project.id, "p1"));
        await transaction.insert(project).values({ id: "p4", key: "FOUR", note: null });
    });

    // refuse the restore with the share, leaving every row as it was
    const current = await read();
    const [projects, shares] = [project, share].map((table) => table[TABLE].sqlName);
    expect([await refusal(DatabaseHandle.restore(handle, digest, store)), await read()]).toEqual([
        [
            "PRECONDITION_FAILED",
            "REFERENCE_BLOCKED",
            `cannot restore table '${projects}': deleting its row takes '["${shares}","s1"]', which the restore does not cover`,
        ],
        current,
    ]);
});

test("copy encrypted values as stored", async () => {
    // read the stored note, and the project's page as a cipherless reader decodes it
    const { database, store, digest, environment } = await openWorkspace();
    const { tables } = await SnapshotManifest.read(store, digest);
    const { state, pages } = present(tables[project[TABLE].sqlName], "the project's table");
    const [page] = pages;
    const rows = await SnapshotPage.read(
        store,
        present(page, "the page"),
        Table.describe(state),
        environment,
    );
    const stored = await database.all(sql`SELECT id, note FROM ${project} ORDER BY id`);

    expect(rows.map(({ id, note }) => ({ id, note }))).toEqual(stored);
});

/** Notes as first released. */
const noteOne = defineTable(
    "note",
    {
        /** The note's identifier. */
        id: text("id").primaryKey(),
        /** The note's title. */
        title: text("title").notNull(),
    },
    { log: {} },
);

/** Notes of the next release, whose title is renamed and which have a rank. */
const noteTwo = defineTable(
    "note",
    {
        /** The note's identifier. */
        id: text("id").primaryKey(),
        /** The note's name. */
        name: text("name").notNull(),
        /** The note's rank. */
        rank: integer("rank").notNull().default(0),
    },
    {
        log: {},
        moved: { columns: { name: "title" } },
        constraints: (table) => [index("note_rank").on(table.rank)],
    },
);

/** Pages of a note, alike in both releases. */
const pageOf = (note: typeof noteOne | typeof noteTwo) =>
    defineTable(
        "page",
        {
            /** The page's identifier. */
            id: text("id").primaryKey(),
            /** The page's note. */
            noteId: text("note_id")
                .notNull()
                .references(() => note.id, { onDelete: "cascade" }),
        },
        { log: {} },
    );

/** Open an empty database that a test migrates itself. */
async function openEmpty() {
    const environment = testSimulation().environment("test");
    const opened = await TestDatabase.create([], { environment });
    onTestFinished(() => opened.close());

    return opened;
}

/** Open notes of the first release with their snapshot, then migrate and edit them. */
async function openUpdated() {
    // snapshot the first release
    const { database } = await openEmpty();
    const one = [noteOne, pageOf(noteOne)] as const;
    const two = [noteTwo, pageOf(noteTwo)] as const;
    await database.migrate(one, { scope: "test" });
    await database.transaction(async (transaction) => {
        await transaction.insert(noteOne).values([
            { id: "n1", title: "First" },
            { id: "n2", title: "Second" },
        ]);
        await transaction.insert(one[1]).values({ id: "g1", noteId: "n1" });
    });
    const store = new MemoryContentStore(database.state.environment.crypto);
    const digest = await DatabaseHandle.snapshot({ database, tables: one }, store);

    // update the notes, then edit them
    await database.migrate(two, { scope: "test" });
    await database.transaction(async (transaction) => {
        await transaction
            .update(noteTwo)
            .set({ name: "Renamed", rank: 4 })
            .where(eq(noteTwo.id, "n1"));
        await transaction.delete(noteTwo).where(eq(noteTwo.id, "n2"));
        await transaction.insert(noteTwo).values({ id: "n3", name: "Third", rank: 1 });
    });

    return { database, store, digest, one, two };
}

test("refuse and replace tables of another release", async () => {
    // refuse the first release's rows in the second one's tables
    const { database, store, digest, one, two } = await openUpdated();
    const current = await database.select().from(noteTwo).orderBy(noteTwo.id);
    const refused = await refusal(DatabaseHandle.restore({ database, tables: two }, digest, store));
    const after = await database.select().from(noteTwo).orderBy(noteTwo.id);

    // replace the tables, then write and migrate as the first release does
    await DatabaseHandle.restore({ database, tables: two }, digest, store, { isReplacing: true });
    const replaced = await database.select().from(noteOne).orderBy(noteOne.id);
    const pages = await database.select().from(one[1]);
    const plan = await database.migrate(one, { scope: "test" });
    const position = await database.log.position();
    await database.transaction(async (transaction) => {
        await transaction.insert(noteOne).values({ id: "n4", title: "Fourth" });
    });
    const { changes } = await database.log.read({ tables: [noteOne], after: position.sequence });

    expect({ refused, after, replaced, pages, steps: plan.steps, logged: changes.length }).toEqual({
        refused: [
            "INTERNAL_SERVER_ERROR",
            "MIGRATION_BROKEN",
            `cannot restore table '${noteOne[TABLE].sqlName}': its state is not the snapshot's`,
        ],
        after: current,
        replaced: [
            { id: "n1", title: "First" },
            { id: "n2", title: "Second" },
        ],
        pages: [{ id: "g1", noteId: "n1" }],
        steps: [],
        logged: 1,
    });
});

test("restore an older release's rows into the present tables", async () => {
    // restore the first release into an empty database, migrate it and snapshot it again
    const { database, store, digest, two } = await openUpdated();
    const beside = await openEmpty();
    await beside.database.migrate([], { scope: "test" });
    await DatabaseHandle.restore({ database: beside.database, tables: [] }, digest, store, {
        isReplacing: true,
    });
    await beside.database.migrate(two, { scope: "test" });
    const converted = await DatabaseHandle.snapshot(
        { database: beside.database, tables: two },
        store,
    );

    // restore the converted rows in place
    await DatabaseHandle.restore({ database, tables: two }, converted, store);
    expect([
        await database.select().from(noteTwo).orderBy(noteTwo.id),
        await database.select().from(two[1]),
    ]).toEqual([
        [
            { id: "n1", name: "First", rank: 0 },
            { id: "n2", name: "Second", rank: 0 },
        ],
        [{ id: "g1", noteId: "n1" }],
    ]);
});

test("commit writes while a snapshot reads its moment", async () => {
    // write a task once the snapshot reads its first row
    const { database, handle, environment } = await openWorkspace();
    const store = new MemoryContentStore(environment.crypto);
    let writing: Promise<void> | undefined;
    const digest = await DatabaseHandle.snapshot(handle, store, {
        rewrite: async (_table, row) => {
            writing ??= database.transaction(async (transaction) => {
                await transaction.insert(task).values({ id: "t9", projectId: "p1", number: 9 });
            });
            await writing;

            return row;
        },
    });

    // find the write in the table and outside the snapshot
    const { tables } = await SnapshotManifest.read(store, digest);
    const { state, pages } = present(tables[task[TABLE].sqlName], "the task's table");
    const rows = await Promise.all(
        pages.map((page) => SnapshotPage.read(store, page, Table.describe(state), environment)),
    );
    expect([
        (await database.select().from(task).orderBy(task.id)).map((row) => row.id),
        rows.flat().map((row) => row["id"]),
    ]).toEqual([
        ["t1", "t2", "t3", "t9"],
        ["t1", "t2", "t3"],
    ]);
});

test("retain the tables and their log when replacing them fails", async () => {
    // fail at the first page, once the tables are replaced
    const { database, store, digest, two } = await openUpdated();
    const current = await database.select().from(noteTwo).orderBy(noteTwo.id);
    const refused = await refusal(
        DatabaseHandle.restore(
            { database, tables: two },
            digest,
            {
                read: (page) => {
                    if (page !== digest) {
                        throw DatabaseError.of("DATABASE_BROKEN", "the page is gone");
                    }

                    return store.read(page);
                },
            },
            { isReplacing: true },
        ),
    );

    // write as before, logged once
    const { sequence } = await database.log.position();
    await database.transaction(async (transaction) => {
        await transaction.update(noteTwo).set({ rank: 7 }).where(eq(noteTwo.id, "n1"));
    });
    const { changes } = await database.log.read({ tables: [noteTwo], after: sequence });
    expect({
        refused,
        rows: await database.select().from(noteTwo).orderBy(noteTwo.id),
        logged: changes.length,
    }).toEqual({
        refused: ["INTERNAL_SERVER_ERROR", "DATABASE_BROKEN", "the page is gone"],
        rows: current.map((row) => (row.id === "n1" ? { ...row, rank: 7 } : row)),
        logged: 1,
    });
});

test("restore the rows whose entries triggers fill", async () => {
    // index two playlists, then change one and delete the other
    const { database } = await openEmpty();
    await database.migrate([playlist], { scope: "test" });
    const [entries] = playlist[TABLE].multikeyIndexes.map((each) => each.describe().entryTable);
    await database.insert(playlist).values([
        { id: "a", tracks: [{ title: "One" }, { title: "Two" }] },
        { id: "b", tracks: [{ title: "Three" }] },
    ]);
    const read = async () => ({
        playlists: await database.select().from(playlist).orderBy(playlist.id),
        entries: (
            await database.all(sql`SELECT * FROM ${sql.relation(present(entries, "the entries"))}`)
        )
            .map((row) => JSON.stringify(row))
            .toSorted(),
    });
    const before = await read();
    const store = new MemoryContentStore(database.state.environment.crypto);
    const handle = {
        database,
        tables: DatabaseHandle.tables([declareState([playlist], database.dialect)]),
    };
    const digest = await DatabaseHandle.snapshot(handle, store);
    await database.update(playlist).set({ tracks: [] }).where(eq(playlist.id, "a"));
    await database.delete(playlist).where(eq(playlist.id, "b"));

    // restore both with their entries
    await DatabaseHandle.restore(handle, digest, store);
    expect(await read()).toEqual(before);
});

/** Notes of the next release that delete the remarks on them. */
const sharedNote = defineTable(
    "note",
    {
        /** The note's identifier. */
        id: text("id").primaryKey(),
        /** The note's title. */
        title: text("title").notNull(),
        /** The note's rank. */
        rank: integer("rank").notNull().default(0),
    },
    {
        dependents: [{ from: () => share, key: "objectId", where: {}, onDelete: "cascade" }],
        log: {},
    },
);

test("replace a table with the shares of new rows gone", async () => {
    // snapshot the first release, then share an earlier and a new note of the next one
    const { database } = await openEmpty();
    await database.migrate([noteOne, share], { scope: "test" });
    await database.transaction(async (transaction) => {
        await transaction.insert(noteOne).values({ id: "n1", title: "First" });
    });
    const store = new MemoryContentStore(database.state.environment.crypto);
    const digest = await DatabaseHandle.snapshot({ database, tables: [noteOne] }, store);
    await database.migrate([sharedNote, share], { scope: "test" });
    await database.transaction(async (transaction) => {
        await transaction.insert(sharedNote).values({ id: "n2", title: "Second" });
    });
    await database.insert(share).values([
        { id: "s1", objectId: "n1" },
        { id: "s2", objectId: "n2" },
    ]);

    // leave the share of the earlier note alone
    const handle = { database, tables: [sharedNote] };
    await DatabaseHandle.restore(handle, digest, store, { isReplacing: true });
    expect([await database.select().from(noteOne), await database.select().from(share)]).toEqual([
        [{ id: "n1", title: "First" }],
        [{ id: "s1", objectId: "n1" }],
    ]);
});

test("restore the chosen rows alone", async () => {
    // change two projects, number a task again, and delete one task of each
    const { database, store, handle, digest, before, read } = await openWorkspace();
    await database.transaction(async (transaction) => {
        await transaction.update(project).set({ note: "changed" }).where(eq(project.id, "p1"));
        await transaction.update(project).set({ note: "changed" }).where(eq(project.id, "p2"));
        await transaction.update(comment).set({ text: "changed" }).where(eq(comment.id, "c3"));
        await transaction.delete(task).where(eq(task.id, "t2"));
        await transaction.delete(task).where(eq(task.id, "t3"));
        await transaction.insert(task).values({ id: "t4", projectId: "p2", number: 4 });
    });

    // restore a project with its tasks, leaving the comments and the other project
    const chosen = new Set(["p1", "t1", "t2"]);
    await DatabaseHandle.restore(handle, digest, store, {
        filter: (_table, row) => chosen.has(schema.string().parse(row["id"])),
    });
    expect(await read()).toEqual({
        project: before.project.map((row) => (row.id === "p2" ? { ...row, note: "changed" } : row)),
        task: [
            ...before.task.filter((row) => row.id !== "t3"),
            { id: "t4", projectId: "p2", number: 4 },
        ],
        comment: before.comment.map((row) => (row.id === "c3" ? { ...row, text: "changed" } : row)),
        share: before.share.filter((row) => row.id !== "s2"),
    });
});

test("refuse to delete a row nobody chose", async () => {
    // comment on a new task, then choose the task without its comment
    const { database, store, handle, digest, read } = await openWorkspace();
    await database.transaction(async (transaction) => {
        await transaction.insert(task).values({ id: "t4", projectId: "p1", number: 4 });
        await transaction.insert(comment).values({ id: "c4", parentId: "t4", text: "new" });
    });

    // refuse the restore with the comment, leaving every row as it was
    const current = await read();
    const [tasks, comments] = [task, comment].map((table) => table[TABLE].sqlName);
    expect([
        await refusal(
            DatabaseHandle.restore(handle, digest, store, {
                filter: (_table, row) => row["id"] === "t4",
            }),
        ),
        await read(),
    ]).toEqual([
        [
            "PRECONDITION_FAILED",
            "REFERENCE_BLOCKED",
            `cannot restore table '${tasks}': deleting its row takes '["${comments}","c4"]', which the restore does not cover`,
        ],
        current,
    ]);
});

test("copy the rows of a condition", async () => {
    // snapshot one project of three
    const { database, store, digest, environment } = await openWorkspace();
    const chosen = await DatabaseHandle.snapshot({ database, tables: [project] }, store, {
        where: () => eq(project.id, "p2"),
    });
    const read = async (snapshot: Digest) => {
        const { tables } = await SnapshotManifest.read(store, snapshot);
        const { state, pages } = present(tables[project[TABLE].sqlName], "the project's table");
        const rows = await Promise.all(
            pages.map((page) => SnapshotPage.read(store, page, Table.describe(state), environment)),
        );

        return rows.flat().map((row) => row["id"]);
    };

    expect([await read(chosen), await read(digest)]).toEqual([["p2"], ["p1", "p2", "p3"]]);
});

testOn("postgresql")("restore a SQLite snapshot into PostgreSQL", async () => {
    // snapshot a workspace in SQLite
    const environment = testSimulation().environment("test");
    const [source, target] = await Promise.all(
        (["sqlite", "postgresql"] as const).map((dialect) =>
            TestDatabase.create([...OBJECTS, share], { environment, isMigrated: true, dialect }),
        ),
    );
    const [from, to] = [present(source, "the source"), present(target, "the target")];
    onTestFinished(() => Promise.all([from.close(), to.close()]).then(() => undefined));
    await from.database.transaction(async (transaction) => {
        await transaction
            .insert(project)
            .values(WORKSPACE.project.map((row) => ({ ...row, note: null })));
        await transaction.insert(task).values(WORKSPACE.task);
        await transaction.insert(comment).values(WORKSPACE.comment);
    });
    const store = new MemoryContentStore(environment.crypto);
    const digest = await DatabaseHandle.snapshot(
        { database: from.database, tables: OBJECTS },
        store,
    );

    // restore the same rows, refusing to replace tables from the other dialect
    await DatabaseHandle.restore({ database: to.database, tables: OBJECTS }, digest, store);
    expect([
        await to.database.select().from(project).orderBy(project.id),
        await to.database.select().from(task).orderBy(task.id),
        await to.database.select().from(comment).orderBy(comment.id),
    ]).toEqual([
        WORKSPACE.project.map((row) => ({ ...row, note: null })),
        WORKSPACE.task,
        WORKSPACE.comment,
    ]);
});

test("refuse to restore a table the snapshot lacks", async () => {
    // restore the shares beside the objects
    const { database, store, digest, before, read } = await openWorkspace();
    const refused = await refusal(
        DatabaseHandle.restore({ database, tables: [...OBJECTS, share] }, digest, store),
    );

    expect([refused, await read()]).toEqual([
        [
            "INTERNAL_SERVER_ERROR",
            "MIGRATION_BROKEN",
            `cannot restore table '${share[TABLE].sqlName}': the snapshot lacks it`,
        ],
        before,
    ]);
});

test("walk keys in the byte order of both databases", async () => {
    // snapshot text keys around each byte length, and numbers past one digit
    const letter = defineTable("letter", {
        id: text("id").primaryKey(),
        position: integer("position").primaryKey(),
        note: text("note"),
    });
    const environment = testSimulation().environment("test");
    const opened = await TestDatabase.create([letter], { environment, isMigrated: true });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const ids = ["Z", "a", "ab", "\u00e4", "\uffee", "\u{1f600}"];
    const rows = ids.flatMap((id) => [2, 10].map((position) => ({ id, position, note: "first" })));
    await database.transaction(async (transaction) => {
        await transaction.insert(letter).values(rows);
    });
    const store = new MemoryContentStore(environment.crypto);
    const handle = { database, tables: [letter] };
    const digest = await DatabaseHandle.snapshot(handle, store);

    // change, delete and add rows between them
    await database.transaction(async (transaction) => {
        await transaction.update(letter).set({ note: "other" }).where(eq(letter.id, "\u00e4"));
        await transaction.delete(letter).where(eq(letter.id, "\uffee"));
        await transaction.delete(letter).where(eq(letter.position, 10));
        await transaction
            .insert(letter)
            .values(["A", "b", "\u{1f601}"].map((id) => ({ id, position: 9, note: null })));
    });
    await DatabaseHandle.restore(handle, digest, store);

    expect(await database.select().from(letter).orderBy(letter.id, letter.position)).toEqual(rows);
});

/** Build 9000 attachments whose identifiers start with a prefix. */
function attachmentsOf(prefix: string) {
    return Array.from({ length: 9000 }, (_, position) => ({
        id: `${prefix}${String(position).padStart(4, "0")}`,
        scope: "space",
        title: "attachment",
        file: SHARED,
    }));
}

test("restore more rows than a round retains", async () => {
    // snapshot 9000 rows, then replace them by as many others and change one that stays
    const environment = testSimulation().environment("test");
    const opened = await TestDatabase.create([attachment], { environment, isMigrated: true });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const rows = attachmentsOf("b");
    await database.transaction(async (transaction) => {
        await transaction.insert(attachment).values(rows);
    });
    const store = new MemoryContentStore(environment.crypto);
    const handle = { database, tables: [attachment] };
    const digest = await DatabaseHandle.snapshot(handle, store);
    await database.transaction(async (transaction) => {
        await transaction.delete(attachment).where(ne(attachment.id, "b4500"));
        await transaction.update(attachment).set({ title: "changed" });
        await transaction.insert(attachment).values([...attachmentsOf("a"), ...attachmentsOf("c")]);
    });

    // restore them
    await DatabaseHandle.restore(handle, digest, store);
    expect(await database.select().from(attachment).orderBy(attachment.id)).toEqual(rows);
});

test("restore the chosen rows of an older release", async () => {
    // convert the first release's rows in an empty database
    const { database, store, digest, two } = await openUpdated();
    const beside = await openEmpty();
    await beside.database.migrate([], { scope: "test" });
    await DatabaseHandle.restore({ database: beside.database, tables: [] }, digest, store, {
        isReplacing: true,
    });
    await beside.database.migrate(two, { scope: "test" });
    const converted = await DatabaseHandle.snapshot(
        { database: beside.database, tables: two },
        store,
    );

    // restore the deleted note alone
    await DatabaseHandle.restore({ database, tables: two }, converted, store, {
        filter: (_table, row) => row["id"] === "n2",
    });
    expect(await database.select().from(noteTwo).orderBy(noteTwo.id)).toEqual([
        { id: "n1", name: "Renamed", rank: 4 },
        { id: "n2", name: "Second", rank: 0 },
        { id: "n3", name: "Third", rank: 1 },
    ]);
});

test("restore unique values that each moved to the next row", async () => {
    // number 3000 rows, then move every number by one, down through free values
    const place = defineTable("place", {
        id: text("id").primaryKey(),
        position: integer("position").notNull().unique(),
    });
    const environment = testSimulation().environment("test");
    const opened = await TestDatabase.create([place], { environment, isMigrated: true });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const rows = Array.from({ length: 3000 }, (_, position) => ({
        id: String(position).padStart(4, "0"),
        position,
    }));
    await database.insert(place).values(rows);
    const store = new MemoryContentStore(environment.crypto);
    const handle = { database, tables: [place] };
    const digest = await DatabaseHandle.snapshot(handle, store);
    await database.update(place).set({ position: sql`-1 - ${place.position}` });
    await database.update(place).set({ position: sql`-2 - ${place.position}` });

    // restore them
    await DatabaseHandle.restore(handle, digest, store);
    expect(await database.select().from(place).orderBy(place.id)).toEqual(rows);
});

test("list the blobs of a snapshot's rows", async () => {
    // store digests alone, in a list, in a map, at a path and under a condition
    const world = testSimulation().environment("test");
    const album = defineTable("album", {
        id: text("id").primaryKey(),
        cover: blob("cover").notNull(),
        tracks: blobs("tracks").notNull(),
        sizes: blobMap("size_digests").notNull(),
        video: json("video", schema.object({ file: schema.object({ blob: schema.string() }) }), {
            blobs: "file.blob",
        }),
        draft: blob("draft", { while: { id: "a" } }),
    });
    const store = new MemoryContentStore(world.crypto);
    const write = (value: string) => store.write(new Blob([value]).stream());
    const draft = await write("draft");
    const [cover, first, second] = [digestOf("1"), digestOf("2"), digestOf("3")];
    const [small, video, lost] = [digestOf("4"), digestOf("5"), digestOf("6")];
    const opened = await TestDatabase.create([album], { environment: world, isMigrated: true });
    onTestFinished(() => opened.close());
    const row = {
        cover,
        tracks: [first, second],
        sizes: { small },
        video: { file: { blob: video } },
    };
    await opened.database.insert(album).values([
        { ...row, id: "a", draft },
        { ...row, id: "b", video: null, draft: lost },
    ]);

    // list each digest once, without the one let go that the store lacks
    const snapshot = await DatabaseHandle.snapshot(opened, store);
    const listed = await Array.fromAsync(SnapshotManifest.blobs(store, snapshot, world));
    expect(listed.toSorted()).toEqual([cover, first, second, small, video, draft].toSorted());
});
