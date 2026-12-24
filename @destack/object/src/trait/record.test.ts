import {
    testSimulation,
    testEvents,
    serversOf,
    TestObjectStore,
    testCallKey,
    testIdentity,
} from "../test/index.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { AccessContext, Caller, none, principal, relation, through } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { Identifier, schema } from "@destack/schema";
import { RequestId, ObjectReference, Scope, Subject } from "@destack/sync";
import {
    type MethodInput,
    defineObject,
    definePackage,
    field,
    archivable,
    authored,
    controlled,
    customizable,
    mergeable,
    numbered,
    orderable,
    presentable,
    searchable,
    shareable,
    suspendable,
    templated,
    tracked,
    trashable,
    tablesOf,
    ObjectDescription,
    type CallableName,
    nested,
} from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users, userName } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { defineDatabase, Change, Table, TABLE } from "@destack/db";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import { ObjectStore } from "../server/store.ts";

/** The public space containing the handles. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** A private space nobody reads. */
const privateId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000002");

/** The authentication creating a handle asks for: several factors within ten minutes. */
const RECENT = { assurance: 2, maxAge: 10 * 60 * 1000 };

/** Names unique within a space, created by their user after strong authentication. */
const handle = defineObject(
    {
        name: "handle",
        plural: "handles",
        title: t`${plural(argument("count"), { one: "handle", other: "handles" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user),
            name: field.string(schema.string().min(1)),
        },
        constraints: {
            name: { kind: "unique", on: ["scope", "name"] },
        },
        access: {
            permissions: { read: relation("owner"), create: relation("owner") },
            reserved: ["create", "read"],
            elevated: { create: RECENT },
        },
    },
    (method) => ({
        create: method.create(),
        claim: method.create({ onConflict: { key: "name" } }),
        adopt: method.create({ onConflict: { key: "id" } }),
    }),
);

/** Visits of named places, unique by name, each moving its time on a repeat visit. */
const visit = defineObject(
    {
        name: "visit",
        plural: "visits",
        title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user),
            name: field.string(schema.string().min(1)),
            seenAt: field.time().now(),
        },
        constraints: {
            name: { kind: "unique", on: ["scope", "name"] },
        },
        access: {
            permissions: { read: relation("owner"), create: relation("owner") },
            reserved: ["create", "read"],
        },
    },
    (method) => ({
        create: method.create({ onConflict: { key: "name", update: ["seenAt"] } }),
    }),
);

/** Flags unique by label among the live ones, whose creation of a live label changes its colour. */
const flag = defineObject(
    {
        name: "flag",
        plural: "flags",
        title: t`${plural(argument("count"), { one: "flag", other: "flags" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user),
            label: field.string(schema.string().min(1)),
            color: field.string(schema.string().min(1)),
            retiredAt: field.time().optional(),
        },
        constraints: {
            live: {
                kind: "index",
                on: ["scope", "label"],
                unique: true,
                where: { retiredAt: { isNull: true } },
            },
        },
        access: {
            permissions: { read: relation("owner"), create: relation("owner") },
            reserved: ["create", "read"],
        },
    },
    (method) => ({
        create: method.create({ onConflict: { key: "live", update: ["color"] } }),
    }),
);

test("report conflicts to permitted callers", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { handle }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    await openSpace(storage.database, world, privateId, "private");

    // serve the handles to the user each call refers to
    let level = 2;
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([handle]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: handle.package,
        },
    });
    const create = (
        user: Identifier<"user">,
        input: {
            readonly owner: ObjectReference & { readonly id: Identifier<"user"> };
            readonly name: string;
            readonly id?: string;
        },
        scope = spaceId,
    ) => {
        const context = userContext(user, scope, {
            environment: world,
            assurance: { level, authenticatedAt: world.clock.now() },
        });

        return store
            .mutate(context.access(), {
                id: RequestId.create(world),
                calls: [handle.call("create", { spaceId: scope, ...input })],
            })
            .then(([written]) => written);
    };

    // take a name and an identifier as alice
    const taken = await create(users.alice, {
        owner: principal.user.reference("universe", users.alice),
        name: "notes",
    });

    // tell bob of the taken name and identifier only for a handle he may create
    expect(
        await refusal(
            create(users.bob, {
                owner: principal.user.reference("universe", users.bob),
                name: "notes",
            }),
        ),
    ).toEqual([
        "CONFLICT",
        "OBJECT_EXISTS",
        "'handle' with the same 'scope and name' already exists",
    ]);
    expect(
        await refusal(
            create(users.bob, {
                owner: principal.user.reference("universe", users.bob),
                name: "tasks",
                id: taken.id,
            }),
        ),
    ).toEqual(["CONFLICT", "ID_EXISTS", "'handle' identifier already exists"]);

    // find nothing for a handle bob may not create, taken or free
    const refusals: unknown[] = [];
    for (const input of [
        { owner: principal.user.reference("universe", users.alice), name: "notes" },
        { owner: principal.user.reference("universe", users.alice), name: "tasks", id: taken.id },
        { owner: principal.user.reference("universe", users.alice), name: "tasks" },
    ]) {
        refusals.push(await refusal(create(users.bob, input)));
    }
    expect(refusals).toEqual([
        ["NOT_FOUND", "OBJECT_NOT_FOUND", "handle not found"],
        ["NOT_FOUND", "OBJECT_NOT_FOUND", "handle not found"],
        ["NOT_FOUND", "OBJECT_NOT_FOUND", "handle not found"],
    ]);

    // challenge bob before a conflict, and find nothing for alice's handle
    level = 1;
    await expect(
        create(users.bob, {
            owner: principal.user.reference("universe", users.bob),
            name: "notes",
        }),
    ).rejects.toMatchObject({
        reason: "ASSURANCE_UNAUTHENTICATED",
        data: RECENT,
    });
    await expect(
        create(users.bob, {
            owner: principal.user.reference("universe", users.alice),
            name: "notes",
        }),
    ).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "handle not found",
    });
    level = 2;

    // create a handle in a space the caller cannot read, as its permission allows
    const allowed = await create(
        users.alice,
        { owner: principal.user.reference("universe", users.alice), name: "notes" },
        privateId,
    );
    expect({ owner: allowed.owner, name: allowed.name }).toEqual({
        owner: principal.user.reference("universe", users.alice),
        name: "notes",
    });
});

/** A memo from an author to a reader. */
const memo = defineObject(
    {
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: space,
        fields: {
            author: field.reference(principal.user),
            reader: field.reference(principal.user),
        },
        access: {
            permissions: { read: relation("reader"), create: relation("author") },
            reserved: ["read", "create"],
        },
    },
    (method) => ({ create: method.create() }),
);

test("refuse creations openly to their readers", async () => {
    // serve memos in a new space
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { memo }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([memo]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: memo.package },
    });
    const create = (reader: Identifier<"user">) =>
        store.mutate(userContext(users.bob, spaceId, { environment: world }).access(), {
            id: RequestId.create(world),
            calls: [
                memo.call("create", {
                    spaceId,
                    author: principal.user.reference("universe", users.alice),
                    reader: principal.user.reference("universe", reader),
                }),
            ],
        });

    // create alice's memo as bob
    const refusals = [await refusal(create(users.bob)), await refusal(create(users.carol))];

    // deny the readable memo and hide the other
    expect(refusals).toEqual([
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'memo.create' is forbidden: user 'universe/${users.bob}' cannot create a new memo in '${spaceId}'`,
        ],
        ["NOT_FOUND", "OBJECT_NOT_FOUND", "memo not found"],
    ]);
});

/** Teams any caller creates as owner, updated only by owners. */
const team = defineObject(
    {
        name: "team",
        plural: "teams",
        title: t`${plural(argument("count"), { one: "team", other: "teams" })}`,
        scope: space,
        fields: { name: field.string(schema.string().min(1)) },
        access: {
            relations: { owner: { subjects: [principal.user], grantedBy: "manage" } },
            permissions: {
                read: relation("owner"),
                write: relation("owner"),
                manage: relation("owner"),
            },
        },
    },
    (method) => ({
        create: method.create({ fields: ["name"], creator: "owner" }),
    }),
);

test("answer the conflicting object", async () => {
    // serve the handles in a public space
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { handle }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([handle]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: handle.package },
    });
    const call = (
        user: Identifier<"user">,
        method: "claim" | "adopt",
        input: { readonly name: string; readonly id?: string },
    ) => {
        const context = userContext(user, spaceId, {
            environment: world,
            assurance: { level: 2, authenticatedAt: world.clock.now() },
        });

        return store
            .mutate(context.access(), {
                id: RequestId.create(world),
                calls: [
                    handle.call(method, {
                        spaceId: spaceId,
                        owner: principal.user.reference(Scope.universe.id, user),
                        ...input,
                    }),
                ],
            })
            .then(([written]) => written);
    };

    // claim a name twice as alice, then as bob, and adopt one identifier twice
    const first = await call(users.alice, "claim", { name: "notes" });
    const again = await call(users.alice, "claim", { name: "notes" });
    const bob = await refusal(call(users.bob, "claim", { name: "notes" }));
    const adopted = await call(users.alice, "adopt", { id: first.id, name: "tasks" });
    const rows = await storage.database.select().from(handle.table);

    // answer alice's handle again, by its name and its identifier, without another row; find nothing for bob
    expect({
        same: [again.id, adopted.id].map((id) => id === first.id),
        names: rows.map((row) => row.name),
        bob,
    }).toEqual({
        same: [true, true],
        names: ["notes"],
        bob: ["NOT_FOUND", "OBJECT_NOT_FOUND", "handle not found"],
    });
});

test("fill a field with the call's time, again on a conflict", async () => {
    // serve the visits in a public space
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { visit }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([visit]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: visit.package },
    });
    const context = userContext(users.alice, spaceId, { environment: world });
    const call = () =>
        store
            .mutate(context.access(), {
                id: RequestId.create(world),
                calls: [
                    visit.call("create", {
                        spaceId: spaceId,
                        owner: principal.user.reference(Scope.universe.id, users.alice),
                        name: "lobby",
                    }),
                ],
            })
            .then(([written]) => written);

    // visit the lobby, and again a minute later
    const start = world.clock.now();
    const first = await call();
    await simulation.sleep(60_000);
    const again = await call();
    const rows = await storage.database.select().from(visit.table);

    // keep one visit, its time moved to the second call in that call's one transaction
    expect({
        first: first.seenAt,
        again: { isSame: again.id === first.id, seenAt: again.seenAt },
        rows: rows.map((row) => row.seenAt),
    }).toEqual({
        first: start,
        again: { isSame: true, seenAt: start + 60_000 },
        rows: [start + 60_000],
    });
});

test("relate the creator", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { team }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([team]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: team.package,
        },
    });
    const context = userContext(users.alice, spaceId, { environment: world });

    // create a team as its owner and read it as that owner
    const created = await store
        .mutate(context.access(), {
            id: RequestId.create(world),
            calls: [team.call("create", { spaceId: spaceId, name: "Core" })],
        })
        .then(([written]) => written);
    const read = await store.query(
        context.access(),
        team.call("get", { spaceId: spaceId, id: created.id }),
    );
    expect(read.name).toBe("Core");
});

test("limit one-method grants", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { team }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([team]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: team.package },
    });

    // create through a token granted only the create method, then read
    const token = principal.client.reference(Scope.universe.id, "client-alice");
    const claim = await new TestAccess(storage.database, world).replicateGrant(
        principal.user.reference("universe", users.alice),
        token,
        [
            { permission: team.permission("write"), scope: spaceId, method: "create" },
            { permission: team.permission("read"), scope: spaceId, method: "create" },
        ],
    );
    const granted = userContext(users.alice, spaceId, {
        environment: world,
        actors: [token],
        grants: [claim],
    });
    const created = await store
        .mutate(granted.access(), {
            id: RequestId.create(world),
            calls: [team.call("create", { spaceId: spaceId, name: "Core" })],
        })
        .then(([written]) => written);
    const read = await refusal(
        store.query(granted.access(), team.call("get", { spaceId: spaceId, id: created.id })),
    );

    expect([created.name, read]).toEqual([
        "Core",
        [
            "FORBIDDEN",
            "GRANT_REFUSES_METHOD_DENIED",
            `'team.get' in '${spaceId}' is forbidden: outside grant '${claim.id}'`,
        ],
    ]);
});

/** Ways to contact a team: an email address, or a phone number with its region. */
const contact = defineObject(
    {
        name: "contact",
        plural: "contacts",
        title: t`${plural(argument("count"), { one: "contact", other: "contacts" })}`,
        scope: space,
        fields: {
            label: field.string(schema.string().min(1)),
            kind: field.enum(["email", "phone"]),
            address: field.string(schema.email()).optional(),
            number: field.string(schema.e164()).optional(),
            region: field.string(schema.string().length(2)).optional(),
        },
        constraints: {
            kind: {
                kind: "check",
                condition: {
                    OR: [
                        {
                            kind: "email",
                            address: { isNotNull: true },
                            number: { isNull: true },
                            region: { isNull: true },
                        },
                        {
                            kind: "phone",
                            address: { isNull: true },
                            number: { isNotNull: true },
                            region: { isNotNull: true },
                        },
                    ],
                },
            },
        },
        access: {
            relations: { owner: { subjects: [principal.user], grantedBy: "manage" } },
            permissions: {
                read: relation("owner"),
                write: relation("owner"),
                manage: relation("owner"),
            },
        },
    },
    (method) => ({
        create: method.create({
            fields: ["label"],
            variants: { kind: { email: ["address"], phone: ["number", "region"] } },
            creator: "owner",
        }),
    }),
);

test("create sum type variants", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { contact }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([contact]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: contact.package },
    });
    const create = (input: MethodInput<typeof contact, "create">) =>
        store
            .mutate(userContext(users.alice, spaceId, { environment: world }).access(), {
                id: RequestId.create(world),
                calls: [contact.call("create", { spaceId: spaceId, ...input })],
            })
            .then(([written]) => written);

    // create an email and a phone contact, each with only its variant's columns
    const email = await create({ label: "Mail", kind: "email", address: "alice@example.com" });
    const phone = await create({
        label: "Desk",
        kind: "phone",
        number: "+4930123456",
        region: "de",
    });

    // refuse an email contact with a phone's number
    const mixed = await refusal(
        store
            .mutate(userContext(users.alice, spaceId, { environment: world }).access(), {
                id: RequestId.create(world),
                calls: [
                    {
                        type: contact.typeReference,
                        method: "create",
                        release: contact.package.version,
                        edition: 1,
                        input: {
                            spaceId: spaceId,
                            label: "Both",
                            kind: "email",
                            address: "alice@example.com",
                            number: "+4930123456",
                        },
                    },
                ],
            })
            .then(([written]) => written),
    );

    // compare each contact's columns and the refusal
    const columns = [email, phone].map(({ label, kind, address, number, region }) => ({
        label,
        kind,
        address,
        number,
        region,
    }));
    expect([...columns, mixed]).toEqual([
        { label: "Mail", kind: "email", address: "alice@example.com", number: null, region: null },
        { label: "Desk", kind: "phone", address: null, number: "+4930123456", region: "de" },
        ["BAD_REQUEST", "INPUT_INVALID", 'invalid input: unrecognized key: "number"'],
    ]);
});

/** Tickets filed in triage, the queue their creation fills. */
const ticket = defineObject(
    {
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
        scope: space,
        fields: { title: field.string(), queue: field.string() },
        access: {
            permissions: { read: none(), write: none() },
        },
    },
    (method) => ({ create: method.create({ filled: ["queue"] }) }),
);

test("leave a creation whose fields its home fills unpredicted", () => {
    expect([ticket.method("create").isPredicted, contact.method("create").isPredicted]).toEqual([
        false,
        true,
    ]);
});

test("fill a create-filled field the caller cannot give", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve tickets whose creation fills the queue
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { ticket }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([
            ticket.implement({
                methods: {
                    create: (call, next) =>
                        next(
                            call.with({
                                input: { ...call.input, queue: "triage" },
                            }),
                        ),
                },
            }),
        ]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: ticket.package },
    });
    const context = AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now());

    // file one ticket, then one naming its own queue as a caller outside the types would
    const [filed] = await store.mutate(context, {
        id: RequestId.create(world),
        calls: [ticket.call("create", { spaceId: spaceId, title: "Login" })],
    });
    const refused = await refusal(
        store.mutate(context, {
            id: RequestId.create(world),
            calls: [
                {
                    type: ticket.typeReference,
                    method: "create",
                    release: ticket.package.version,
                    edition: 1,
                    input: { spaceId: spaceId, title: "Invoice", queue: "billing" },
                },
            ],
        }),
    );

    expect({ filed: [filed.title, filed.queue], refused }).toEqual({
        filed: ["Login", "triage"],
        refused: ["BAD_REQUEST", "INPUT_INVALID", 'invalid input: unrecognized key: "queue"'],
    });
});

/** Channels keyed by the slug their owner chooses. */
const channel = defineObject(
    {
        name: "channel",
        plural: "channels",
        title: t`${plural(argument("count"), { one: "channel", other: "channels" })}`,
        scope: space,
        key: "slug",
        fields: {
            slug: field.string(schema.string().regex(/^[a-z]+$/u)).immutable(),
            owner: field.reference(principal.user),
            name: field.string(),
        },
        access: {
            permissions: { read: relation("owner"), create: relation("owner") },
            reserved: ["create", "read"],
        },
    },
    (method) => ({ create: method.create(), get: method.get() }),
);

/** Posts in a channel, which their author names by the channel's slug. */
const post = defineObject(
    {
        name: "post",
        plural: "posts",
        title: t`${plural(argument("count"), { one: "post", other: "posts" })}`,
        scope: space,
        fields: {
            channel: field.reference(channel),
            owner: field.reference(principal.user),
            text: field.string(),
        },
        access: {
            permissions: { read: relation("owner"), create: relation("owner") },
            reserved: ["create", "read"],
        },
    },
    (method) => ({ create: method.create() }),
);

test("create by natural key", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { channel, post }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([channel, post]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: channel.package },
    });
    const context = userContext(users.alice, spaceId, { environment: world });
    const create = (name: string) =>
        store
            .mutate(context.access(), {
                id: RequestId.create(world),
                calls: [
                    channel.call("create", {
                        spaceId: spaceId,
                        slug: "core",
                        owner: principal.user.reference("universe", users.alice),
                        name,
                    }),
                ],
            })
            .then(([written]) => written);

    // take the chosen key, read the channel by it, and refuse the key once taken
    const created = await create("Core");
    const read = await store.query(
        context.access(),
        channel.call("get", { spaceId: spaceId, id: "core" }),
    );
    // post into the channel by its slug, storing its identifier, and refuse a slug nobody holds
    const write = (slug: string) =>
        store.mutate(context.access(), {
            id: RequestId.create(world),
            calls: [
                post.call("create", {
                    spaceId: spaceId,
                    channel: channel.reference(spaceId, slug),
                    owner: principal.user.reference("universe", users.alice),
                    text: "Hi",
                }),
            ],
        });
    const [posted] = await write("core");
    expect([
        [read.id, read.slug, read.name],
        channel.identifies(created.id),
        await refusal(create("Again")),
        posted.channel.id,
        await refusal(write("missing")),
    ]).toEqual([
        [created.id, "core", "Core"],
        true,
        ["CONFLICT", "OBJECT_EXISTS", "'channel' with the same 'scope and slug' already exists"],
        created.id,
        ["NOT_FOUND", "REFERENCE_NOT_FOUND", "'channel' with key 'missing' not found"],
    ]);
});

/** Desks keyed by name, which a closed desk keeps and a deleted one frees. */
const desk = defineObject(
    {
        name: "desk",
        plural: "desks",
        title: t`${plural(argument("count"), { one: "desk", other: "desks" })}`,
        scope: space,
        key: "name",
        fields: {
            name: field.string(),
            owner: field.reference(principal.user),
            closedAt: field.time().optional(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [trashable({ within: { days: 30 }, by: "write" })],
    },
    (method) => ({
        create: method.create(),
        get: method.get(),
        update: method.update({ fields: ["closedAt"] }),
    }),
);

test("free keys on deletion", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { desk }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([desk]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: desk.package },
    });
    const access = userContext(users.alice, spaceId, { environment: world }).access();
    const requestId = () => RequestId.create(world);
    const open = () =>
        store
            .mutate(access, {
                id: requestId(),
                calls: [
                    desk.call("create", {
                        spaceId: spaceId,
                        name: "front",
                        owner: principal.user.reference("universe", users.alice),
                    }),
                ],
            })
            .then(([written]) => written);

    // close a desk, which keeps its name
    const first = await open();
    await store.mutate(access, {
        id: requestId(),
        calls: [desk.call("update", { spaceId: spaceId, id: "front", closedAt: 1 })],
    });
    const taken = await refusal(open());

    // delete it, which frees its name for a new desk
    await store.mutate(access, {
        id: requestId(),
        calls: [desk.call("delete", { spaceId: spaceId, id: first.id })],
    });
    const second = await open();
    const read = await store.query(access, desk.call("get", { spaceId: spaceId, id: "front" }));
    const restored = await refusal(
        store.mutate(access, {
            id: requestId(),
            calls: [desk.call("restore", { spaceId: spaceId, id: first.id })],
        }),
    );

    // expect the name to address the live desk alone
    const conflict = "'desk' with the same 'scope and name' already exists";
    expect([taken, read.id === second.id, read.id === first.id, restored]).toEqual([
        ["CONFLICT", "OBJECT_EXISTS", conflict],
        true,
        false,
        ["CONFLICT", "OBJECT_EXISTS", conflict],
    ]);
});

/** Topics of a space, which a owner creates. */
const topic = defineObject(
    {
        name: "topic",
        plural: "topics",
        title: t`${plural(argument("count"), { one: "topic", other: "topics" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user), name: field.string() },
        access: {
            permissions: { read: relation("owner"), create: relation("owner") },
            reserved: ["create", "read"],
        },
    },
    (method) => ({ create: method.create() }),
);

test("create once per request", async () => {
    // run in a world of its own, moving its time while the work waits
    const simulation = testSimulation();
    const world = simulation.environment("test");
    await (async () => {
        const storage = await TestDatabase.create(
            tablesOf({
                packages: [objectPackage, { objects: { topic }, tables: [] }],
                follows: [],
                tables: [],
            }).tables,
            { environment: world, isMigrated: true },
        );
        onTestFinished(() => storage.close());
        await openSpace(storage.database, world, spaceId);
        const store = new ObjectStore({
            chain: async () => undefined,
            environment: world,
            principal: spacePrincipal(spaceId),
            servers: serversOf([topic]),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
            origin: { package: topic.package },
        });

        // create the topic unless the transaction reads it, both transactions under one request
        const caller = userContext(users.alice, spaceId, { environment: world }).access();
        const id = RequestId.create(world);
        const create = topic.call("create", {
            spaceId: spaceId,
            owner: principal.user.reference("universe", users.alice),
            name: "ideas",
        });
        const step = (attempted: () => Promise<void>) =>
            storage.database.commit(async (transaction) => {
                const [found] = await transaction
                    .view()
                    .read(topic.table)
                    .findMany({ where: { name: "ideas" } });
                await attempted();
                if (found === undefined) {
                    await store.mutate(caller, { id, calls: [create] }, { transaction });
                }
            });

        // read in the later transaction, commit the first, then create in the later one
        const committed = Promise.withResolvers<void>();
        let attempts = 0;
        const later = step(async () => {
            attempts += 1;
            if (attempts === 1) {
                await committed.promise;
            }
        });
        await step(async () => {});
        committed.resolve();
        await later;

        // expect the one topic, the later transaction running again as it lost the race
        const rows = await storage.database.select({ name: topic.table.name }).from(topic.table);
        expect({ rows, attempts }).toEqual({ rows: [{ name: "ideas" }], attempts: 2 });
    })();
});

/** Watches of a space's objects, by their watcher, which code adds for others too. */
const watch = defineObject(
    {
        name: "watch",
        plural: "watches",
        title: t`${plural(argument("count"), { one: "watch", other: "watches" })}`,
        scope: space,
        fields: { watcher: field.subject().caller(), topic: field.string() },
        access: {
            permissions: { read: relation("watcher"), add: none() },
            reserved: ["read"],
        },
    },
    (method) => ({
        create: method.create({ permission: "read" }),
        add: method.create({ permission: "add", visibility: "package" }),
    }),
);

test("fill subject fields", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the watches to the space's work
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { watch }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([watch]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: watch.package },
    });
    const caller = AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now());
    const ada = principal.user.reference(Scope.universe.id, users.alice);

    // watch a topic as the space, and add a watch of another topic for ada
    const [watched, added] = await store.mutate(caller, {
        id: RequestId.create(world),
        calls: [
            watch.call("create", { spaceId: spaceId, topic: "Launch" }),
            watch.call("add", {
                spaceId: spaceId,
                topic: "Budget",
                watcher: Subject.object(ada),
            }),
        ],
    });

    // the creation records the caller, and the server-only one records ada with every column
    expect([watched.watcher, added.watcher]).toEqual([spacePrincipal(spaceId), ada]);
});

test("recreate past retired flags", async () => {
    // serve the flags in a public space
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { flag }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([flag]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: flag.package },
    });
    const create = (user: Identifier<"user">, color: string) =>
        store
            .mutate(userContext(user, spaceId, { environment: world }).access(), {
                id: RequestId.create(world),
                calls: [
                    flag.call("create", {
                        spaceId: spaceId,
                        owner: principal.user.reference("universe", user),
                        label: "ops",
                        color,
                    }),
                ],
            })
            .then(([written]) => written);

    // create a flag, retire it, and create its label again, then change its colour as its owner
    const first = await create(users.alice, "red");
    await storage.database.transaction(
        async (transaction) =>
            await transaction.update(flag.table).set({ retiredAt: world.clock.now() }),
    );
    const second = await create(users.alice, "red");
    const changed = await create(users.alice, "blue");

    // refuse bob changing the colour of alice's live flag, which he finds only as missing
    const refused = await refusal(create(users.bob, "green"));
    const rows = await storage.database
        .select({ color: flag.table.color })
        .from(flag.table)
        .orderBy(flag.table.color);
    expect({
        isNew: second.id !== first.id,
        isChanged: changed.id === second.id,
        refused,
        colors: rows.map((row) => row.color),
    }).toEqual({
        isNew: true,
        isChanged: true,
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", "flag not found"],
        colors: ["blue", "red"],
    });
});

/** Badges unique by label, whose creation of a held label passes it to another holder. */
const badge = defineObject(
    {
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "badge", other: "badges" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user),
            label: field.string(schema.string().min(1)),
            holder: field.reference(principal.user),
        },
        constraints: {
            label: { kind: "unique", on: ["scope", "label"] },
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({
        create: method.create({
            onConflict: { key: "label", update: ["holder"] },
        }),
        update: method.update({ fields: ["holder"] }),
    }),
);

test("pass a reference on conflict", async () => {
    // serve the badges in a public space
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { badge }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([badge]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: badge.package },
    });
    const create = (holder: Identifier<"user">) =>
        store
            .mutate(userContext(users.alice, spaceId, { environment: world }).access(), {
                id: RequestId.create(world),
                calls: [
                    badge.call("create", {
                        spaceId: spaceId,
                        owner: principal.user.reference("universe", users.alice),
                        label: "lead",
                        holder: principal.user.reference("universe", holder),
                    }),
                ],
            })
            .then(([written]) => written);

    // create the badge for alice, then create its label again for bob
    const first = await create(users.alice);
    const second = await create(users.bob);

    // pass the one badge to bob, its reference updated like any other listed field
    expect([second.id === first.id, first.holder.id, second.holder.id]).toEqual([
        true,
        users.alice,
        users.bob,
    ]);
});

/** Chores on lists, finished a list at a time. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            list: field.string(schema.string().min(1)),
            done: field.boolean(),
            assignee: field.string().optional(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({
        create: method.create({ fields: ["list", "done"] }),
        finish: method.updateMany({ fields: ["done"], match: ["list"] }),
        claim: method.updateMany({ fields: ["assignee"], match: ["list", "assignee"] }),
    }),
);

/** The database with the chores, their access and the journal. */
const choreDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { chore }, tables: [] }],
        follows: [],
        tables: [],
    }),
});

test("update many by permission", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(choreDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([chore]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: chore.package,
        },
    });
    let context = userContext(users.frank, spaceId, { environment: world });
    const call = <Name extends CallableName<typeof chore>>(
        name: Name,
        input: NoInfer<RequestInput<typeof chore, Name>>,
    ) =>
        request(
            store,
            chore,
            name,
            spaceId,
            { requestId: RequestId.create(world), ...input },
            context,
        );

    // insert two home chores and one work chore of frank, and one home chore of grace
    await call("create", { list: "home", done: false });
    await call("create", { list: "home", done: false });
    await call("create", { list: "work", done: false });
    context = userContext(users.grace, spaceId, { environment: world });
    await call("create", { list: "home", done: false });

    // finish frank's home list and leave the work chore and grace's chore
    context = userContext(users.frank, spaceId, { environment: world });
    const finished = await call("finish", { where: { list: "home" }, done: true });
    const rows = await storage.database
        .select({
            owner: chore.table.ownerId,
            list: chore.table.list,
            done: chore.table.done,
            revision: chore.table.revision,
        })
        .from(chore.table);
    const described = rows
        .map((row) => `${userName(row.owner)} ${row.list} ${String(row.done)} ${row.revision}`)
        .toSorted();

    // claim frank's unassigned home chores, leaving none
    const claimed = await call("claim", {
        where: { list: "home", assignee: null },
        assignee: "carol",
    });
    const again = await call("claim", {
        where: { list: "home", assignee: null },
        assignee: "dave",
    });
    expect([claimed, again]).toEqual([{ count: 2 }, { count: 0 }]);
    expect([finished, described]).toEqual([
        { count: 2 },
        ["frank home true 2", "frank home true 2", "frank work false 1", "grace home false 1"],
    ]);
});

test("refuse bulk guarded updates", () => {
    expect(() =>
        ObjectDescription.of(
            defineObject(
                {
                    name: "secret-chore",
                    plural: "secret-chores",
                    title: t`${plural(argument("count"), { one: "secret chore", other: "secret chores" })}`,
                    scope: space,
                    fields: {
                        owner: field.reference(principal.user).caller(),
                        done: field.boolean().guardWrite("write"),
                    },
                    access: {
                        permissions: { read: relation("owner"), write: relation("owner") },
                    },
                },
                (method) => ({
                    finish: method.updateMany({ fields: ["done"], match: ["owner"] }),
                }),
            ),
        ),
    ).toThrow(
        new TypeError(
            "object secret-chore guards field 'done', so it cannot apply many updates at once",
        ),
    );
});

/** The time the store runs at: 2026-10-24, in Unix milliseconds. */
const START = Date.UTC(2026, 9, 24);

/** The space the boards live in. */
const SPACE_ID = "space-01996ab0-0000-7000-8000-000000000301";

/** A board its author writes. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: space,
        fields: { author: field.subject().caller(), title: field.string() },
        access: {
            permissions: { read: through("space", "read"), write: relation("author") },
        },
    },
    (method) => ({ create: method.create({ permission: "read", fields: ["title"] }) }),
);

/** A card on a board, which the board's writers create. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: { label: field.string() },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [nested({ in: board, add: "write" })],
    },
    (method) => ({ create: method.create({ fields: ["label"] }) }),
);

/** A pinboard of the space, whose pin call inserts a card on a board. */
const pinboard = defineObject(
    {
        name: "pinboard",
        plural: "pinboards",
        title: t`${plural(argument("count"), { one: "pinboard", other: "pinboards" })}`,
        scope: space,
        fields: {},
        access: {
            permissions: { read: through("space", "read") },
        },
    },
    (method) => ({
        /** Pin a card to a board, answering the card's identifier. */
        pin: method
            .mutation({
                title: t`Pin`,
                permission: "read",
                target: "scope",
                input: schema.object({
                    boardId: schema.identifier("board"),
                    label: schema.string(),
                }),
                output: schema.object({ id: schema.string() }),
            })
            .handle(async (context) => {
                const inserted = await context.insert(card, {
                    parent: { id: context.input.boardId },
                    label: context.input.label,
                });

                return { id: inserted.id };
            }),
    }),
);

test("insert from another method", async () => {
    // run in a world of its own
    const world = testSimulation({ start: START }).environment("test");

    // serve the boards and cards in one space at a fixed time
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { board, card, pinboard }, tables: [] }],
                follows: [],
                tables: [space.table],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([board, card, pinboard]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: board.package },
    });
    await openSpace(storage.database, world, SPACE_ID);
    const alice = userContext(users.alice, SPACE_ID, { environment: world }).access();
    const bob = userContext(users.bob, SPACE_ID, { environment: world }).access();

    // create alice's board, then pin a card to it as alice
    const [created] = await store.mutate(alice, {
        id: RequestId.create(store.environment),
        calls: [board.call("create", { spaceId: SPACE_ID, title: "Launch" })],
    });
    const boardId = schema.looseObject({ id: schema.identifier("board") }).parse(created).id;
    const before = (await storage.database.log.position()).sequence;
    const [pinned] = await store.mutate(alice, {
        id: RequestId.create(store.environment),
        calls: [pinboard.call("pin", { spaceId: SPACE_ID, boardId, label: "Ship" })],
    });

    // refuse bob, who reads the board yet cannot write it
    const refused = await refusal(
        store.mutate(bob, {
            id: RequestId.create(store.environment),
            calls: [pinboard.call("pin", { spaceId: SPACE_ID, boardId, label: "Mine" })],
        }),
    );

    // write the card stamped as a created one, and log its insert
    const rows = await storage.database.snapshot().read(card.table).findMany();
    const { changes } = await storage.database.log.read({ tables: [card.table], after: before });
    const logged = changes.map((change) => ({
        operation: change.operation,
        key: change.key,
        image: Table.record(card.table, Change.image(change)),
        changedAt: change.changedAt,
    }));
    const cardId = schema.looseObject({ id: schema.string() }).parse(pinned).id;
    const author = principal.user.reference("universe", users.alice);
    const row = {
        id: cardId,
        scope: SPACE_ID,
        parent: board.reference(SPACE_ID, boardId),
        label: "Ship",
        revision: 1,
        labels: {},
        detachedAt: null,
        detachedFields: [],
        managerInstallationId: null,
        managerName: null,
        managerObject: null,
        managerPackageId: null,
        createdAt: START,
        updatedAt: START,
        createdBy: Subject.object(author),
        updatedBy: Subject.object(author),
    };
    expect({ rows, logged, refused }).toEqual({
        rows: [row],
        logged: [{ operation: "insert", key: { id: cardId }, image: row, changedAt: START }],
        refused: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'board.write' is forbidden: user 'universe/${users.bob}' cannot write board '${SPACE_ID}/${boardId}'`,
        ],
    });
});

/** Diaries, which only their owner reads. */
const diary = defineObject(
    {
        name: "diary",
        plural: "diaries",
        title: t`${plural(argument("count"), { one: "diary", other: "diaries" })}`,
        scope: [principal.space],
        fields: { owner: field.reference(principal.user) },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    },
    (method) => ({ create: method.create() }),
);

/** Pins on any object, which only their owner reads and moves. */
const pin = defineObject(
    {
        name: "pin",
        plural: "pins",
        title: t`${plural(argument("count"), { one: "pin", other: "pins" })}`,
        scope: [principal.space],
        fields: { owner: field.reference(principal.user), target: field.reference() },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    },
    (method) => ({
        create: method.create(),
        update: method.update({ fields: ["target"] }),
    }),
);

/** Diaries and the pins on them. */
const pinPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), diary, pin],
});

test("refuse references to missing objects", async () => {
    // serve bob's space, where alice owns only her own diary and pins
    await using objects = await TestObjectStore.open({
        packages: [pinPackage],
        owners: [person(users.bob)],
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(pinPackage);
    const bob = objects.as(users.bob).client(pinPackage);
    const mine = await alice.diary.create({ scope, owner: person(users.alice) });
    const theirs = await bob.diary.create({ scope, owner: person(users.bob) });
    const missing = "diary-019f5530-8000-7000-8000-0000000000ee";
    const at = (id: string) => Subject.object({ ...diary.typeReference, scope, id });

    // pin alice's diary and bob's, then a missing one on creation and on update
    const pinned = await alice.pin.create({
        scope,
        owner: person(users.alice),
        target: at(mine.id),
    });
    const create = (id: string) =>
        alice.pin.create({ scope, owner: person(users.alice), target: at(id) });
    const update = (id: string) => alice.pin.update({ scope, id: pinned.id, target: at(id) });

    // take an object alice cannot read, as a foreign key would
    expect([
        await refusal(create(theirs.id)),
        await refusal(create(missing)),
        await refusal(update(missing)),
    ]).toEqual([
        "done",
        ["NOT_FOUND", "REFERENCE_NOT_FOUND", `diary '${missing}' not found`],
        ["NOT_FOUND", "REFERENCE_NOT_FOUND", `diary '${missing}' not found`],
    ]);
});

/** Refer to a person by their identifier in the universe. */
function person(id: string) {
    return principal.user.reference(Scope.universe.id, id);
}

test("require a value in no column the engine adds later", () => {
    // declare an object with each trait that adds columns
    const record = defineObject({
        name: "record",
        plural: "records",
        title: t`${plural(argument("count"), { one: "record", other: "records" })}`,
        scope: space,
        fields: { title: field.string() },
        access: { permissions: { read: none(), write: none() } },
        traits: [
            archivable({ by: "write" }),
            authored({ by: "write" }),
            controlled(),
            customizable(),
            mergeable({ by: "write" }),
            nested({ in: "self", optional: true, add: "write" }),
            numbered(),
            orderable(),
            presentable({ title: "title" }),
            searchable({ text: ["title"] }),
            shareable({}),
            suspendable({ by: "write" }),
            templated({ by: "write" }),
            tracked({ by: "read" }),
            trashable({ within: { days: 30 }, by: "write" }),
        ],
    });

    // list the columns that need a value
    const required = record.table[TABLE].entries.flatMap(([property, { definition }]) =>
        definition.nullable || definition.default !== undefined ? [] : [property],
    );
    expect(required).toEqual([
        "id",
        "createdAt",
        "updatedAt",
        "scope",
        "ownerPackageId",
        "ownerType",
        "ownerScope",
        "ownerId",
        "title",
    ]);
});
