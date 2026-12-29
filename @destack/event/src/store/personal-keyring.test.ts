import { defineTable, eq, integer, sql, TABLE, text } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { DatabasePersonalKeyring } from "./personal-keyring.ts";
import { personKey } from "./table.ts";

test("start on a database with keys of an earlier release", async () => {
    // store a person's key as the earlier release did
    const environment = testSimulation().environment("test");
    const earlier = defineTable("personal_key", {
        subject: text("subject").primaryKey(),
        id: text("id").primaryKey(),
        sealed: text("sealed").notNull(),
        createdAt: integer("created_at").notNull(),
    });
    const opened = await TestDatabase.create([earlier], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const { database } = opened;
    await database
        .insert(earlier)
        .values({ subject: "ada", id: "old", sealed: "sealed", createdAt: 0 });

    // migrate it, then create a key and read it again
    await database.migrate([personKey], { scope: "test" });
    const keyring = new DatabasePersonalKeyring(database, environment);
    const created = await keyring.currentKey("space", "ada");
    const current = await keyring.currentKey("space", "ada");
    const stored = await database.select({ id: personKey.id }).from(personKey);
    expect({
        current: current.id,
        old: await keyring.key("ada", "old"),
        stored,
        tables: await database.all(
            sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%person%'`,
        ),
    }).toEqual({
        current: created.id,
        old: undefined,
        stored: [{ id: created.id }],
        tables: [{ name: personKey[TABLE].sqlName }],
    });

    // empty it once the person is forgotten, and create another
    await keyring.forget("ada");
    const next = await keyring.currentKey("space", "ada");
    expect([
        await keyring.key("ada", created.id),
        await database
            .select({ key: personKey.key })
            .from(personKey)
            .where(eq(personKey.id, created.id)),
        next.id === created.id,
    ]).toEqual([undefined, [{ key: null }], false]);
});
