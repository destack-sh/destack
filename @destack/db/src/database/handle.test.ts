import { type Digest, schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { TestDatabase } from "../test/database.ts";
import { MemoryContentStore } from "@destack/resource";
import { defineTable, eq, text } from "../index.ts";
import { DatabaseHandle } from "./handle.ts";
import { DatabaseSnapshot } from "./snapshot.ts";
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

test("restore changed pages only", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store 6001 attachments
    const [source, target] = await openPair();
    const store = new MemoryContentStore(world.crypto);
    const rows = Array.from({ length: 6001 }, (_, index) => ({
        id: `a${String(index).padStart(4, "0")}`,
        scope: "space",
        title: `attachment ${index}`,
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
