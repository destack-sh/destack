import { expect, onTestFinished, test } from "@destack/test";
import { present, schema } from "@destack/schema";
import { connectBunSqlite } from "../sqlite/host/connection.ts";
import { Transaction } from "../log/commit.ts";
import { asc, eq, sql } from "../sql/index.ts";
import { boolean, json, text } from "../table/column.ts";
import { defineTable, TABLE } from "../table/table.ts";
import { TEST_CIPHER, TestDatabase } from "../test/database.ts";
import { testSimulation } from "@destack/test/world";
import { TEST_SCOPE } from "../test/database.ts";

/** Credentials with a randomized encrypted secret and a deterministic encrypted token. */
const credential = defineTable(
    "encrypted_credential",
    {
        /** The credential's identifier. */
        id: text("id").primaryKey(),
        /** The space it lives in. */
        scope: text("scope").notNull(),
        /** The secret, encrypted under a fresh nonce. */
        secret: text("secret").notNull().sensitive(),
        /** The bearer token, encrypted alike so a lookup finds it by value. */
        token: text("token").notNull().sensitive("deterministic"),
    },
    { log: {} },
);

/** Push subscriptions with an encrypted JSON endpoint and an encrypted flag. */
const subscription = defineTable("encrypted_subscription", {
    /** The subscription's identifier. */
    id: text("id").primaryKey(),
    /** The push endpoint and its keys, encrypted. */
    endpoint: json(
        "endpoint",
        schema.object({
            url: schema.string(),
            keys: schema.record(schema.string(), schema.string()),
        }),
    ).sensitive(),
    /** Whether the subscription is muted, encrypted. */
    isMuted: boolean("is_muted").notNull().sensitive(),
});

/** The stored text of each credential's encrypted columns. */
const Stored = schema.array(schema.object({ secret: schema.string(), token: schema.string() }));

/** Open a migrated database with two credentials. */
async function open() {
    const storage = await TestDatabase.create([credential], {
        environment: testSimulation().environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.transaction((transaction) =>
        transaction
            .insert(credential)
            .values([
                { id: "a", scope: "s", secret: "first secret", token: "first token" },
                { id: "b", scope: "s", secret: "second secret", token: "second token" },
            ])
            .execute(),
    );

    return database;
}

/** Read the stored text of the encrypted columns in key order. */
async function stored(database: Awaited<ReturnType<typeof open>>) {
    const name = sql.relation(credential[TABLE].sqlName);

    return Stored.parse(await database.all(sql`SELECT secret, token FROM ${name} ORDER BY id`));
}

test("encrypt sensitive columns", async () => {
    const database = await open();
    const [first, second] = await stored(database);

    // decrypt the stored text with the database's key
    expect([
        TEST_CIPHER.decrypt(first?.secret, "secret"),
        TEST_CIPHER.decrypt(second?.token, "token"),
        first?.secret === "first secret" || first?.token === "first token",
    ]).toEqual(["first secret", "second token", false]);

    // read the plaintext back, and find a credential by its token
    expect([
        await database.select().from(credential).orderBy(asc(credential.id)),
        await database
            .select({ id: credential.id })
            .from(credential)
            .where(eq(credential.token, "second token")),
    ]).toEqual([
        [
            { id: "a", scope: "s", secret: "first secret", token: "first token" },
            { id: "b", scope: "s", secret: "second secret", token: "second token" },
        ],
        [{ id: "b" }],
    ]);
});

test("copy rows as ciphertext", async () => {
    // read the credentials as ciphertext, as the database stores them
    const source = await open();
    const { ciphertext } = credential[TABLE];
    const rows = await source.select().from(ciphertext).orderBy(asc(credential.id));
    const encrypted = await stored(source);
    expect(rows).toEqual([
        { id: "a", scope: "s", ...encrypted[0] },
        { id: "b", scope: "s", ...encrypted[1] },
    ]);

    // write them to another database under the same key, and read the plaintext there
    const target = await open();
    await target.transaction(async (transaction) => {
        await transaction.delete(credential);
        await transaction.insert(ciphertext).values(rows);
    });
    expect([
        await stored(target),
        await target.select().from(credential).orderBy(asc(credential.id)),
    ]).toEqual([encrypted, await source.select().from(credential).orderBy(asc(credential.id))]);
});

test("bind ciphertexts to columns", async () => {
    const database = await open();
    await database.transaction((transaction) =>
        transaction
            .insert(credential)
            .values([
                { id: "c", scope: "s", secret: "same", token: "same" },
                { id: "d", scope: "s", secret: "same", token: "same" },
            ])
            .execute(),
    );
    const [, , third, fourth] = await stored(database);

    // differ for the secret and match for the token
    expect([third?.secret === fourth?.secret, third?.token === fourth?.token]).toEqual([
        false,
        true,
    ]);

    // refuse decrypting the token's text
    expect(() => TEST_CIPHER.decrypt(third?.token, "secret")).toThrow(
        new TypeError("cannot decrypt secret with the database key"),
    );
});

test("encrypt updates together", async () => {
    const database = await open();

    // change both secrets in one transaction
    const transaction = await Transaction.open(database);
    for (const id of ["a", "b"]) {
        const before = present(
            await transaction.read(credential).findFirst({ where: { id } }),
            `credential ${id}`,
        );
        await transaction.write({
            table: credential,
            before,
            after: { id, scope: "s", secret: `${id} rotated`, token: `${id} token` },
        });
    }
    await transaction.commit();

    // store both encrypted
    const [first, second] = await stored(database);
    expect([
        TEST_CIPHER.decrypt(first?.secret, "secret"),
        TEST_CIPHER.decrypt(second?.secret, "secret"),
        first?.secret === "a rotated",
    ]).toEqual(["a rotated", "b rotated", false]);
});

test("return decrypted written rows", async () => {
    // insert and update credentials, returning the written rows
    const database = await open();
    const inserted = await database.transaction(
        async (transaction) =>
            await transaction
                .insert(credential)
                .values({ id: "c", scope: "s", secret: "third secret", token: "third token" })
                .returning(),
    );
    const updated = await database.transaction(
        async (transaction) =>
            await transaction
                .update(credential)
                .set({ secret: "renewed secret" })
                .where(eq(credential.token, "third token"))
                .returning({ token: credential.token, secret: credential.secret }),
    );

    // return the plaintext the select reads too
    expect([inserted, updated]).toEqual([
        [{ id: "c", scope: "s", secret: "third secret", token: "third token" }],
        [{ token: "third token", secret: "renewed secret" }],
    ]);
});

test("decrypt JSON and booleans", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // write an encrypted JSON value and an encrypted flag
    const storage = await TestDatabase.create([subscription], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const endpoint = { url: "https://push.example.com/1", keys: { auth: "a", p256dh: "b" } };
    await storage.database.insert(subscription).values({ id: "s", endpoint, isMuted: true });

    // read them back as written
    expect(await storage.database.select().from(subscription)).toEqual([
        { id: "s", endpoint, isMuted: true },
    ]);
});

test("refuse writes without the key", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const database = await connectBunSqlite(":memory:", [credential], {
        environment: world,
    });
    onTestFinished(() => database.close());
    await database.migrate([credential], { scope: TEST_SCOPE });

    await expect(
        database.insert(credential).values({ id: "a", scope: "s", secret: "x", token: "y" }),
    ).rejects.toThrow(
        new TypeError("cannot encrypt sensitive column 'secret': the database has no key"),
    );
});
