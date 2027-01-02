import { MemoryBlobStorage, MemoryContentStore } from "@destack/resource";
import { schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BlobStore } from "../blob/index.ts";
import { BLOB_TABLES } from "../blob/table.ts";
import {
    blob,
    type Column,
    defineTable,
    eq,
    integer,
    json,
    sql,
    TABLE,
    type Table,
    text,
    unique,
    uniqueIndex,
} from "../index.ts";
import { TestDatabase } from "../test/database.ts";
import type { DatabaseConnection } from "./connection.ts";
import { DatabaseDifference } from "./difference.ts";
import { DatabaseHandle } from "./handle.ts";
import { DatabaseSnapshot } from "./snapshot.ts";
import { openTables } from "../test/open.ts";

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

/** Boards, which move to the trash. */
const board = defineTable(
    "board",
    {
        /** The board's identifier. */
        id: text("id").primaryKey(),
        /** When the board moved to the trash. */
        deletedAt: integer("deleted_at"),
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
    const { environment, database } = await openTables([...OBJECTS, share]);
    const seeded = { ...WORKSPACE, ...rows };
    await database.transaction(async (transaction) => {
        if (seeded.project.length > 0) {
            await transaction.insert(project).values(seeded.project);
        }
        if (seeded.task.length > 0) {
            await transaction.insert(task).values(seeded.task);
        }
        if (seeded.comment.length > 0) {
            await transaction.insert(comment).values(seeded.comment);
        }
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

test("restore a present database", async () => {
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
    const position = await database.log.position();
    expect(await read()).toEqual(before);

    // write nothing without a difference
    await DatabaseHandle.restore(handle, digest, store);
    expect(await database.log.position()).toEqual(position);
});

/** What a restore turns back, with the shares before it and those it loses. */
const CHANGES: readonly (readonly [
    string,
    readonly { readonly id: string; readonly objectId: string }[],
    readonly string[],
    (transaction: DatabaseConnection) => Promise<unknown>,
])[] = [
    [
        "a deleted project with its children",
        WORKSPACE.share,
        ["s1"],
        (transaction) => transaction.delete(project).where(eq(project.id, "p1")).execute(),
    ],
    [
        "a key that another project took",
        WORKSPACE.share,
        [],
        async (transaction) => {
            await transaction.update(project).set({ key: "RENAMED" }).where(eq(project.id, "p1"));
            await transaction.insert(project).values({ id: "p4", key: "ONE", note: null });
        },
    ],
    [
        "swapped keys of shared projects",
        [
            { id: "s1", objectId: "p1" },
            { id: "s2", objectId: "p2" },
        ],
        [],
        async (transaction) => {
            await transaction.update(project).set({ key: "FREE" }).where(eq(project.id, "p1"));
            await transaction.update(project).set({ key: "ONE" }).where(eq(project.id, "p2"));
            await transaction.update(project).set({ key: "TWO" }).where(eq(project.id, "p1"));
        },
    ],
    [
        "turned numbers",
        [],
        [],
        async (transaction) => {
            for (const [id, number] of [
                ["t1", 9],
                ["t3", 1],
                ["t2", 3],
                ["t1", 2],
            ] as const) {
                await transaction.update(task).set({ number }).where(eq(task.id, id));
            }
        },
    ],
    [
        "a number taken in the project that a task left",
        WORKSPACE.share,
        [],
        async (transaction) => {
            await transaction.insert(project).values({ id: "p4", key: "FOUR", note: null });
            await transaction
                .update(task)
                .set({ projectId: "p4", number: 9 })
                .where(eq(task.id, "t1"));
            await transaction.insert(task).values({ id: "t4", projectId: "p4", number: 1 });
        },
    ],
];

test.each(CHANGES)("restore %s", async (_name, shares, lost, change) => {
    const workspace = await openWorkspace({ share: [...shares] });
    const { database, store, handle, digest, before, read } = workspace;
    await database.transaction(async (transaction) => void (await change(transaction)));
    await DatabaseHandle.restore(handle, digest, store);

    expect(await read()).toEqual({
        ...before,
        share: before.share.filter((row) => !lost.includes(row.id)),
    });
});

test("undo an import", async () => {
    // import a workspace into one that a person changes meanwhile
    const { digest, store } = await openWorkspace();
    const other = await openWorkspace({
        project: [{ id: "p9", key: "NINE", note: null }],
        task: [],
        comment: [],
        share: [],
    });
    const empty = await DatabaseSnapshot.write(store, {
        position: await other.database.log.position(),
        tables: {},
        editions: {},
    });
    const before = await DatabaseHandle.snapshot(other.handle, store);
    await DatabaseHandle.restore(other.handle, digest, store, undefined, empty);
    const imported = await other.read();
    await DatabaseHandle.restore(other.handle, digest, store, undefined, empty);
    const again = await other.read();
    await other.database.transaction(async (transaction) => {
        await transaction.insert(project).values({ id: "p10", key: "TEN", note: null });
    });

    // undo it, and leave the person's project
    await DatabaseHandle.restore(other.handle, before, store, undefined, digest);
    expect({
        isSame: Bun.deepEquals(again, imported),
        imported,
        undone: await other.read(),
    }).toEqual({
        isSame: true,
        imported: {
            ...WORKSPACE,
            project: [...WORKSPACE.project, { id: "p9", key: "NINE", note: null }],
            share: [],
        },
        undone: {
            project: [
                { id: "p10", key: "TEN", note: null },
                { id: "p9", key: "NINE", note: null },
            ],
            task: [],
            comment: [],
            share: [],
        },
    });
});

test("restore many rows", async () => {
    // snapshot more tasks than one page or statement has
    const { database, handle, store, read } = await openWorkspace();
    const rows = Array.from({ length: 2000 }, (_, index) => ({
        id: `x${String(index).padStart(4, "0")}`,
        projectId: "p1",
        number: index + 10,
    }));
    await database.transaction(async (transaction) => {
        await transaction.insert(task).values(rows);
    });
    const digest = await DatabaseHandle.snapshot(handle, store);
    const before = await read();

    // restore them after a change of each, then after their deletion with the share of one
    await database.transaction(async (transaction) => {
        await transaction.update(task).set({ projectId: "p2" });
    });
    await DatabaseHandle.restore(handle, digest, store);
    expect(await read()).toEqual(before);
    await database.transaction(async (transaction) => {
        await transaction.delete(task);
    });
    await DatabaseHandle.restore(handle, digest, store);
    expect(await read()).toEqual({
        ...before,
        share: before.share.filter((row) => row.id !== "s2"),
    });
});

test("count changed rows", async () => {
    // add two tasks, change one and delete one
    const { database, handle, store, digest } = await openWorkspace();
    await database.transaction(async (transaction) => {
        await transaction.insert(task).values([
            { id: "t0", projectId: "p1", number: 10 },
            { id: "t9", projectId: "p1", number: 9 },
        ]);
        await transaction.update(task).set({ number: 11 }).where(eq(task.id, "t2"));
        await transaction.delete(task).where(eq(task.id, "t3"));
    });
    const base = await DatabaseSnapshot.read(store, digest);
    const snapshot = await DatabaseSnapshot.read(
        store,
        await DatabaseHandle.snapshot(handle, store),
    );

    // count from the first snapshot, from none, and to none
    const none = { ...base, tables: {} };
    const count = async (options: { base: DatabaseSnapshot; snapshot: DatabaseSnapshot }) =>
        await (await DatabaseDifference.of(database, [task], { ...options, store })).count(task);
    expect({
        changed: await count({ base, snapshot }),
        equal: await count({ base, snapshot: base }),
        first: await count({ base: none, snapshot }),
        last: await count({ base: snapshot, snapshot: none }),
    }).toEqual({
        changed: { added: 2, changed: 1, trashed: 0, deleted: 1 },
        equal: { added: 0, changed: 0, trashed: 0, deleted: 0 },
        first: { added: 4, changed: 0, trashed: 0, deleted: 0 },
        last: { added: 0, changed: 0, trashed: 0, deleted: 4 },
    });
});

test("count changed rows of an owner", async () => {
    // change a comment of a project, of its task and of another comment, and a task with one
    const { database, handle, store, digest } = await openWorkspace();
    await database.transaction(async (transaction) => {
        await transaction.update(comment).set({ text: "changed" });
        await transaction.insert(comment).values({ id: "c4", parentId: "t2", text: "new" });
        await transaction.update(task).set({ number: 11 }).where(eq(task.id, "t2"));
    });
    const base = await DatabaseSnapshot.read(store, digest);
    const snapshot = await DatabaseSnapshot.read(
        store,
        await DatabaseHandle.snapshot(handle, store),
    );

    // count each project and task once, whatever changed of it
    const options = { base, snapshot, store };
    const difference = await DatabaseDifference.of(database, OBJECTS, options);
    const counts = await difference.counts((table) => table[TABLE].name !== "comment");
    expect(Object.fromEntries(counts)).toEqual({
        [project[TABLE].sqlName]: { added: 0, changed: 1, trashed: 0, deleted: 0 },
        [task[TABLE].sqlName]: { added: 0, changed: 2, trashed: 0, deleted: 0 },
        [comment[TABLE].sqlName]: { added: 0, changed: 1, trashed: 0, deleted: 0 },
    });
});

test("count rows below trashed owners", async () => {
    // snapshot a board and one in the trash, then comment on both
    const { environment, database } = await openTables([board, comment]);
    await database.transaction(async (transaction) => {
        await transaction.insert(board).values([{ id: "b1" }, { id: "b2", deletedAt: 1 }]);
    });
    const store = new MemoryContentStore(environment.crypto);
    const handle = { database, tables: [board, comment] };
    const wanted = await DatabaseHandle.snapshot(handle, store);
    await database.transaction(async (transaction) => {
        await transaction.insert(comment).values([
            { id: "c1", parentId: "b1", text: "one" },
            { id: "c2", parentId: "b2", text: "two" },
        ]);
    });
    const base = await DatabaseHandle.snapshot(handle, store);

    // count the present board as changed, and the comment on the other one by itself
    const difference = await DatabaseDifference.of(database, handle.tables, {
        base: await DatabaseSnapshot.read(store, base),
        snapshot: await DatabaseSnapshot.read(store, wanted),
        store,
    });
    const observed: (readonly [string, unknown])[] = [];
    const counts = await difference.counts(
        (table) => table[TABLE].name === "board",
        [],
        (_, { kind, row }) => void observed.push([kind, row["id"]]),
    );
    expect([Object.fromEntries(counts), observed]).toEqual([
        {
            [board[TABLE].sqlName]: { added: 0, changed: 1, trashed: 0, deleted: 0 },
            [comment[TABLE].sqlName]: { added: 0, changed: 1, trashed: 0, deleted: 0 },
        },
        [
            ["deleted", "c1"],
            ["deleted", "c2"],
            ["changed", "b1"],
        ],
    ]);
});

test("move deleted projects to the trash", async () => {
    // go back to a workspace with one other project, which has the key of a present one
    const { database, handle, store, digest, before, read } = await openWorkspace();
    await database.transaction(async (transaction) => {
        await transaction.delete(project);
        await transaction.insert(project).values({ id: "p4", key: "THREE", note: null });
    });
    const wanted = await DatabaseHandle.snapshot(handle, store);
    await DatabaseHandle.restore(handle, digest, store);
    const difference = await DatabaseDifference.of(database, OBJECTS, {
        base: await DatabaseSnapshot.read(store, digest),
        snapshot: await DatabaseSnapshot.read(store, wanted),
        store,
    });

    // move the first and the third, whose tasks and comments stay with them
    const trashed = await difference.trash(({ [TABLE]: { name } }, row) =>
        name === "project" && row["id"] !== "p2" ? { ...row, key: "OLD" } : undefined,
    );
    await database.transaction((transaction) => trashed.write(transaction), {
        constraints: "deferred",
    });
    expect(await read()).toEqual({
        project: [
            { id: "p1", key: "OLD", note: "first" },
            { id: "p4", key: "THREE", note: null },
        ],
        task: before.task.filter((row) => row.projectId === "p1"),
        comment: before.comment,
        share: [],
    });
});

/** Papers, which own their pages and drafts. */
const paper = defineTable("paper", { id: text("id").primaryKey() });

/** A row that a paper owns. */
const owned = () => ({
    /** The identifier. */
    id: text("id").primaryKey(),
    /** The paper, absent for none. */
    paperId: text("paper_id").references(() => paper.id, { onDelete: "cascade" }),
});

/** Editions of papers, which a restore writes with their paper. */
const edition = defineTable("edition", owned(), { restore: "missing" });

/** Citations of a paper in another, which both own. */
const citation = defineTable(
    "citation",
    {
        /** The identifier. */
        id: text("id").primaryKey(),
        /** The paper with the citation. */
        paperId: text("paper_id").references(() => paper.id, { onDelete: "cascade" }),
        /** The cited paper. */
        citedId: text("cited_id").references(() => paper.id, { onDelete: "cascade" }),
    },
    { restore: "missing" },
);

/** Drafts of papers, which stay in their database. */
const draft = defineTable("draft", owned(), { restore: "owned" });

/** Presses, which a restore adds and never deletes. */
const press = defineTable(
    "press",
    { id: text("id").primaryKey(), deletedAt: integer("deleted_at") },
    { restore: "missing" },
);

/** Machines of presses, which a restore adds to a present press too. */
const machine = defineTable(
    "machine",
    {
        id: text("id").primaryKey(),
        pressId: text("press_id").references(() => press.id, { onDelete: "cascade" }),
    },
    { restore: "missing" },
);

/** Visits, the history. */
const visit = defineTable("visit", { id: text("id").primaryKey() }, { restore: "history" });

/** Write a row for each identifier. */
const ids = (...names: string[]) => names.map((id) => ({ id }));

/** Write a row that each paper owns. */
const of = (...names: string[]) => names.map((id) => ({ id: `${id}1`, paperId: id }));

test("restrict a restore by snapshot content", async () => {
    // snapshot two papers, then lose one, add another, and remove a press
    const environment = testSimulation().environment("test");
    const store = new MemoryContentStore(environment.crypto);
    const tables = [paper, edition, citation, draft, press, machine, visit];
    const opened = await TestDatabase.create(tables, { environment, isMigrated: true });
    onTestFinished(() => opened.close());
    const { database } = opened;
    await database.insert(paper).values(ids("a", "b"));
    await database.insert(edition).values(of("a", "b"));
    await database.insert(draft).values(of("a", "b"));
    await database.insert(citation).values({ id: "ab", paperId: "a", citedId: "b" });
    await database.insert(press).values(ids("lost", "removed"));
    await database.insert(machine).values([
        { id: "lost1", pressId: "lost" },
        { id: "removed1", pressId: "removed" },
    ]);
    await database.insert(visit).values(ids("before"));
    const copy = async () =>
        await DatabaseSnapshot.read(
            store,
            await DatabaseHandle.snapshot({ database, tables }, store),
        );
    const snapshot = await copy();
    await database.delete(citation);
    await database.delete(paper).where(eq(paper.id, "a"));
    await database.delete(edition).where(eq(edition.id, "b1"));
    await database.delete(press).where(eq(press.id, "lost"));
    await database.delete(machine);
    await database.update(press).set({ deletedAt: 1 });
    await database.delete(visit);
    await database.insert(paper).values(ids("c"));
    await database.insert(edition).values(of("c"));
    await database.insert(press).values(ids("new"));

    // list what a restore writes beside present history, and without any
    const base = await copy();
    const difference = await DatabaseDifference.of(database, tables, { base, snapshot, store });
    const written = async (isHistoryAbsent: boolean, added?: Table) => {
        const restricted = await difference.restrict({
            isHistoryAbsent,
            isAdded: (table) => table[TABLE].sqlName === added?.[TABLE].sqlName,
        });
        const listed = tables.map(async (table): Promise<[string, string[]]> => [
            table[TABLE].name,
            (await Array.fromAsync(restricted.rows(table))).map(
                ({ kind, row }) => `${kind} ${schema.string().parse(row["id"])}`,
            ),
        ]);

        return Object.fromEntries(await Promise.all(listed));
    };
    const expected = {
        paper: ["added a", "deleted c"],
        // leave the lost edition of a present paper
        edition: ["added a1", "deleted c1"],
        // add the citation of the returned paper in the present one
        citation: ["added ab"],
        draft: ["added a1"],
        // retain the new press
        press: ["added lost", "changed removed"],
        machine: ["added lost1", "added removed1"],
    };
    expect(await written(false)).toEqual({ ...expected, visit: [] });
    expect(await written(true)).toEqual({ ...expected, visit: ["added before"] });

    // add the lost edition of a present paper too
    expect(await written(false, edition)).toEqual({
        ...expected,
        edition: ["added a1", "added b1", "deleted c1"],
        visit: [],
    });
});

test("leave a row without one of its owners", async () => {
    // snapshot a citation, then lose both papers
    const environment = testSimulation().environment("test");
    const store = new MemoryContentStore(environment.crypto);
    const tables = [paper, citation];
    const opened = await TestDatabase.create(tables, { environment, isMigrated: true });
    onTestFinished(() => opened.close());
    const { database } = opened;
    await database.insert(paper).values([{ id: "a" }, { id: "b" }]);
    await database.insert(citation).values({ id: "ab", paperId: "a", citedId: "b" });
    const copy = async () =>
        await DatabaseSnapshot.read(
            store,
            await DatabaseHandle.snapshot({ database, tables }, store),
        );
    const snapshot = await copy();
    await database.delete(citation);
    await database.delete(paper);

    // restore one paper without the other
    const options = { base: await copy(), snapshot, store };
    const difference = (await DatabaseDifference.of(database, tables, options)).map(
        (_table, each) => (each.row["id"] === "b" ? undefined : each),
    );
    const restricted = await difference.restrict({ isHistoryAbsent: false });
    const rows = await Promise.all(tables.map((table) => Array.fromAsync(restricted.rows(table))));
    expect(rows.flat()).toEqual([{ kind: "added", row: { id: "a" } }]);
});

test("refuse a table that owns itself", async () => {
    // declare a tree that a restore writes with its owners
    const chapter = defineTable(
        "chapter",
        {
            id: text("id").primaryKey(),
            parentId: text("parent_id").references((): Column => chapter.id, {
                onDelete: "cascade",
            }),
        },
        { restore: "missing" },
    );
    const environment = testSimulation().environment("test");
    const store = new MemoryContentStore(environment.crypto);
    const opened = await TestDatabase.create([chapter], { environment, isMigrated: true });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const tables = [chapter];
    const digest = await DatabaseHandle.snapshot({ database, tables }, store);
    const base = await DatabaseSnapshot.read(store, digest);
    const difference = await DatabaseDifference.of(database, tables, {
        base,
        snapshot: base,
        store,
    });
    const failure = await difference
        .restrict({ isHistoryAbsent: false })
        .catch((error: unknown) => error);
    expect(failure).toEqual(
        new TypeError(
            `table '${chapter[TABLE].sqlName}' is invalid: owns itself, so no restore can order its rows`,
        ),
    );
});

/** Photos with a file and a computed label, numbered and with a place. */
const photo = defineTable(
    "photo",
    {
        /** The photo's identifier. */
        id: text("id").primaryKey(),
        /** The photo's number, unique among the photos. */
        number: integer("number").notNull(),
        /** The file's blob. */
        file: blob("file").notNull(),
        /** The photo's title. */
        title: text("title").notNull(),
        /** The title as a label. */
        label: text("label").generatedAlwaysAs(sql`title || '!'`),
        /** The place. */
        place: json("place", schema.json()).notNull(),
    },
    { constraints: (table) => [unique("photo_number").on(table.number)], log: {} },
);

/** Open two photos with their blobs. */
async function openPhotos() {
    // write the blobs of three files
    const environment = testSimulation().environment("test");
    const tables = [photo];
    const opened = await TestDatabase.create([...tables, ...BLOB_TABLES], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const storage = new MemoryBlobStorage(environment.crypto);
    const blobs = new BlobStore({ storage, database, environment });
    const write = (content: string) => blobs.write(new Blob([content]).stream());
    const [first, second, third] = await Promise.all([
        write("first"),
        write("second"),
        write("third"),
    ]);

    // add a photo for each of the first two
    const place = { name: "Bern", at: { x: 1, y: 2 } };
    await database.transaction(async (transaction) => {
        await transaction.insert(photo).values([
            { id: "a", number: 1, file: first, title: "First", place },
            { id: "b", number: 2, file: second, title: "Second", place },
        ]);
    });
    const store = new MemoryContentStore(environment.crypto);
    const handle = { database, tables };
    const digest = await DatabaseHandle.snapshot(handle, store);
    const read = async () => await database.select().from(photo).orderBy(photo.id);

    return { database, store, handle, digest, third, read };
}

test("restore files with swapped numbers", async () => {
    // swap the numbers, and change a file and both titles
    const { database, store, handle, digest, third, read } = await openPhotos();
    const before = await read();
    expect(before.map(({ label }) => label)).toEqual(["First!", "Second!"]);
    for (const [id, values] of [
        ["a", { number: 9, file: third, title: "Changed" }],
        ["b", { number: 1, title: "Changed too" }],
        ["a", { number: 2 }],
    ] as const) {
        await database.transaction(async (transaction) => {
            await transaction.update(photo).set(values).where(eq(photo.id, id));
        });
    }

    // restore every column, the label computed again
    await DatabaseHandle.restore(handle, digest, store);
    expect(await read()).toEqual(before);
});

test("ignore the key order of a nested value", async () => {
    // write the same place with its keys in another order
    const { database, store, handle, digest } = await openPhotos();
    await database.transaction(async (transaction) => {
        const place = { at: { y: 2, x: 1 }, name: "Bern" };
        await transaction.update(photo).set({ place }).where(eq(photo.id, "a"));
    });
    const changed = await DatabaseHandle.snapshot(handle, store);

    // compare the rows
    const difference = await DatabaseDifference.of(database, [photo], {
        base: await DatabaseSnapshot.read(store, changed),
        snapshot: await DatabaseSnapshot.read(store, digest),
        store,
    });
    expect(await Array.fromAsync(difference.rows(photo))).toEqual([]);
});

test("leave the values of columns that a snapshot lacks", async () => {
    // write a snapshot without the notes, and with another key of one project
    const { environment, database, store, handle, digest, before, read } = await openWorkspace();
    const snapshot = await DatabaseSnapshot.read(store, digest);
    const lacking = await DatabaseSnapshot.map(
        store,
        snapshot,
        [project],
        async function* (_table, pages) {
            for await (const rows of pages) {
                yield rows.map(({ note: _note, ...row }) =>
                    row["id"] === "p1" ? { ...row, key: "FIRST" } : row,
                );
            }
        },
        environment,
    );

    // restore it over the present rows, which changes the key alone
    const changed = await DatabaseSnapshot.write(store, lacking);
    expect(await DatabaseHandle.compare(handle, changed, store)).toEqual({
        added: 0,
        changed: 1,
        deleted: 0,
    });
    await DatabaseHandle.restore({ database, tables: OBJECTS }, changed, store);
    expect(await read()).toEqual({
        ...before,
        project: before.project.map((row) => (row.id === "p1" ? { ...row, key: "FIRST" } : row)),
    });
});
