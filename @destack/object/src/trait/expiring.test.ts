import {
    TestObjectStore,
    testIdentity,
    testSimulation,
    settleControl,
    testEvents,
    serversOf,
    auditedActions,
} from "../test/index.ts";
import { expect, onTestFinished, test } from "@destack/test";
import { testCallKey } from "@destack/object/test";
import { TestDatabase } from "@destack/db/test";
import { none, permission, principal, relation, universe } from "@destack/access";
import { eq, defineDatabase, Table } from "@destack/db";
import { schema, Uuid } from "@destack/schema";
import { type Call, Scope, RequestId } from "@destack/sync";
import { Replica } from "@destack/sync/dataflow";
import { defineObject, definePackage, field, expiring } from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { tablesOf } from "../stack/db.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

/** The space containing the alerts. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000002");

/** The two people whose reminders expire at once. */
const PEOPLE = [
    "person-01996ab0-0000-7000-8000-000000000003",
    "person-01996ab0-0000-7000-8000-000000000004",
];

/** A day in milliseconds. */
const DAY = 24 * 60 * 60 * 1000;

/** Alerts removed a month after reading, or half a year after arriving unread. */
const alert = defineObject(
    {
        name: "alert",
        plural: "alerts",
        title: t`${plural(argument("count"), { one: "alert", other: "alerts" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(),
            readAt: field.time().optional(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [
            expiring([
                { after: { days: 30 }, from: "readAt" },
                { after: { days: 180 }, from: "createdAt", where: { readAt: { isNull: true } } },
            ]),
        ],
    },
    (method) => ({
        create: method.create({ fields: ["title"] }),
        update: method.update(),
        delete: method.delete(),
    }),
);

/** The database with the alerts, their access and the journal. */
const alertDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { alert }, tables: [] }],
        follows: [],
        tables: [],
    }),
});

test("remove expired objects", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const storage = await TestDatabase.create(alertDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([alert]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: {
            package: alert.package,
        },
    });
    const context = userContext(users.frank, spaceId, { environment: world });
    const create = async (title: string, times: { createdAt: number; readAt: number | null }) => {
        const created = await store
            .mutate(context.access(), {
                id: RequestId.create(world),
                calls: [alert.call("create", { spaceId, title })],
            })
            .then(([written]) => written);
        await database.transaction(
            async (transaction) =>
                await transaction
                    .update(alert.table)
                    .set(times)
                    .where(eq(alert.table.id, created.id)),
        );

        return created.id;
    };

    // read long ago, unread long ago, and read yesterday
    const now = world.clock.now();
    await create("Read long ago", { createdAt: now - 40 * DAY, readAt: now - 31 * DAY });
    await create("Unread long ago", { createdAt: now - 181 * DAY, readAt: null });
    const recent = await create("Read yesterday", {
        createdAt: now - 200 * DAY,
        readAt: now - DAY,
    });

    // remove the two expired alerts, then the third once its window passes
    expect(Object.keys(alert.procedures).toSorted()).toEqual([
        "attach",
        "create",
        "delete",
        "detach",
        "get",
        "list",
        "undo",
        "update",
    ]);
    const left = async () =>
        (await database.select({ id: alert.table.id }).from(alert.table)).map((row) => row.id);
    await settleControl(store);
    const first = await left();
    const expired = await auditedActions(database, "component");
    await simulation.jump(now + 28 * DAY);
    await settleControl(store);
    const early = await left();
    await simulation.jump(now + 29 * DAY);
    await settleControl(store);
    expect([first, expired, early, await left()]).toEqual([
        [recent],
        ["alert.expire", "alert.expire"],
        [recent],
        [],
    ]);
});

test("change an object that a rule's condition leaves out", async () => {
    // serve frank's space
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(alertDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([alert]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: alert.package },
    });
    const { clock } = world;
    const start = clock.now();
    const run = async <Result>(call: Call<Result>) => {
        const access = userContext(users.frank, spaceId, { environment: world }).access();
        const [result] = await store.mutate(access, { id: RequestId.create(world), calls: [call] });

        return result;
    };

    // read an alert after 170 days, then rename it once unread ones of its age expired
    const { id } = await run(alert.call("create", { spaceId, title: "Disk" }));
    await simulation.jump(start + 170 * DAY);
    await run(alert.call("update", { spaceId, id, readAt: clock.now() }));
    await simulation.jump(start + 185 * DAY);
    const renamed = await run(alert.call("update", { spaceId, id, title: "Disk full" }));
    expect(renamed.title).toEqual("Disk full");
});

test("leave replicated expiry to home", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // follow the alerts, replicating their table
    const replicated = defineDatabase({
        name: "main",
        ...tablesOf({ packages: [objectPackage], follows: [alert], tables: [] }),
    });
    const storage = await TestDatabase.create(replicated, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([alert], { follows: [alert] }),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: alert.package },
    });
    // replicate another space's alerts, and keep a long expired alert in each space
    const other = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000005");
    await new Replica({ name: "alerts", scope: other, tables: [alert.table] }).register(database);
    const now = world.clock.now();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(alert.table).values(
                (
                    [
                        [spaceId, "Owned"],
                        [other, "Replicated"],
                    ] as const
                )
                    .map(([scope, title]) => ({
                        id: alert.identifier(`alert-${Uuid.v7(world)}`),
                        scope,
                        owner: principal.user.reference(Scope.universe.id, users.frank),
                        title,
                        createdAt: now - 400 * DAY,
                        updatedAt: now - 400 * DAY,
                        readAt: null,
                    }))
                    .map((each) => Table.completeRow(alert.table, Table.values(alert.table, each))),
            ),
    );

    // expire the owned alert alone, leaving the replicated one to its home
    await settleControl(store);
    const left = await database.select({ title: alert.table.title }).from(alert.table);
    expect(left).toEqual([{ title: "Replicated" }]);
});

test("derive deletion for expiry", () => {
    // declare one expiring type in spaces and one in the universe alone, neither declaring delete
    const universal = defineObject({
        name: "token",
        plural: "tokens",
        title: t`${plural(argument("count"), { one: "token", other: "tokens" })}`,
        scope: Scope.universe.id,
        fields: { expiresAt: field.time() },
        access: {
            permissions: ["read"],
        },
        traits: [expiring([{ after: { days: 1 }, from: "expiresAt" }])],
    });

    // expect deletion by writers where the type declares them, else by no one
    expect([
        alert.policy.definition.permissions["delete"],
        universal.policy.definition.permissions["delete"],
    ]).toEqual([permission("write"), none()]);
});

test("expire across scopes", async () => {
    // serve reminders in two people's scopes at the universe, one expired in each
    const person = defineObject({
        name: "person",
        plural: "people",
        title: t`${plural(argument("count"), { one: "person", other: "people" })}`,
        scope: Scope.universe.id,
        fields: {},
        container: "scope",
        access: {
            permissions: { read: none() },
        },
    });
    const reminder = defineObject({
        name: "reminder",
        plural: "reminders",
        title: t`${plural(argument("count"), { one: "reminder", other: "reminders" })}`,
        scope: person,
        fields: { expiresAt: field.time() },
        access: {
            permissions: ["read"],
        },
        traits: [expiring([{ after: { milliseconds: 0 }, from: "expiresAt" }])],
    });
    await using objects = await TestObjectStore.open({
        packages: [
            definePackage({
                ...testIdentity,
                objects: [person, reminder],
            }),
        ],
        scope: universe.reference(Scope.universe.id, Scope.universe.id),
        scopes: PEOPLE.map((id) => person.reference(Scope.universe.id, id)),
    });
    const now = objects.environment.clock.now();
    await objects.database.transaction(
        async (transaction) =>
            await transaction.insert(reminder.table).values(
                PEOPLE.map((id) => ({
                    id: reminder.identifier(`reminder-${Uuid.v7(objects.environment)}`),
                    scope: person.identifier(id),
                    createdAt: now - DAY,
                    updatedAt: now - DAY,
                    expiresAt: now - 1,
                })).map((each) =>
                    Table.completeRow(reminder.table, Table.values(reminder.table, each)),
                ),
            ),
    );

    // let the store's expiry remove both, each in its own scope's mutation, failing the world otherwise
    await objects.simulation.idle();
    expect(await objects.database.select().from(reminder.table)).toEqual([]);
});
