import { none } from "@destack/access";
import { Account, space } from "@destack/account/object";
import type { Dialect, Insert } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { controlled, defineObject, field } from "@destack/object";
import objectPackage from "@destack/object/package";
import { PackageVersion } from "@destack/package";
import { type JsonValue, schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Destination, message } from "./message.ts";

/** A signed-in desktop client. */
const LAPTOP = schema.identifier("client").parse("client-019f5530-8000-7000-8000-0000000000a2");

/** The person's phone. */
const PHONE = schema.identifier("client").parse("client-019f5530-8000-7000-8000-0000000000a3");

/** The person the clients and the email belong to. */
const DANA = schema.identifier("user").parse("user-019f5530-8000-7000-8000-0000000000a4");

/** Dana's home. */
const HOME = Account.home(Account.personal(DANA));

/** The messages of the release that stored the address of an email. */
const earlier = defineObject(
    {
        name: "message",
        plural: "messages",
        title: message.declared.title,
        fields: { ...message.declared.fields, to: field.json(schema.json()) },
        access: { permissions: { read: none(), create: none() } },
        traits: [controlled()],
    },
    () => ({}),
    { package: PackageVersion.parse({ ...message.package, version: "2026.11.0" }) },
);

/** The tables beside the messages. */
const NEIGHBORS = Object.values(objectPackage.objects).map((each) => each.table);

test("key destinations by channel, person and client", () => {
    // key one destination per channel, an email by its person and a browser by its client
    const browser = { channel: "push" as const, client: PHONE, user: DANA };
    const destinations: readonly Destination[] = [
        { channel: "desktop", client: LAPTOP },
        { channel: "email", user: DANA },
        browser,
        { channel: "webhook" },
    ];

    // expect one key per destination, the browser the same as itself alone, and no email to an address
    expect([
        destinations.map((to) => Destination.key(to)),
        Destination.same(browser, { ...browser }),
        Destination.same(browser, { channel: "desktop", client: PHONE }),
        Destination.safeParse({ channel: "email", address: "dana@example.com" }).success,
    ]).toEqual([
        [`desktop:${LAPTOP}`, `email:${DANA}`, `push:${PHONE}`, "webhook"],
        true,
        false,
        false,
    ]);
});

test.each<Dialect>(["sqlite", "postgresql"])(
    "email the person of a home on %s",
    async (dialect) => {
        // store a waiting and a sent email of the earlier release beside a message on each other channel
        const environment = testSimulation().environment("space");
        const tables = [earlier.table, ...NEIGHBORS];
        const storage = await TestDatabase.create(tables, { environment, scope: HOME, dialect });
        onTestFinished(() => storage.close());
        const { database } = storage;
        await database.migrate(tables, { scope: HOME });
        const email = { channel: "email", address: "dana@example.com" };
        const others = [
            { channel: "push", client: PHONE, user: DANA },
            { channel: "webhook" },
            { channel: "desktop", client: LAPTOP },
        ];
        const row = (to: JsonValue, settledAt: number | null): Insert<typeof earlier.table> => ({
            id: earlier.generateId(environment),
            scope: HOME,
            createdAt: 1,
            updatedAt: 1,
            to,
            sourcePackageId: space.package.id,
            sourceType: "space",
            sourceScope: HOME,
            sourceId: HOME,
            status: settledAt === null ? "pending" : "sent",
            ciphertext: settledAt === null ? "sealed" : null,
            settledAt,
        });
        const rows = [row(email, null), row(email, 2), ...others.map((to) => row(to, 2))];
        await database.transaction(
            async (transaction) => await transaction.insert(earlier.table).values(rows),
        );
        const before = await database.select().from(earlier.table).orderBy(earlier.table.id);

        // expect both emails to go to Dana after an upgrade, and all else as it was
        await database.migrate([message.table, ...NEIGHBORS], { scope: HOME });
        const after = await database.select().from(message.table).orderBy(message.table.id);
        const person = { channel: "email", user: DANA };
        expect(after).toEqual(
            before.map((each, index) => ({ ...each, to: [person, person, ...others][index] })),
        );
    },
);
