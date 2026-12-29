import { FOLLOWER_REVISION } from "@destack/sync/test";
import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import { users, userName } from "../../tests/fixture/user.ts";
import { expect, onTestFinished, single, test, refusal } from "@destack/test";
import {
    AccessContext,
    accessGrant,
    Caller,
    Grant,
    none,
    permission,
    Policy,
    principal,
    accessRelationship,
    accessRole,
    Authorization,
    relation,
    Relationship,
    through,
    union,
    universe,
} from "@destack/access";
import { defineDatabase, eq, Table } from "@destack/db";
import { Transaction } from "@destack/db/database";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { schema } from "@destack/schema";
import { subjectContext, testCallKey } from "@destack/object/test";
import { RequestId, Subject, Scope, ObjectReference } from "@destack/sync";
import {
    defineObject,
    field,
    ObjectPolicy,
    relationship,
    role,
    CallSite,
    tablesOf,
    nested,
    presentable,
    trashable,
    shareable,
    type CallableName,
    Claim,
    claimTable,
    ObjectDescription,
} from "../index.ts";
import { space, spacePrincipal, openSpace } from "../test/space.ts";
import objectPackage from "../package.ts";
import { installation } from "../test/installed.ts";
import { argument, plural, t } from "@destack/locale";
import { claim } from "../../tests/fixture/claim.ts";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import { ObjectStore } from "../server/store.ts";

/** The package the space installs beside its own. */
const DEPLOY_PACKAGE_ID = schema
    .identifier("package")
    .parse("package-01996ab0-0000-7000-8000-0000000000d1");

/** The space whose roles and members the test follows. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000002");

test("follow roles and members", async () => {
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([role, relationship]),
        policies: [space],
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
        { within: async () => [] },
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
    const pages = store.source.relay(
        {
            ...store.source.durablePublication.subscription({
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

    // upsert a new role at once beside the predefined ones, and its binding to a member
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
    expect(await next()).toEqual(
        ["Owner", "Editor", "Commenter", "Viewer", "reviewer"].map((name) => [
            "destack__access__role",
            "insert",
            name,
        ]),
    );
    const granting = await Transaction.open(database);
    const authorization = await store.authorize(granting, SPACE_ID, context.access());
    await Relationship.grant(
        {
            object,
            role: reviewer.id,
            subject: principal.user.reference("universe", users.member),
        },
        authorization,
    );
    await granting.commit();

    // see the binding
    expect(await next()).toEqual([["destack__access__relationship", "insert", "member"]]);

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

test("refuse traits on foreign tables", () => {
    // declare roles that would be trashable
    expect(() =>
        defineObject({
            name: "role",
            plural: "roles",
            title: t`${plural(argument("count"), { one: "role", other: "roles" })}`,
            mapping: ObjectPolicy.readMapping(accessRole),
            access: {
                permissions: ["delete"],
            },
            traits: [trashable({ by: "delete", within: { days: 30 } })],
        }),
    ).toThrow(new TypeError("object 'role' over a foreign table cannot have 'trashable'"));
});

test("nest foreign tables by mapping", () => {
    // declare roles nested under any object, whose access mapping relates no parent
    expect(() =>
        defineObject({
            name: "role",
            plural: "roles",
            title: t`${plural(argument("count"), { one: "role", other: "roles" })}`,
            mapping: ObjectPolicy.readMapping(accessRole),
            traits: [nested({ in: "any", add: "role" })],
        }),
    ).toThrow(
        new TypeError("object 'role' over a foreign table has no parent relation to nest through"),
    );
});

test("grant listed permissions by roles alone", () => {
    // declare boards in spaces with a verb of their own, and cards nested in boards
    const board = defineObject({
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: space,
        fields: {},
        access: { permissions: ["read", "write", "publish"] },
    });
    const card = defineObject({
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {},
        access: { permissions: ["read", "write"] },
        traits: [nested({ in: board, add: "write" })],
    });

    // derive the standard verbs
    const standard = {
        list: permission("read"),
        read: permission("write"),
        create: permission("write"),
        write: none(),
        delete: permission("write"),
    };
    expect([board.policy.definition.permissions, card.policy.definition.permissions]).toEqual([
        { ...standard, publish: none() },
        standard,
    ]);
});

test("guard columns by field", () => {
    // declare cards showing their title alone to callers without read, a note guarded apart
    const card = defineObject({
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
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
        managerObject: "read",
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

    // need a separate permission only for the note, guarded past read
    expect(card.concealable(card.reading?.name)).toEqual(["note"]);
});

test("show whether an object was deleted with its parent", () => {
    // declare notes in a folder, deleted with it and presented by their title
    const folder = defineObject({
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: space,
        fields: {},
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [trashable({ within: { days: 1 }, by: "write" })],
    });
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { title: field.string(), text: field.string() },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [
            nested({ in: folder, delete: "trash", add: "write" }),
            presentable({ title: "title" }),
            trashable({ within: { days: 1 }, by: "write" }),
        ],
    });

    // guard the text, and none of the columns telling the note's phase and place
    const shown = ["title", "text", "folderId", "deletedAt", "isTrashedWithParent"];
    expect(shown.map((name) => [name, note.guards[name]])).toEqual([
        ["title", undefined],
        ["text", "read"],
        ["folderId", undefined],
        ["deletedAt", undefined],
        ["isTrashedWithParent", undefined],
    ]);
});

test("reveal personal fields guarded by read", () => {
    // declare contacts showing their name alone to callers without read
    const contact = defineObject({
        name: "contact",
        plural: "contacts",
        title: t`${plural(argument("count"), { one: "contact", other: "contacts" })}`,
        scope: space,
        fields: {
            name: field.string(),
            phone: field.string().personal(),
        },
        access: {
            permissions: ["read"],
            guard: { read: "read", except: ["name"] },
        },
    });

    // reveal a shown phone, though only the type's read guards it
    const row = { name: "Ada", phone: "+41 00 000 00 00" };
    expect([contact.reveals([row], [[]]), contact.reveals([row], [["phone"]])]).toEqual([
        true,
        false,
    ]);
});

/** Declare cards with a guard and validate them, as serving them does. */
function validateCard(guard: { readonly read: string; readonly except: readonly string[] }): void {
    defineObject({
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: { title: field.string() },
        access: {
            permissions: ["read"],
            guard: guard,
        },
    }).requireValid();
}

test("refuse invalid guards", () => {
    // validate, as serving a type does, a guard showing an unknown column, then one reading through an unknown permission

    expect(() => validateCard({ read: "read", except: ["subtitle"] })).toThrow(
        new TypeError("object 'card' guard names no field 'subtitle'"),
    );
    expect(() => validateCard({ read: "inspect", except: ["title"] })).toThrow(
        new TypeError("object 'card' guard has no permission 'inspect'"),
    );
});

test("place universe types", () => {
    // read where a universe type, an any-scope type and a space type live
    const universal = defineObject({
        name: "anchor",
        plural: "anchors",
        title: t`${plural(argument("count"), { one: "anchor", other: "anchors" })}`,
        scope: "universe",
    });
    const anywhere = defineObject({
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "badge", other: "badges" })}`,
    });
    const spaced = defineObject({
        name: "marker",
        plural: "markers",
        title: t`${plural(argument("count"), { one: "marker", other: "markers" })}`,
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

test("authorize repeated types", async () => {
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
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, SPACE_ID), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([role, relationship]),
        policies: [space, role, role],
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: role.package },
    });

    // map the role's table once
    const { packageId, name } = role.policy.definition;
    expect(store.authorizer.schema.requireMapping({ packageId, type: name }).table).toBe(
        role.table,
    );
});

test("delete grants on uninstall", async () => {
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
    const store = await ObjectStore.memory(principal.space.reference("universe", SPACE_ID), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([installation]),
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
    const calls = [
        installation.call("delete", target),
        installation.call("finalize", { ...target, finalizer: "install" }),
    ];
    for (const call of calls) {
        await store.mutate(
            caller,
            { id: RequestId.create(world), calls: [call] },
            {
                site: CallSite.store,
            },
        );
    }

    // leave only the other delegate's grant
    const remaining = await database.select().from(accessGrant);
    expect(remaining.map((row) => Table.record(accessGrant, row).delegate)).toEqual([other]);
});

test("keep represented relations", () => {
    // represent a policy whose holders stay concealed
    const badge = new Policy(space.package, {
        name: "badge",
        relations: { holder: { subjects: [principal.user], concealed: true, onDelete: "cascade" } },
        permissions: {},
    });
    const represented = defineObject({
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "badge", other: "badges" })}`,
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

test("make principals partitions", () => {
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
            title: t`${plural(argument("count"), { one: "site", other: "sites" })}`,
            scope: space,
            fields: {},
            access: {
                represents: site,
                permissions: { read: none(), manage: none() },
            },
            traits: [shareable({})],
        },
        (method) => ({ create: method.create({ permission: "manage" }) }),
    );
    const shared = defineObject(
        {
            name: "room",
            plural: "rooms",
            title: t`${plural(argument("count"), { one: "room", other: "rooms" })}`,
            scope: space,
            fields: {},
            access: {
                represents: room,
                permissions: { read: none(), manage: none() },
            },
            traits: [shareable({})],
        },
        (method) => ({ create: method.create({ permission: "manage" }) }),
    );

    // inherit the partition on the policy and the type, which shares like a row
    expect({
        partitioned: [
            partitioned.policy.definition.partition,
            partitioned.isPartition,
            Object.keys(partitioned.methods).toSorted(),
        ],
        shared: [shared.policy.definition.partition, shared.isPartition, shared.has(shareable)],
    }).toEqual({
        partitioned: [true, true, ["attach", "create", "detach", "get", "list"]],
        shared: [undefined, false, true],
    });
});

/** The space with the assets. */
const homeId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000021");

/** The owner space of the assets, whose principal has its owner role. */
const holderId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000022");

/** A space that is the owner of nothing in the home. */
const rivalId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000023");

/** Assets stored in one space with another as owner, managed by the roles of the owner space. */
const declared = defineObject(
    {
        name: "asset",
        plural: "assets",
        title: t`${plural(argument("count"), { one: "asset", other: "assets" })}`,
        scope: space,
        owner: "holder",
        fields: {
            /** The owner space of the asset. */
            holder: field.reference(space).relate("holder"),
            /** The asset's name, unique within its owner. */
            name: field.string(),
        },
        indexes: { name: { on: ["holder", "name"], across: () => universe } },
        access: {
            permissions: { read: through("holder", "read"), manage: none() },
        },
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        /** Count the owner's assets, checked as on a new asset of the owner in the input. */
        count: method.mutation({
            title: t`Count`,
            permission: "manage",
            target: "scope",
            input: schema.object({ holder: ObjectReference }),
            output: schema.object({ count: schema.int() }),
        }),
    }),
);

/** The assets, counted by owner. */
const asset = declared.implement({
    methods: {
        count: async (call) => ({
            count: (
                await call
                    .read(declared)
                    .findMany({ where: { holder: { id: space.identifier(call.input.holder.id) } } })
            ).length,
        }),
    },
});

/** The database with the assets, their access, the replicated spaces and the journal. */
const assetDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { asset }, tables: [] }],
        follows: [],
        tables: [claimTable, space.table],
    }),
});

test("map owners in the universe", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(assetDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());

    // claim the asset's name under its owner, keyed within the universe
    const row = { id: "asset-1", scope: homeId, holderId, name: "lamp" };
    const claims = await Claim.list(asset, row, storage.database.snapshot());
    expect({
        owner: asset.mapping.owner,
        relation: asset.mapping.relations["holder"],
        claims: claims.map((entry) => [entry.key, entry.owner]),
    }).toEqual({
        owner: "holder",
        relation: { column: "holderId", scope: Scope.universe.id },
        claims: [[JSON.stringify([Scope.universe.id, holderId, "lamp"]), holderId]],
    });
});

test("map cross-scope references", () => {
    // declare teams and vaults in spaces, and items in vaults with a team owner, tagged beside them
    const team = defineObject({
        name: "team",
        plural: "teams",
        title: t`${plural(argument("count"), { one: "team", other: "teams" })}`,
        scope: space,
        fields: {},
        container: "scope",
        access: {
            permissions: { read: none() },
        },
    });
    const vault = defineObject({
        name: "vault",
        plural: "vaults",
        title: t`${plural(argument("count"), { one: "vault", other: "vaults" })}`,
        scope: space,
        fields: {},
        container: "scope",
        access: {
            permissions: { read: none() },
        },
    });
    const tag = defineObject({
        name: "tag",
        plural: "tags",
        title: t`${plural(argument("count"), { one: "tag", other: "tags" })}`,
        scope: vault,
        fields: {},
        access: {
            permissions: { read: none() },
        },
    });
    const item = defineObject({
        name: "item",
        plural: "items",
        title: t`${plural(argument("count"), { one: "item", other: "items" })}`,
        scope: vault,
        owner: "team",
        fields: {
            team: field.reference(team).relate("team"),
            tag: field.reference(tag).relate("tag"),
        },
        access: {
            permissions: { read: union(through("team", "read"), through("tag", "read")) },
        },
    });

    // follow the team in any scope, and the tag in the item's scope
    expect(item.mapping.relations).toEqual({
        team: { column: "teamId", scope: "*" },
        tag: { column: "tagId" },
    });
});

test("relate members of structs and variants", () => {
    // let the lead in a visit's team and the person invited to it read the visit
    const visit = defineObject({
        name: "visit",
        plural: "visits",
        title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
        scope: space,
        fields: {
            team: field.struct({ lead: field.subject(), size: field.integer() }),
            guest: field.variant({
                person: { title: t`Person`, members: { subject: field.subject() } },
                room: { title: t`Room`, members: { floor: field.integer() } },
            }),
        },
        access: {
            permissions: {
                read: union(relation("team-lead"), relation("guest-person-subject")),
            },
        },
    });

    // declare a relation per member the policy reads, mapped to the member's own columns
    expect({
        declared: Object.keys(visit.policy.definition.relations),
        mapped: visit.mapping.relations,
    }).toEqual({
        declared: ["team-lead", "guest-person-subject"],
        mapped: {
            "team-lead": {
                column: "teamLeadId",
                subject: {
                    packageId: "teamLeadPackageId",
                    type: "teamLeadType",
                    scope: "teamLeadScope",
                },
            },
            "guest-person-subject": {
                column: "guestPersonSubjectId",
                subject: {
                    packageId: "guestPersonSubjectPackageId",
                    type: "guestPersonSubjectType",
                    scope: "guestPersonSubjectScope",
                },
            },
        },
    });
});

test("refuse unrelated owners", () => {
    expect(() =>
        ObjectDescription.of(
            defineObject({
                name: "orphan",
                plural: "orphans",
                title: t`${plural(argument("count"), { one: "orphan", other: "orphans" })}`,
                scope: space,
                owner: "holder",
                fields: { name: field.string() },
            }),
        ),
    ).toThrow("object 'orphan' takes its owner from 'holder', but no reference relates it");
});

test("let owner roles create", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store assets in a public home with a private holder as owner, beside a rival space
    const storage = await TestDatabase.create(assetDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    for (const id of [homeId, holderId, rivalId]) {
        await openSpace(storage.database, world, id, id === holderId ? "private" : "public");
        await storage.database.transaction(
            async (transaction) =>
                await transaction.insert(space.table).values(
                    Table.completeRow(
                        space.table,
                        Table.values(space.table, {
                            id,
                            scope: Scope.universe.id,
                            createdAt: 0,
                            updatedAt: 0,
                        }),
                    ),
                ),
        );
    }
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, homeId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(homeId),
        servers: serversOf([asset]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: asset.package },
        directory: { claim },
    });
    const call = <Name extends CallableName<typeof asset>>(
        by: string,
        name: Name,
        input: NoInfer<RequestInput<typeof asset, Name>>,
    ) =>
        refusal(
            request(
                store,
                asset,
                name,
                homeId,
                { requestId: RequestId.create(world), ...input },
                subjectContext(spacePrincipal(by), homeId, { environment: world }),
            ),
        );

    // create and count as the holder, hide its assets from the rival, and refuse the rival's count openly
    const holder = () => space.reference(Scope.universe.id, holderId);
    expect([
        await call(holderId, "create", { holder: holder(), name: "lamp" }),
        await call(holderId, "count", { holder: holder() }),
        await call(rivalId, "create", { holder: holder(), name: "desk" }),
        // compare the refusal without its message, which names an unused identifier (see authorizeScoped)
        await call(rivalId, "count", { holder: holder() }).then((counted) =>
            Array.isArray(counted) ? counted.slice(0, 2) : counted,
        ),
    ]).toEqual([
        "done",
        "done",
        ["NOT_FOUND", "OBJECT_NOT_FOUND", "asset not found"],
        ["FORBIDDEN", "PERMISSION_DENIED"],
    ]);
});

/** Stickers stored in a space without an owner, decided only by the space's roles. */
const sticker = defineObject(
    {
        name: "sticker",
        plural: "stickers",
        title: t`${plural(argument("count"), { one: "sticker", other: "stickers" })}`,
        scope: space,
        fields: {
            /** The sticker's name. */
            name: field.string(),
        },
        access: {
            permissions: { read: none(), manage: none() },
        },
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

/** The database with the assets beside the stickers. */
const stickerDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { asset, sticker }, tables: [] }],
        follows: [],
        tables: [claimTable, space.table],
    }),
});

test("allow owners into private homes", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store assets and stickers in a private home, with the holder as owner, beside a rival space
    const storage = await TestDatabase.create(stickerDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    for (const id of [homeId, holderId, rivalId]) {
        await openSpace(storage.database, world, id, "private");
        await storage.database.transaction(
            async (transaction) =>
                await transaction.insert(space.table).values(
                    Table.completeRow(
                        space.table,
                        Table.values(space.table, {
                            id,
                            scope: Scope.universe.id,
                            createdAt: 0,
                            updatedAt: 0,
                        }),
                    ),
                ),
        );
    }
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, homeId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(homeId),
        servers: serversOf([asset, sticker]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: asset.package },
        directory: { claim },
    });
    const create = <Type extends typeof asset | typeof sticker, Name extends CallableName<Type>>(
        by: string,
        type: Type,
        name: Name,
        input: NoInfer<RequestInput<Type, Name>>,
    ) =>
        refusal(
            request(
                store,
                type,
                name,
                homeId,
                { requestId: RequestId.create(world), ...input },
                subjectContext(spacePrincipal(by), homeId, { environment: world }),
            ),
        );

    // create the home's first asset as its holder, and hide the home from the rival's asset and sticker
    const holderOf = () => space.reference(Scope.universe.id, holderId);
    expect([
        await create(holderId, asset, "create", { holder: holderOf(), name: "lamp" }),
        await create(rivalId, asset, "create", { holder: holderOf(), name: "desk" }),
        await create(rivalId, sticker, "create", { name: "star" }),
    ]).toEqual([
        "done",
        ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${homeId}' not found`],
        ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${homeId}' not found`],
    ]);
});

test("read the governing scope of a scope and of an object in it", () => {
    const room = space.reference(
        "account-01996ab0-0000-7000-8000-000000000001",
        "space-01996ab0-0000-7000-8000-000000000002",
    );
    const app = installation.reference(
        "space-01996ab0-0000-7000-8000-000000000002",
        "installation-01996ab0-0000-7000-8000-000000000003",
    );

    expect([space.governingScope(room), installation.governingScope(app)]).toEqual([
        "space-01996ab0-0000-7000-8000-000000000002",
        "space-01996ab0-0000-7000-8000-000000000002",
    ]);
});
