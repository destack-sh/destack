import { Random } from "@destack/environment";
import { MemoryContentStore } from "@destack/resource";
import { nth } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { type Column, defineTable, type Row, TABLE, type Table, text } from "../index.ts";
import { TestDatabase } from "../test/database.ts";
import { DatabaseSelection, type DatabaseSelectionOptions } from "./selection.ts";
import { DatabaseDifference } from "./difference.ts";
import { DatabaseHandle } from "./handle.ts";
import { DatabaseSnapshot } from "./snapshot.ts";

/** Folders with documents. */
const folder = defineTable("folder", {
    /** The folder's identifier. */
    id: text("id").primaryKey(),
    /** The folder's title. */
    title: text("title").notNull(),
});

/** Documents in a folder, some of them drawn from another. */
const document = defineTable("document", {
    /** The document's identifier. */
    id: text("id").primaryKey(),
    /** The document's folder. */
    folderId: text("folder_id")
        .notNull()
        .references(() => folder.id, { onDelete: "cascade" }),
    /** The document it is drawn from. */
    sourceId: text("source_id").references((): Column => document.id),
});

/** The tables of a library. */
const TABLES = [folder, document] as const;

/** The rows of a library. */
interface Library {
    /** The folders. */
    readonly folder: { id: string; title: string }[];
    /** The documents. */
    readonly document: { id: string; folderId: string; sourceId: string | null }[];
}

/** Open a library, and select rows of a backup beside its present rows. */
async function openLibrary() {
    const environment = testSimulation().environment("test");
    const store = new MemoryContentStore(environment.crypto);

    // snapshot some rows in a database of their own
    const snapshot = async (rows: Library) => {
        const opened = await TestDatabase.create(TABLES, { environment, isMigrated: true });
        onTestFinished(() => opened.close());
        const { database } = opened;
        await database.insert(folder).values(rows.folder);
        await database.insert(document).values(rows.document);
        const digest = await DatabaseHandle.snapshot({ database, tables: TABLES }, store);

        return { database, snapshot: await DatabaseSnapshot.read(store, digest) };
    };

    // select rows, and read those of the written snapshot
    const select = async (
        backup: Library,
        current: Library | undefined,
        options: Pick<DatabaseSelectionOptions, "roots" | "permitted">,
    ) => {
        const wanted = await snapshot(backup);
        const other = current === undefined ? undefined : await snapshot(current);
        const selection = await DatabaseSelection.of(wanted.database, TABLES, {
            snapshot: wanted.snapshot,
            ...(other === undefined ? {} : { base: other.snapshot }),
            store,
            ...options,
        });
        const written = await selection.write(store);
        const read = async (table: Table) =>
            (
                await Array.fromAsync(DatabaseSnapshot.rows(store, written, table, environment))
            ).flat();

        return {
            folder: await read(folder),
            document: await read(document),
            omitted: Object.fromEntries(selection.omitted),
            cleared: selection.cleared,
            isSelected: (table: Table, row: Row) => selection.has(table, row),
        };
    };

    return { select };
}

/** Permit every row but the second folder. */
const permitted: DatabaseSelectionOptions["permitted"] = async (_table, rows) =>
    new Set(rows.filter((row) => row["id"] !== "f2"));

/** Order two rows by their identifiers. */
function byId(one: { id: string }, other: { id: string }): number {
    return one.id < other.id ? -1 : 1;
}

/** The rows of a backup. */
const BACKUP: Library = {
    folder: [
        { id: "f1", title: "plans" },
        { id: "f2", title: "notes" },
    ],
    document: [
        { id: "d1", folderId: "f1", sourceId: "d3" },
        { id: "d2", folderId: "f1", sourceId: null },
        { id: "d3", folderId: "f2", sourceId: null },
    ],
};

test("select a folder with its documents", async () => {
    const { select } = await openLibrary();
    const roots = new Map([[folder[TABLE].sqlName, { title: "plans" }]]);
    const { isSelected: _isSelected, ...selected } = await select(BACKUP, undefined, { roots });

    // clear the reference to the document that stays out
    expect(selected).toEqual({
        folder: [{ id: "f1", title: "plans" }],
        document: [
            { id: "d1", folderId: "f1", sourceId: null },
            { id: "d2", folderId: "f1", sourceId: null },
        ],
        omitted: {},
        cleared: 1,
    });
});

test("select a document with its folder", async () => {
    const { select } = await openLibrary();
    const roots = new Map([[document[TABLE].sqlName, { id: "d2" }]]);
    const { isSelected: _isSelected, ...selected } = await select(BACKUP, undefined, { roots });

    expect(selected).toEqual({
        folder: [{ id: "f1", title: "plans" }],
        document: [{ id: "d2", folderId: "f1", sourceId: null }],
        omitted: {},
        cleared: 0,
    });
});

test("select a renamed folder", async () => {
    const { select } = await openLibrary();
    const renamed = { ...BACKUP, folder: [{ id: "f1", title: "old plans" }], document: [] };
    const current = { ...BACKUP, folder: [...BACKUP.folder] };
    const roots = new Map([[folder[TABLE].sqlName, { title: "plans" }]]);
    const { isSelected } = await select(
        { ...renamed, document: [{ id: "d2", folderId: "f1", sourceId: null }] },
        current,
        { roots },
    );

    // select it in both by its present title
    expect([
        isSelected(folder, { id: "f1", title: "old plans" }),
        isSelected(folder, { id: "f1", title: "plans" }),
        isSelected(folder, { id: "f2", title: "notes" }),
    ]).toEqual([true, true, false]);
});

test("omit a folder without access", async () => {
    const { select } = await openLibrary();
    const { isSelected: _isSelected, ...selected } = await select(BACKUP, undefined, { permitted });

    expect(selected).toEqual({
        folder: [{ id: "f1", title: "plans" }],
        document: [
            { id: "d1", folderId: "f1", sourceId: null },
            { id: "d2", folderId: "f1", sourceId: null },
        ],
        omitted: { [folder[TABLE].sqlName]: 1, [document[TABLE].sqlName]: 1 },
        cleared: 1,
    });
});

test("select random rows without open references", async () => {
    const { select } = await openLibrary();
    const { random } = testSimulation().environment("test");
    const pick = (count: number) => Random.int(random, count);

    // draw a library, and select some of its documents
    const folders = Array.from({ length: 40 }, (_, index) => ({ id: `f${index}`, title: "same" }));
    const documents = Array.from({ length: 400 }, (_, index) => ({
        id: `d${String(index).padStart(3, "0")}`,
        folderId: `f${pick(folders.length)}`,
        sourceId: index === 0 || pick(2) === 0 ? null : `d${String(pick(index)).padStart(3, "0")}`,
    }));
    const wanted = Array.from({ length: 30 }, () => nth(documents, pick(400)).id);
    const roots = new Map([[document[TABLE].sqlName, { id: { in: wanted } }]]);
    const selected = await select({ folder: folders, document: documents }, undefined, { roots });

    // require the wanted documents alone, their folders alone, and no reference to another
    const kept = documents.filter((each) => wanted.includes(each.id));
    const folderIds = new Set(kept.map((each) => each.folderId));
    expect({ folder: selected.folder, document: selected.document }).toEqual({
        folder: folders
            .filter((each) => folderIds.has(each.id))
            .toSorted((one, other) => (one.id < other.id ? -1 : 1)),
        document: kept.map((each) => ({
            ...each,
            sourceId: wanted.includes(each.sourceId ?? "") ? each.sourceId : null,
        })),
    });
});

test("restore random documents", async () => {
    // draw a backup, and present rows that moved, went and came since
    const environment = testSimulation().environment("test");
    const pick = (count: number) => Random.int(environment.random, count);
    const folders = Array.from({ length: 20 }, (_, index) => ({ id: `f${index}`, title: "old" }));
    const documentsOf = (count: number) =>
        Array.from({ length: count }, (_, index) => ({
            id: `d${String(index).padStart(3, "0")}`,
            folderId: `f${pick(folders.length)}`,
            sourceId:
                index === 0 || pick(2) === 0 ? null : `d${String(pick(index)).padStart(3, "0")}`,
        }));
    const { database } = await TestDatabase.create(TABLES, { environment, isMigrated: true });
    const write = async (rows: Library) => {
        await database.delete(document);
        await database.delete(folder);
        await database.insert(folder).values(rows.folder);
        await database.insert(document).values(rows.document);
    };
    const store = new MemoryContentStore(environment.crypto);
    const handle = { database, tables: TABLES };
    const copy = async () =>
        await DatabaseSnapshot.read(store, await DatabaseHandle.snapshot(handle, store));
    const read = async () => ({
        folder: await database.select().from(folder).orderBy(folder.id),
        document: await database.select().from(document).orderBy(document.id),
    });
    await write({ folder: folders, document: documentsOf(200) });
    const before = await read();
    const snapshot = await copy();
    const gone = new Set(["f1", "f2", "f3"]);
    await write({
        folder: folders.filter(({ id }) => !gone.has(id)).map(({ id }) => ({ id, title: "new" })),
        document: documentsOf(250).flatMap((row) =>
            gone.has(row.folderId) ? [] : [{ ...row, sourceId: null }],
        ),
    });
    const current = await read();

    // restore some documents that the backup or the present rows have
    const wanted = new Set(
        Array.from({ length: 60 }, () => `d${String(pick(250)).padStart(3, "0")}`),
    );
    const options = { base: await copy(), snapshot, store };
    const roots = new Map([[document[TABLE].sqlName, { id: { in: [...wanted] } }]]);
    const selection = await DatabaseSelection.of(database, TABLES, { ...options, roots });
    const difference = await DatabaseDifference.of(database, TABLES, { ...options, selection });
    await database.transaction((transaction) => difference.write(transaction), {
        constraints: "deferred",
    });

    // change those alone, and bring back the folders they are in
    const { folder: presentFolders, document: presentDocuments } = current;
    const restored = before.document.filter(({ id }) => wanted.has(id));
    const others = presentDocuments.filter(({ id }) => !restored.some((each) => each.id === id));
    const ids = new Set([...restored, ...others].map(({ id }) => id));
    expect(await read()).toEqual({
        folder: [
            ...presentFolders,
            ...before.folder.filter(
                ({ id }) => gone.has(id) && restored.some(({ folderId }) => folderId === id),
            ),
        ].toSorted(byId),
        document: [
            ...restored.map((row) => ({
                ...row,
                sourceId: ids.has(row.sourceId ?? "") ? row.sourceId : null,
            })),
            ...others,
        ].toSorted(byId),
    });
    expect(restored.length).toBeGreaterThan(20);
});

test("follow a selected folder", async () => {
    // rename a folder, add a document to it, and add a folder with the same title
    const { select } = await openLibrary();
    const current = {
        folder: [...BACKUP.folder, { id: "f3", title: "plans" }],
        document: [...BACKUP.document, { id: "d4", folderId: "f1", sourceId: null }],
    };
    const roots = new Map([[folder[TABLE].sqlName, { title: "plans" }]]);
    const { isSelected } = await select(BACKUP, current, { roots });

    // select the new document with its folder, and leave the new folder
    expect({
        f1: isSelected(folder, { id: "f1", title: "plans" }),
        f3: isSelected(folder, { id: "f3", title: "plans" }),
        d3: isSelected(document, { id: "d3" }),
        d4: isSelected(document, { id: "d4" }),
    }).toEqual({ f1: true, f3: false, d3: false, d4: true });
});
