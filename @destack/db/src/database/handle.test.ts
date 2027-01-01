import { type Digest, schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { TestDatabase } from "../test/database.ts";
import { MemoryContentStore } from "@destack/resource";
import {
    asc,
    defineDatabase,
    defineTable,
    eq,
    Expression,
    index,
    integer,
    json,
    TABLE,
    text,
} from "../index.ts";
import { DatabaseHandle } from "./handle.ts";
import { DatabaseSnapshot } from "./snapshot.ts";
import { testSimulation } from "@destack/test/world";
import { openTables } from "../test/open.ts";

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

/** The two releases of the package with the parcels. */
const RELEASES = ["2026.10.0", "2026.10.1"].map((version) => ({
    package: { ...import.meta.destack.package, version },
}));

/** Parcels weighed in kilograms. */
const parcel = defineTable(
    "parcel",
    {
        /** The parcel's identifier. */
        id: text("id").primaryKey(),
        /** Who sent it. */
        sentBy: text("sent_by").notNull(),
        /** Where it goes. */
        streetName: text("street_name").notNull(),
        /** The weight in kilograms. */
        weight: integer("weight").notNull(),
    },
    {},
    RELEASES[0],
);

/** Parcels weighed in grams, with a renamed sender and an address in place of the street. */
const laterParcel = defineTable(
    "parcel",
    {
        /** The parcel's identifier. */
        id: text("id").primaryKey(),
        /** Who sent it. */
        sender: text("sender").notNull(),
        /** Where it goes. */
        address: text("address").notNull(),
        /** The weight in grams. */
        weight: integer("weight").notNull(),
    },
    {
        moved: { columns: { sender: "sent_by" } },
        convert: {
            2: {
                address: Expression.column("street_name"),
                weight: Expression.multiply(Expression.column("weight"), Expression.literal(1000)),
            },
        },
    },
    RELEASES[1],
);

/** The digest of the file most attachments share. */
const SHARED = "a".repeat(64);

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
async function pagesOf(store: MemoryContentStore, digest: Digest): Promise<string[]> {
    const { tables } = await DatabaseSnapshot.read(store, digest);

    return Object.values(tables).flatMap((pages) => pages.map((page) => page.blob));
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
    await DatabaseHandle.restore(target, digest, store, async (_table, row) => ({
        ...row,
        title: schema.string().parse(row["title"]).replace("wrapped ", ""),
    }));

    // restore the same rows in the target, in the same pages again
    expect([
        await target.database.select().from(attachment),
        await pagesOf(store, await DatabaseHandle.snapshot(source, store)),
    ]).toEqual([
        [{ id: "a", scope: "space", title: "notes", file: SHARED }],
        await pagesOf(store, await DatabaseHandle.snapshot(target, store)),
    ]);
});

test("count the rows a restore changes", async () => {
    // copy two rows, then change one, delete one and add two others
    const { crypto } = testSimulation().environment("test");
    const [source, target] = await openPair();
    const { database } = source;
    const store = new MemoryContentStore(crypto);
    const row = { scope: "space", title: "notes", file: SHARED };
    await database.insert(attachment).values(["a", "b"].map((id) => ({ ...row, id })));
    const digest = await DatabaseHandle.snapshot(source, store);
    await database.update(attachment).set({ title: "later" }).where(eq(attachment.id, "a"));
    await database.delete(attachment).where(eq(attachment.id, "b"));
    await database.insert(attachment).values(["c", "d"].map((id) => ({ ...row, id })));

    // count them against the changed database, an empty one and a missing one
    const { environment } = database.state;
    expect([
        await DatabaseHandle.compare(source, digest, store),
        await DatabaseHandle.compare(target, digest, store),
        await DatabaseSnapshot.count(
            store,
            await DatabaseSnapshot.read(store, digest),
            environment,
        ),
    ]).toEqual([{ added: 1, changed: 1, deleted: 2 }, { added: 2, changed: 0, deleted: 0 }, 2]);
});

test("write the pages that changed since a snapshot", async () => {
    // copy 1000 parcels, then change one
    const { environment, database } = await openTables([parcel]);
    const handle = { database, tables: [parcel] };
    const store = new MemoryContentStore(environment.crypto);
    const ids = Array.from({ length: 1000 }, (_, position) => `parcel-${position}`);
    const row = { sentBy: "Ada", streetName: "Main Street", weight: 2 };
    await database.insert(parcel).values(ids.map((id) => ({ ...row, id })));
    const base = await DatabaseSnapshot.read(store, await DatabaseHandle.snapshot(handle, store));
    await database.update(parcel).set({ weight: 3 }).where(eq(parcel.id, "parcel-500"));

    // copy them again beside the first snapshot
    const fetched: Digest[] = [];
    const digest = await DatabaseHandle.snapshot(
        handle,
        {
            write: (body) => store.write(body),
            fetch: async (digests, source) => {
                fetched.push(...digests);
                await store.fetch(digests, source);
            },
        },
        { base },
    );

    // expect one new page, and the snapshot of a whole copy
    expect(fetched.length).toBe(1);
    expect(digest).toBe(await DatabaseHandle.snapshot(handle, store));
});

test("restore rows of an earlier edition", async () => {
    // copy two parcels, then change the table, one parcel and the other's presence
    const { environment, database } = await openTables([parcel]);
    const store = new MemoryContentStore(environment.crypto);
    const row = { sentBy: "Ada", streetName: "Main Street", weight: 2 };
    await database.insert(parcel).values(["a", "b"].map((id) => ({ ...row, id })));
    const digest = await DatabaseHandle.snapshot({ database, tables: [parcel] }, store);
    await database.migrate([laterParcel], { scope: "test" });
    const upgraded = await database.select().from(laterParcel).orderBy(asc(laterParcel.id));
    await database.update(laterParcel).set({ sender: "Cleo" }).where(eq(laterParcel.id, "a"));
    await database.delete(laterParcel).where(eq(laterParcel.id, "b"));

    // restore them as declared, and undo it as described by the applied state
    const changed = await database.select().from(laterParcel);
    const later = { database, tables: [laterParcel] };
    const copy = await DatabaseHandle.snapshot(later, store);
    await DatabaseHandle.restore(later, digest, store);
    const restored = await database.select().from(laterParcel).orderBy(asc(laterParcel.id));
    const applied = { database, tables: await DatabaseHandle.applied(database) };
    await DatabaseHandle.restore(applied, copy, store);
    const undone = await database.select().from(laterParcel);
    await DatabaseHandle.restore(applied, digest, store);
    const again = await database.select().from(laterParcel).orderBy(asc(laterParcel.id));

    // expect the parcels as the migration converted them
    const converted = { sender: "Ada", address: "Main Street", weight: 2000 };
    const expected = ["a", "b"].map((id) => ({ id, ...converted }));
    expect({ upgraded, restored, undone, again }).toEqual({
        upgraded: expected,
        restored: expected,
        undone: changed,
        again: expected,
    });
});

test("upgrade a row over two renames", () => {
    // rename a parcel's street twice, and change its weight between
    const columns: Record<string, string> = { address: "street_name", street_name: "street" };
    const weight = Expression.multiply(Expression.column("weight"), Expression.literal(1000));
    const renamed = defineTable(
        "parcel",
        {
            id: text("id").primaryKey(),
            address: text("address").notNull(),
            weight: integer("weight").notNull(),
        },
        { moved: { columns }, convert: { 2: { weight }, 3: {} } },
    );

    // expect the rows of each edition under the last name
    const { [TABLE]: definition } = renamed;
    expect([
        definition.upgrade({ id: "a", street: "Main Street", weight: 2 }, 1),
        definition.upgrade({ id: "a", streetName: "Main Street", weight: 2000 }, 2),
    ]).toEqual([
        { id: "a", address: "Main Street", weight: 2000 },
        { id: "a", address: "Main Street", weight: 2000 },
    ]);
});

test("compare equal rows of two editions", async () => {
    // give a table of each edition the same stored rows
    const environment = testSimulation().environment("test");
    const store = new MemoryContentStore(environment.crypto);
    const plain = defineTable("scale", {
        /** The scale's identifier. */
        id: text("id").primaryKey(),
        /** The most it weighs. */
        limit: integer("limit").notNull(),
    });
    const later = defineTable(
        "scale",
        { id: text("id").primaryKey(), limit: integer("limit").notNull() },
        {
            convert: {
                2: {
                    limit: Expression.multiply(Expression.column("limit"), Expression.literal(10)),
                },
            },
        },
    );
    const open = async (table: typeof plain) => {
        const opened = await TestDatabase.create([table], { environment, isMigrated: true });
        onTestFinished(() => opened.close());
        const { database } = opened;
        await database.insert(table).values({ id: "a", limit: 5 });

        return { database, tables: [table] };
    };
    const digest = await DatabaseHandle.snapshot(await open(plain), store);
    const handle = await open(later);

    // restore the earlier one converted
    await DatabaseHandle.restore(handle, digest, store);
    expect(await handle.database.select().from(later)).toEqual([{ id: "a", limit: 50 }]);
});

test("refuse rows of a later edition", async () => {
    // copy a parcel of the later release
    const environment = testSimulation().environment("test");
    const source = await TestDatabase.create([laterParcel], { environment, isMigrated: true });
    const target = await TestDatabase.create([parcel], { environment, isMigrated: true });
    onTestFinished(async () => {
        await Promise.all([source.close(), target.close()]);
    });
    const store = new MemoryContentStore(environment.crypto);
    const { database } = source;
    await database
        .insert(laterParcel)
        .values({ id: "a", sender: "Ada", address: "Main Street", weight: 2000 });
    const digest = await DatabaseHandle.snapshot({ database, tables: [laterParcel] }, store);

    // refuse it where the earlier release runs
    const earlier = { database: target.database, tables: [parcel] };
    expect(await refusal(DatabaseHandle.restore(earlier, digest, store))).toEqual([
        "NOT_IMPLEMENTED",
        "SNAPSHOT_UNSUPPORTED",
        "edition '2' of 'destack__db__parcel' is not supported: this reads up to '1'",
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
        {
            read: (object) => (read.push(object), store.read(object)),
            write: (body) => store.write(body),
            fetch: (digests, other) => store.fetch(digests, other),
        },
        undefined,
        base,
    );
    const [before, after] = [await pagesOf(store, base), await pagesOf(store, digest)];
    const left = before.filter((page) => !after.includes(page));
    const arrived = after.filter((page) => !before.includes(page));
    expect({
        rows: await target.database.select().from(attachment).orderBy(attachment.id),
        pages: [before.length, left.length, arrived.length],
        read: new Set(read),
    }).toEqual({
        rows: await source.database.select().from(attachment).orderBy(attachment.id),
        pages: [42, 3, 3],
        read: new Set([digest, base, ...left, ...arrived]),
    });
});

/** List sorted SQL names of some tables. */
function sqlNames(tables: readonly { readonly [TABLE]: { readonly sqlName: string } }[]): string[] {
    return tables.map((table) => table[TABLE].sqlName).toSorted();
}

test("skip declared tables in applied", async () => {
    // migrate declared tables (one with a multikey index), undeclared tables, and a replica
    const environment = testSimulation().environment("test");
    const tagged = defineTable(
        "tagged_item",
        {
            id: text("id").primaryKey(),
            tags: json("tags", schema.array(schema.object({ name: schema.string() }))).notNull(),
        },
        {
            constraints: (columns) => [
                index("tagged_item_tag").on(columns.tags.element("name", "text")),
            ],
        },
    );
    const plain = defineTable("plain_item", { id: text("id").primaryKey() });
    const extra = defineTable(
        "extra_item",
        { id: text("id").primaryKey() },
        { restore: "missing" },
    );
    const replicated = defineTable("replicated_item", { id: text("id").primaryKey() });
    const database = defineDatabase({
        name: "applied-declared",
        tables: [tagged, plain, extra],
        replicated: [replicated],
    });
    const opened = await TestDatabase.create(database, { environment, isMigrated: true });
    onTestFinished(() => opened.close());

    // expect declared tables plus applied(database, declared) to match applied(database)
    const declared = [tagged, plain];
    const others = await DatabaseHandle.applied(opened.database, declared);
    const all = await DatabaseHandle.applied(opened.database);
    expect({
        others: sqlNames(others),
        combined: sqlNames([...declared, ...others]),
    }).toEqual({
        others: [extra[TABLE].sqlName],
        combined: sqlNames(all),
    });
});
