import { FOLLOWER_REVISION } from "@destack/sync/test";
import { testSimulation, testEvents, serversOf, TestObjectStore } from "../src/test/index.ts";
import { users, userName } from "./fixture/user.ts";
import { expect, expectTypeOf, onTestFinished, single, test } from "@destack/test";
import {
    AccessContext,
    accessGrant,
    Caller,
    Grant,
    none,
    Policy,
    principal,
    accessRelationship,
    accessRole,
    Authorization,
    Relationship,
} from "@destack/access";
import { defineDatabase, eq, Table } from "@destack/db";
import { Transaction } from "@destack/db/database";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { schema } from "@destack/schema";

import { subjectContext, testCallKey } from "@destack/object/test";
import { RequestId, Subject, Scope } from "@destack/sync";
import {
    defineObject,
    field,
    ObjectPolicy,
    relationship,
    role,
    CallSite,
    tablesOf,
    nested,
    recoverable,
    shareable,
} from "../src/index.ts";
import { space, spacePrincipal } from "../src/test/space.ts";
import objectPackage from "../src/package.ts";
import { installation } from "../src/test/installed.ts";
import { argument, plural, t } from "@destack/locale";

/** The package the space installs beside its own. */
const DEPLOY_PACKAGE_ID = schema
    .identifier("package")
    .parse("package-01996ab0-0000-7000-8000-0000000000d1");

/** The space whose roles and members the test follows. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000002");

test("follow a space's roles and the members bound to them as the owner defines and binds them", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { role }, tables: [] }],
                follows: [],
                tables: [space.table],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;

    // reference the owner and the space of the owner
    const owner = principal.user.reference("universe", users.owner);
    const object = space.reference("universe", SPACE_ID);

    // serve the space's roles and relationships to the owner
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([role, relationship]),
        policies: [space],
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: {
            package: role.package,
        },
    });
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values(
                Table.completeRow(
                    space.table,
                    Table.values(space.table, {
                        id: SPACE_ID,
                        scope: "universe",
                        createdAt: 1,
                        updatedAt: 1,
                    }),
                ),
            ),
    );

    // bear the space at its home, its owner bound in the universe and replicated here
    const born = await Transaction.open(database);
    await new Authorization(
        store.authorizer,
        born,
        () => AccessContext.of(Caller.of(owner), world.clock.now()),
        world,
    ).receive(object, []);
    await born.commit();
    await new TestAccess(database, world).replicateOwner(object, owner);
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const context = subjectContext(principal.user.reference("universe", users.owner), SPACE_ID, {
        environment: world,
        signal: controller.signal,
    });

    // follow the space's roles and the relationships inside it, its owner bound beside its row
    const pages = store.source.relayed(
        {
            ...store.source.queriesPublication.subscription({
                name: "objects",
                scope: SPACE_ID,
                target: SPACE_ID,
                parameters: {
                    queries: {
                        roles: role.query(),
                        members: relationship.query(),
                    },
                },
            }),
            revision: FOLLOWER_REVISION,
        },
        context,
    );
    const next = async () => {
        // skip the pages without changes
        let read = await pages.next();
        while (read.done !== true && read.value.changes.length === 0) {
            read = await pages.next();
        }
        if (read.done === true) {
            throw new TypeError("the sync stream ended before a change");
        }
        const page = read.value;

        // label each role by its name, and each relationship by its subject
        return page.changes.map((change) => [
            change.table,
            change.operation,
            change.row["name"] ?? userName(schema.string().parse(change.row["subjectId"])),
        ]);
    };

    // upsert a new role at once and its binding to a member
    const reviewer = await store
        .mutate(context.access(), {
            id: RequestId.create(world),
            calls: [
                role.call("create", {
                    scope: SPACE_ID,
                    name: "reviewer",
                    description: "Reviews the space",
                    permissions: [],
                }),
            ],
        })
        .then(([written]) => written);
    expect(await next()).toEqual([["destack__access__role", "insert", "reviewer"]]);
    const granting = await Transaction.open(database);
    const authorization = await store.authorize(granting, SPACE_ID, context.access());
    const before = authorization.isCurrent;
    await Relationship.grant(
        {
            object,
            role: reviewer.id,
            subject: principal.user.reference("universe", users.member),
        },
        authorization,
    );
    const after = authorization.isCurrent;
    await granting.commit();

    // see the binding, and the authorization outdated by the write it made
    expect([await next(), before, after]).toEqual([
        [["destack__access__relationship", "insert", "member"]],
        true,
        false,
    ]);

    // read the role back with its permissions, and the binding as granted
    const bound = single(
        await database
            .select()
            .from(accessRelationship)
            .where(eq(accessRelationship.roleId, reviewer.id)),
    );
    expect([
        await store.query(context.access(), role.call("get", { scope: SPACE_ID, id: reviewer.id })),
        await store.query(
            context.access(),
            relationship.call("get", { scope: SPACE_ID, id: bound.id }),
        ),
    ]).toEqual([
        {
            id: reviewer.id,
            scope: SPACE_ID,
            name: "reviewer",
            description: "Reviews the space",
            permissions: [],
            revision: reviewer.revision,
        },
        Relationship.decode(Table.record(accessRelationship, bound)),
    ]);
});

test("refuse traits on an object type over a foreign table", () => {
    // declare roles that would be recoverable
    expect(() =>
        defineObject({
            name: "role",
            plural: "roles",
            title: t`${plural(argument("count"), { one: "Role", other: "Roles" })}`,
            mapping: ObjectPolicy.readMapping(accessRole),
            access: {
                permissions: ["delete"],
            },
            traits: [recoverable({ by: "delete", within: { days: 30 } })],
        }),
    ).toThrow(new TypeError("object 'role' over a foreign table cannot have 'recoverable'"));
});

test("nest objects over a foreign table only through its mapping's parent relation", () => {
    // declare roles nested under any object, whose access mapping relates no parent
    expect(() =>
        defineObject({
            name: "role",
            plural: "roles",
            title: t`${plural(argument("count"), { one: "Role", other: "Roles" })}`,
            mapping: ObjectPolicy.readMapping(accessRole),
            traits: [nested({ in: "any", add: "role" })],
        }),
    ).toThrow(
        new TypeError("object 'role' over a foreign table has no parent relation to nest through"),
    );
});

test("guard every column but the identifier, the scope and the shown ones, each field keeping its own guard", () => {
    // declare cards showing their title alone to callers without read, a note guarded apart
    const card = defineObject({
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "Card", other: "Cards" })}`,
        scope: space,
        fields: {
            title: field.string(),
            note: field.string().optional().guard({ read: "manage" }),
        },
        access: {
            permissions: ["read", "manage"],
            guard: { read: "read", except: ["title"] },
        },
    });

    expect(card.guards).toEqual({
        createdAt: "read",
        createdById: "read",
        createdByPackageId: "read",
        createdByScope: "read",
        createdByType: "read",
        detachedAt: "read",
        detachedFields: "read",
        managerInstallationId: "read",
        managerName: "read",
        managerPackageId: "read",
        note: "manage",
        revision: "read",
        labels: "read",
        updatedAt: "read",
        updatedById: "read",
        updatedByPackageId: "read",
        updatedByScope: "read",
        updatedByType: "read",
    });
});

/** Declare cards with a guard and validate them, as serving them does. */
function validateCard(guard: { readonly read: string; readonly except: readonly string[] }): void {
    defineObject({
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "Card", other: "Cards" })}`,
        scope: space,
        fields: { title: field.string() },
        access: {
            permissions: ["read"],
            guard: guard,
        },
    }).requireValid();
}

test("refuse a type's guard showing a column the type lacks, or guarded by a permission it lacks", () => {
    // validate, as serving a type does, a guard showing an unknown column, then one reading through an unknown permission

    expect(() => validateCard({ read: "read", except: ["subtitle"] })).toThrow(
        new TypeError("object 'card' guard names no field 'subtitle'"),
    );
    expect(() => validateCard({ read: "inspect", except: ["title"] })).toThrow(
        new TypeError("object 'card' guard has no permission 'inspect'"),
    );
});

test("live in the universe when listed there or when living in any scope, and not inside one scope type", () => {
    // read where a universe type, an any-scope type and a space type live
    const universal = defineObject({
        name: "anchor",
        plural: "anchors",
        title: t`${plural(argument("count"), { one: "Anchor", other: "Anchors" })}`,
        scope: "universe",
    });
    const anywhere = defineObject({
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "Badge", other: "Badges" })}`,
    });
    const spaced = defineObject({
        name: "marker",
        plural: "markers",
        title: t`${plural(argument("count"), { one: "Marker", other: "Markers" })}`,
        scope: space,
    });

    // accept the first two in the universe, the any-scope one living in any scope
    expect(
        [universal, anywhere, spaced].map((type) => [type.isInUniverse, type.isAnyScope]),
    ).toEqual([
        [true, false],
        [true, true],
        [false, false],
    ]);
});

test("authorize an object type that the objects and the policies list several times", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve roles and list them twice among the policies, as composed extensions do
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { role }, tables: [] }],
                follows: [],
                tables: [space.table],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const store = await TestObjectStore.receive(space.reference(Scope.universe.id, SPACE_ID), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([role, relationship]),
        policies: [space, role, role],
        database: storage.database,
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: role.package },
    });

    // map the role's table once
    const { packageId, name } = role.policy.definition;
    expect(store.authorizer.requireMapping({ packageId, type: name }).table).toBe(role.table);
});

test("delete the grants of an installation as its uninstall finalizes", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve a space's installations to its owner
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage],
                follows: [],
                tables: [installation.table],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const owner = principal.user.reference("universe", users.owner);

    // bear the space at its home, its owner bound in the universe and replicated here
    const store = await TestObjectStore.receive(principal.space.reference("universe", SPACE_ID), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([installation]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: installation.package },
    });
    await new TestAccess(database, world).replicateOwner(
        principal.space.reference("universe", SPACE_ID),
        owner,
    );

    // install a package from the store's code as its owner, and grant the owner's authority to it beside another delegate
    const caller = subjectContext(owner, SPACE_ID, { environment: world }).access();
    const [created] = await store.mutate(
        caller,
        {
            id: RequestId.create(world),
            calls: [
                installation.call("create", {
                    ...installation.in(SPACE_ID),
                    packageId: DEPLOY_PACKAGE_ID,
                    name: "deploy",
                }),
            ],
        },
        { site: CallSite.store },
    );
    const delegate = installation.reference(
        SPACE_ID,
        schema.looseObject({ id: schema.string() }).parse(created).id,
    );
    const other = principal.user.reference("universe", users.other);
    const grant = (id: string, to: Subject) => ({
        id: schema.identifier("grant").parse(id),
        scope: "universe",
        delegator: Subject.object(owner),
        delegate: Subject.object(to),
        delegateSpaceId: Grant.spaceId(to),
        permissions: [],
        expiresAt: world.clock.now() + 60_000,
        createdAt: 1,
    });
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(accessGrant)
                .values(
                    [
                        grant("grant-01996ab0-0000-7000-8000-000000000001", delegate),
                        grant("grant-01996ab0-0000-7000-8000-000000000002", other),
                    ].map((each) =>
                        Table.completeRow(accessGrant, Table.values(accessGrant, each)),
                    ),
                ),
    );

    // uninstall the installation from the store's code, then finalize it as its controller does
    const target = { ...installation.in(SPACE_ID), id: delegate.id };
    for (const method of ["delete", "finalize"] as const) {
        await store.mutate(
            caller,
            { id: RequestId.create(world), calls: [installation.call(method, target)] },
            { site: CallSite.store },
        );
    }

    // leave only the other delegate's grant
    const remaining = await database.select().from(accessGrant);
    expect(remaining.map((row) => Table.record(accessGrant, row).delegate)).toEqual([other]);
});

test("leave a represented policy's relations whole, a concealed one concealed", () => {
    // represent a policy whose holders stay concealed
    const badge = new Policy(space.package, {
        name: "badge",
        relations: { holder: { subjects: [principal.user], concealed: true, onDelete: "cascade" } },
        permissions: {},
    });
    const represented = defineObject({
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "Badge", other: "Badges" })}`,
        scope: space,
        fields: {},
        access: {
            represents: badge,
            permissions: [],
        },
    });

    expect(represented.policy.definition.relations["holder"]).toEqual(
        badge.definition.relations["holder"],
    );
});

test("make each object a partition when the principal it stands for declares one, deriving no sharing methods", () => {
    // represent a shared scope policy whose objects are partitions, and one whose objects are not
    const site = new Policy(space.package, {
        name: "site",
        permissions: {},
        scope: true,
        partition: true,
    });
    const room = new Policy(space.package, { name: "room", permissions: {}, scope: true });
    const partitioned = defineObject(
        {
            name: "site",
            plural: "sites",
            title: t`${plural(argument("count"), { one: "Site", other: "Sites" })}`,
            scope: space,
            fields: {},
            access: {
                represents: site,
                permissions: { read: none(), manage: none() },
            },
            traits: [shareable({})],
        },
        (method) => ({ create: method.create("manage") }),
    );
    const shared = defineObject(
        {
            name: "room",
            plural: "rooms",
            title: t`${plural(argument("count"), { one: "Room", other: "Rooms" })}`,
            scope: space,
            fields: {},
            access: {
                represents: room,
                permissions: { read: none(), manage: none() },
            },
            traits: [shareable({})],
        },
        (method) => ({ create: method.create("manage") }),
    );

    // inherit the partition on the policy and the type, which then shares through its relationships alone, in its type as well
    expectTypeOf(partitioned.methods).not.toHaveProperty("grant");
    expectTypeOf(shared.methods).toHaveProperty("grant");
    expect({
        partitioned: [
            partitioned.policy.definition.partition,
            partitioned.isPartition,
            Object.keys(partitioned.methods).toSorted(),
        ],
        shared: [shared.policy.definition.partition, shared.isPartition, "grant" in shared.methods],
    }).toEqual({
        partitioned: [
            true,
            true,
            ["attach", "create", "delete", "detach", "get", "list", "update"],
        ],
        shared: [undefined, false, true],
    });
});
