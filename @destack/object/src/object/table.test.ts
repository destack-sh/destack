import { Expression } from "@destack/db";
import { expect, test, onTestFinished, refusal } from "@destack/test";
import { ObjectTable } from "./table.ts";
import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import { type Call, RequestId, Scope } from "@destack/sync";
import { AccessContext, Caller, none, accessRole, Role, Manager } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { schema } from "@destack/schema";
import { testCallKey } from "@destack/object/test";
import { defineObject, field, ObjectPolicy, role, tablesOf } from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

test("read removed fields by column", () => {
    // convert a label from a removed task kind and the kept title, and rename the old summary
    const label = Expression.case(
        Expression.column("taskKind"),
        [{ when: "bug", then: Expression.literal("Bug") }],
        Expression.column("title"),
    );
    const convert = { 2: { label, description: Expression.column("summary") } };
    const columns = { title: {}, label: {}, description: {} };

    // expect the removed field read by its snake-cased column and the rename left to the table's moves
    expect(ObjectTable.conversions({ convert }, columns)).toEqual({
        2: {
            label: Expression.case(
                Expression.column("task_kind"),
                [{ when: "bug", then: Expression.literal("Bug") }],
                Expression.column("title"),
            ),
        },
    });
});

/** The space the tiers live in. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The free tier, the same row in every database. */
const FREE = schema.identifier("tier").parse("tier-00000000-0000-7000-8000-000000000001");

/** Plan tiers, the free one predefined. */
const tier = defineObject(
    {
        name: "tier",
        plural: "tiers",
        title: t`${plural(argument("count"), { one: "tier", other: "tiers" })}`,
        scope: space,
        fields: { name: field.string() },
        predefined: [
            {
                id: FREE,
                createdAt: 0,
                createdBy: null,
                updatedAt: 0,
                updatedBy: null,
                revision: 1,
                labels: {},
                ...Manager.values(null),
                detachedAt: null,
                detachedFields: [],
                scope: spaceId,
                name: "free",
            },
        ],
        access: {
            permissions: { read: none(), manage: none() },
        },
    },
    (method) => ({
        list: method.list(),
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage", fields: ["name"] }),
        updateMany: method.updateMany({ permission: "manage", fields: ["name"], match: ["name"] }),
        delete: method.delete({ permission: "manage" }),
    }),
);

test("store predefined rows", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the tiers to their space
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { tier }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([tier]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: tier.package },
    });
    const caller = AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now());
    const mutate = (call: Call) =>
        refusal(store.mutate(caller, { id: RequestId.create(world), calls: [call] }));

    // list the free tier, then write it by identifier, by match and by a chosen identifier
    const { items } = await store.query(caller, tier.call("list", { spaceId }));
    const predefined = `cannot write tier '${FREE}': predefined`;
    expect({
        listed: items.map((item) => [item.id, item.name]),
        updated: await mutate(tier.call("update", { spaceId, id: FREE, name: "gratis" })),
        matched: await mutate(
            tier.call("updateMany", { spaceId, where: { name: "free" }, name: "gratis" }),
        ),
        deleted: await mutate(tier.call("delete", { spaceId, id: FREE })),
        created: await mutate(tier.call("create", { spaceId, id: FREE, name: "free" })),
    }).toEqual({
        listed: [[FREE, "free"]],
        updated: ["PRECONDITION_FAILED", "OBJECT_BLOCKED", predefined],
        matched: ["PRECONDITION_FAILED", "OBJECT_BLOCKED", predefined],
        deleted: ["PRECONDITION_FAILED", "OBJECT_BLOCKED", predefined],
        created: ["PRECONDITION_FAILED", "OBJECT_BLOCKED", predefined],
    });
});

test("predefine the share roles", () => {
    // read the roles' predefined rows, and declare roles with separate rows
    expect(role.predefined.map((row) => row["id"])).toEqual([
        Role.OWNER.id,
        Role.VIEWER.id,
        Role.COMMENTER.id,
        Role.EDITOR.id,
    ]);
    const mapping = ObjectPolicy.readMapping(accessRole);
    expect(() =>
        defineObject({
            name: "role",
            plural: "roles",
            title: t`${plural(argument("count"), { one: "role", other: "roles" })}`,
            mapping,
            predefined: [],
        }),
    ).toThrow(new TypeError("object 'role' over a foreign table cannot have 'predefined'"));
});
