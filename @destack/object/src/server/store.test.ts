import { Scope, type Call, RequestId, type Subject } from "@destack/sync";
import { expect, test, onTestFinished, refusal, vi } from "@destack/test";
import {
    EVERY_SCOPE,
    Package,
    CallSite,
    defineHandler,
    defineObject,
    field,
    Answer,
    ObjectHandlerRequest,
    ObjectHandlerClient,
    ObjectHandlerServer,
    ObjectController,
    ObjectDescription,
    type ObjectHandler,
    ObjectType,
    ObjectTypePool,
    StoreRequest,
    tablesOf,
    controlled,
    definePackage,
    authored,
    nested,
    shareable,
    presentable,
    searchable,
    Layout,
    type Location,
} from "../index.ts";
import {
    TestObjectStore,
    testSimulation,
    testIdentity,
    serversOf,
    testEvents,
    TestBearer,
    testBlobs,
} from "../test/index.ts";
import { issue, trackerPackage } from "../test/tracker.ts";
import { note, notebook, notesPackage, notesDatabase } from "../test/note.ts";
import { space, openSpace, spacePrincipal } from "../test/space.ts";
import { users, userContext } from "../../tests/fixture/user.ts";
import { createRouterClient } from "@destack/object/server";
import { defineDatabase, Lease, LEASE_MILLISECONDS, lock, TABLE, type Table } from "@destack/db";
import { replicaCaller } from "../replica/caller.ts";
import { SYSTEM_TABLES } from "../stack/db.ts";
import { Caller } from "@destack/access";
import { Failure } from "@destack/error";
import { AccessContext, principal, relation, Role, through } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { Identifier, nth, schema, present, type JsonValue } from "@destack/schema";
import { graph, Kind, PackageId, PackageVersion, Distribution } from "@destack/package";
import {
    HANDLER_KIND,
    OBJECT_KIND,
    PACKAGE_KIND,
    type PackageIdentity,
    defineMount,
} from "@destack/object";
import { describePackage } from "@destack/object/inspect";
import { subjectContext, testCallKey, testServerContext, testKeys } from "@destack/object/test";
import { MemoryBuild } from "@destack/package/manifest";
import {
    defineServer,
    ObjectStore,
    type MountFetch,
    ObjectPackage,
    type PackageSource,
} from "./index.ts";
import { spaceId } from "../../tests/fixture/device.ts";
import { Environment, TaskGroup } from "@destack/environment";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { pagesPackage, page, pageDatabase } from "../../tests/fixture/page.ts";
import {
    closingLane,
    closingPackage,
    LANES_NEXT,
    renamingLane,
    renamingPackage,
} from "../test/lane.ts";
import { BuildLayer } from "@destack/package/manifest";
import { ResourceContext } from "@destack/resource/context";
import { ObjectCollection } from "@destack/object/client";
import type { ServerContext } from "@destack/object/workload";
import { TestRemote } from "../test/publisher.ts";
import type { ObjectRemote, Signer } from "../replica/remote.ts";
import type { ObjectTypeRequest } from "../replica/replica.ts";
import { type ObjectConnection } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { device } from "../object/device.ts";
import { testBuiltin, testLocal } from "../test/server.ts";
import { worldTelemetry } from "../test/world.ts";

test("refuse a package served twice", async () => {
    // serve the notes package's notebooks and notes through two servers
    const opening = TestObjectStore.open({
        packages: [
            Package.of(notebook.package, { objects: [notebook] }),
            Package.of(notebook.package, { objects: [note] }),
        ],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000202"),
    });
    await expect(opening).rejects.toThrow(
        new TypeError(`package '${notesPackage.name}' is served twice`),
    );
});

/** A declaration of a build, as an isolate receives it. */
type Declaration = Pick<graph.Declaration, "symbol" | "kind" | "kindPackageId" | "description">;

/** Cards their owner remarks on. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            name: field.string(schema.string().min(1)),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        remark: method.mutation({
            title: t`Remark`,
            permission: "write",
            input: schema.object({ text: schema.string() }),
        }),
        discard: method.mutation({ title: t`Discard`, permission: "write" }),
        stamp: method.update({ fields: ["name"], visibility: "package" }),
        mark: method.update({ fields: ["name"], visibility: "installation" }),
    }),
);

/** Notes of the cards' package, which no handler implements. */
const cardNote = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), text: field.string() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({ create: method.create() }),
);

/** Photos of the platform, each image stored as a file. */
const photo = defineObject({
    name: "photo",
    plural: "photos",
    title: t`${plural(argument("count"), { one: "photo", other: "photos" })}`,
    scope: space,
    fields: {
        owner: field.reference(principal.user).caller(),
        image: field.file({ accept: ["image/*"] }),
    },
    access: {
        permissions: { read: relation("owner"), write: relation("owner") },
        reserved: ["read", "write"],
    },
});

/** The package defining the view declaration kind, as a build names it. */
const VIEW_PACKAGE = "package-01996ab0-0000-7000-8000-0000000000da";

/** The package of the installed cards, apart from the platform's. */
const OTHER_PACKAGE = schema
    .identifier("package")
    .parse("package-01996ab0-0000-7000-8000-0000000000e1");

/** One message of an isolate's exchange with its store, its session told apart by its order. */
type Message = readonly JsonValue[];

/** Send a value through JSON, as a request between processes sends it. */
function travel(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value));
}

/** Serve cards whose handlers run in an isolate of the package's installation. */
async function serveCards(
    world: Environment,
    cards: Package & PackageIdentity,
    handlers: readonly ObjectHandler[] = [],
) {
    // store the space's cards in memory
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { card, note: cardNote, space }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await storage.database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: "universe",
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    await openSpace(storage.database, world, spaceId);

    // label each session by its order, and record the exchange through JSON
    const exchange: Message[] = [];
    const sessions: string[] = [];
    const session = (token: string) => {
        if (!sessions.includes(token)) {
            sessions.push(token);
        }

        return `session ${sessions.indexOf(token) + 1}`;
    };

    // run the handlers in an isolate called by the store
    const context = await testServerContext(card.package, spaceId, world);
    const started: { store?: ObjectStore } = {};
    const server = new ObjectHandlerServer({
        handlers,
        packages: [cards],
        server: context,
        session: async (message) => {
            const { run: runId, request: asked } = StoreRequest.parse(travel(message));
            exchange.push([session(runId), asked.kind, schema.json().parse(asked)]);
            const answer = await present(started.store, "the store").handlerHost.answer(
                client.subject,
                {
                    run: runId,
                    request: asked,
                },
            );
            exchange.push([session(runId), "answer", describe(answer)]);

            return answer;
        },
    });
    const client = new ObjectHandlerClient({
        server: context,
        declarations: [...declarationsOf(cards, handlers), dependency],
        send: async (message) => {
            const sent = ObjectHandlerRequest.parse(travel(message));
            const { call } = sent;
            exchange.push([
                session(sent.run),
                sent.phase.name,
                { method: call.method, input: call.input, target: call.target?.["name"] ?? null },
            ]);
            const answer = Answer.parse(travel(await server.answer(sent)));
            exchange.push([session(sent.run), "answer", describe(answer)]);

            return answer;
        },
    });

    // serve the cards as the build describes them, their routed handlers run in the isolate
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        servers: [],
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: card.package },
        policies: [space],
        handlerClients: [client],
    });
    started.store = store;

    return { store, exchange };
}

/** Describe the card type, its handlers and its package, as the cards' build declares them. */
function declarationsOf(
    cards: Package & PackageIdentity,
    handlers: readonly ObjectHandler[] = [],
): Declaration[] {
    const symbol = graph.Moniker.of({ packageId: cards.id, module: "src/index.ts", name: "cards" });

    return [
        ...Object.values(cards.objects)
            .filter((routed): routed is ObjectType => routed instanceof ObjectType)
            .map((type) => ({
                symbol,
                ...OBJECT_KIND.identity,
                description: ObjectDescription.of(type),
            })),
        ...handlers.map((handler) => ({
            symbol,
            ...HANDLER_KIND.identity,
            description: handler.describe(),
        })),
        { symbol, ...PACKAGE_KIND.identity, description: describePackage(cards) },
    ];
}

/** A bundled dependency of the cards' package. */
const bundled = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000d9",
    name: "@example/dependency",
    version: "2026.9.0",
});

/** A sticker the bundled dependency declares. */
const sticker = defineObject(
    {
        name: "sticker",
        plural: "stickers",
        title: t`${plural(argument("count"), { one: "sticker", other: "stickers" })}`,
        scope: space,
        fields: {
            /** The sticker's text. */
            text: field.string(),
        },
        access: {
            permissions: ["read"],
        },
    },
    () => ({}),
    { package: bundled },
);

/** The bundled dependency's package declaration, at its symbol, which no isolate serves. */
const dependency: Declaration = {
    symbol: graph.Moniker.of({ packageId: bundled.id, module: "src/index.ts", name: "default" }),
    ...PACKAGE_KIND.identity,
    description: describePackage({
        ...Package.of(bundled, { objects: [sticker] }),
        ...testIdentity,
    }),
};

/** Move the card type of a declaration into another package, its scope left in the platform's. */
function moved(entry: Declaration, installed: PackageVersion): Declaration {
    // rewrite the declaration's package and every reference to the card type
    const reference = schema.looseObject({
        packageId: schema.literal(card.package.id),
        type: schema.literal("card"),
    });
    const owner = schema.looseObject({ id: schema.literal(card.package.id) });
    const description: unknown = JSON.parse(
        JSON.stringify(entry.description),
        (_key, value: unknown): unknown => {
            const referenced = reference.safeParse(value);
            const parsed = owner.safeParse(value);

            return referenced.success
                ? { ...referenced.data, packageId: installed.id }
                : parsed.success
                  ? { ...parsed.data, id: installed.id, name: installed.name }
                  : value;
        },
    );

    const symbol = graph.Moniker.of({
        packageId: installed.id,
        module: "src/index.ts",
        name: "cards",
    });

    return { ...entry, symbol, description: schema.jsonObject().parse(description) };
}

/** Summarize an answer: a result's card name, else the failure's code. */
function describe(answer: Answer): JsonValue {
    if ("error" in answer) {
        return { error: answer.error.code };
    }
    const named = schema.looseObject({ name: schema.string() }).safeParse(answer.result);

    return named.success ? { name: named.data.name } : answer.result;
}

/** Run a call of a card method as a user, alice by default, answering the card. */
async function run(store: ObjectStore, call: Call, user = users.alice) {
    const [result] = await store.mutate(
        userContext(user, spaceId, { environment: store.environment }).access(),
        {
            id: RequestId.create(store.environment),
            calls: [call],
        },
    );

    return schema
        .looseObject({ id: schema.identifier("card"), name: schema.string() })
        .parse(result);
}

test("run handlers in an isolate", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // create a card whose isolated create handler capitalizes its name, then remark on it
    const { store, exchange } = await serveCards(
        world,
        definePackage({
            ...testIdentity,
            objects: [card],
        }),
        [
            defineHandler(
                card,
                {
                    create: (call, next) =>
                        next(
                            call.with({
                                input: { ...call.input, name: call.input.name.toUpperCase() },
                            }),
                        ),
                    remark: async (call) => {
                        // read the card and rename it with the remark as the caller
                        const read = await call
                            .read(card)
                            .findFirst({ where: { id: call.target.id } });
                        await call.mutate(call.caller, [
                            card.call("update", {
                                spaceId,
                                id: call.target.id,
                                name: `${present(read, "the card").name}: ${call.input.text}`,
                            }),
                        ]);

                        return call.target;
                    },
                },
                { package: card.package },
            ),
        ],
    );
    const created = await run(store, card.call("create", { spaceId, name: "plan" }));
    const remarked = await run(
        store,
        card.call("remark", { spaceId, id: created.id, text: "ship it" }),
    );
    const stored = await store.query(
        userContext(users.alice, spaceId, { environment: world }).access(),
        card.call("get", { spaceId, id: created.id }),
    );

    // send each handler with its call, answer its next, read and nested call in a new session, then the handler
    expect({
        created: created.name,
        remarked: remarked.name,
        stored: stored.name,
        exchange,
    }).toEqual({
        created: "PLAN",
        remarked: "PLAN",
        stored: "PLAN: ship it",
        exchange: [
            ["session 1", "handle", { method: "create", input: { name: "plan" }, target: null }],
            ["session 1", "next", { kind: "next", input: { name: "PLAN" } }],
            ["session 1", "answer", { name: "PLAN" }],
            ["session 1", "answer", { name: "PLAN" }],
            [
                "session 2",
                "handle",
                { method: "remark", input: { text: "ship it" }, target: "PLAN" },
            ],
            [
                "session 2",
                "findFirst",
                {
                    kind: "findFirst",
                    table: card.table[TABLE].sqlName,
                    where: { id: created.id },
                    columns: "logged",
                },
            ],
            ["session 2", "answer", { name: "PLAN" }],
            [
                "session 2",
                "call",
                {
                    kind: "call",
                    as: "caller",
                    call: {
                        type: card.typeReference,
                        method: "update",
                        input: { spaceId, id: created.id, name: "PLAN: ship it" },
                        release: card.package.version,
                        edition: 1,
                    },
                    effect: "write",
                },
            ],
            ["session 2", "answer", { name: "PLAN: ship it" }],
            ["session 2", "answer", { name: "PLAN" }],
        ],
    });
});

test("rerun handlers on conflicts", async () => {
    // run in a world whose time moves while the work waits
    const simulation = testSimulation();
    const world = simulation.environment("test");
    await (async () => {
        // rename the card concurrently while the first attempt's handler runs
        const attempts: string[] = [];
        const served: { store?: ObjectStore } = {};
        const { store, exchange } = await serveCards(
            world,
            definePackage({
                ...testIdentity,
                objects: [card],
            }),
            [
                defineHandler(
                    card,
                    {
                        remark: async (call) => {
                            // read the card, renaming it concurrently on the first attempt
                            const read = await call
                                .read(card)
                                .findFirst({ where: { id: call.target.id } });
                            attempts.push(present(read, "the card").name);
                            if (attempts.length === 1) {
                                await run(
                                    present(served.store, "the store"),
                                    card.call("update", {
                                        spaceId,
                                        id: call.target.id,
                                        name: "Roadmap",
                                    }),
                                );
                            }

                            // rename it with the remark
                            await call.mutate(call.caller, [
                                card.call("update", {
                                    spaceId,
                                    id: call.target.id,
                                    name: `${present(read, "the card").name}: ${call.input.text}`,
                                }),
                            ]);

                            return call.target;
                        },
                    },
                    { package: card.package },
                ),
            ],
        );
        served.store = store;
        const created = await run(store, card.call("create", { spaceId, name: "Plan" }));
        await run(store, card.call("remark", { spaceId, id: created.id, text: "ship it" }));
        const stored = await store.query(
            userContext(users.alice, spaceId, { environment: world }).access(),
            card.call("get", { spaceId, id: created.id }),
        );

        // read the concurrent name in the second attempt's session, seeing only its change
        expect({
            attempts,
            stored: stored.name,
            sessions: exchange.filter(([, kind]) => kind === "handle").map(([name]) => name),
        }).toEqual({
            attempts: ["Plan", "Roadmap"],
            stored: "Roadmap: ship it",
            sessions: ["session 1", "session 2"],
        });
    })();
});

test("commit a call writing nothing over its changed reads", async () => {
    // run in a world whose time moves while the work waits
    const simulation = testSimulation();
    const world = simulation.environment("test");
    await (async () => {
        // rename a card during a first attempt's read
        const attempts: string[] = [];
        const served: { store?: ObjectStore } = {};
        const { store } = await serveCards(
            world,
            definePackage({
                ...testIdentity,
                objects: [card],
            }),
            [
                defineHandler(
                    card,
                    {
                        remark: async (call) => {
                            // rename the card during its first read
                            const read = present(
                                await call.read(card).findFirst({ where: { id: call.target.id } }),
                                "the card",
                            );
                            attempts.push(`${call.input.text || "nothing"} on ${read.name}`);
                            if (!read.name.endsWith("!")) {
                                await run(
                                    present(served.store, "the store"),
                                    card.call("update", {
                                        spaceId,
                                        id: call.target.id,
                                        name: `${read.name}!`,
                                    }),
                                );
                            }

                            // rename it with a remark's text
                            if (call.input.text !== "") {
                                await call.mutate(call.caller, [
                                    card.call("update", {
                                        spaceId,
                                        id: call.target.id,
                                        name: `${read.name}: ${call.input.text}`,
                                    }),
                                ]);
                            }

                            return call.target;
                        },
                    },
                    { package: card.package },
                ),
            ],
        );
        served.store = store;
        const quiet = await run(store, card.call("create", { spaceId, name: "Plan" }));
        const loud = await run(store, card.call("create", { spaceId, name: "Goal" }));
        await run(store, card.call("remark", { spaceId, id: quiet.id, text: "" }));
        await run(store, card.call("remark", { spaceId, id: loud.id, text: "ship it" }));

        // commit the remark at once, and retry the rename
        expect(attempts).toEqual(["nothing on Plan", "ship it on Goal", "ship it on Goal!"]);
    })();
});

test("read cards in a handler", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // title a remark after the cards the handler lists and reads, and the caller's query
    const other: { id?: string } = {};
    const { store } = await serveCards(
        world,
        definePackage({
            ...testIdentity,
            objects: [card],
        }),
        [
            defineHandler(
                card,
                {
                    remark: async (call) => {
                        const listed = await call.read(card).findMany();
                        const read = await call.read(card).findFirst({
                            where: { id: card.identifier(present(other.id, "bob's card")) },
                        });
                        const asCaller = await call
                            .query(
                                call.caller,
                                card.call("get", {
                                    spaceId,
                                    id: present(other.id, "bob's card"),
                                }),
                            )
                            .then(
                                () => "found",
                                (error: unknown) =>
                                    schema.looseObject({ code: schema.string() }).parse(error).code,
                            );
                        const seen = {
                            listed: listed.map((row) => row.name).toSorted(),
                            read: read?.name ?? null,
                            asCaller,
                        };
                        await call.mutate(call.caller, [
                            card.call("update", {
                                spaceId,
                                id: call.target.id,
                                name: JSON.stringify(seen),
                            }),
                        ]);

                        return call.target;
                    },
                },
                { package: card.package },
            ),
        ],
    );

    // create bob's card and alice's, then remark on alice's as alice
    const hidden = await run(store, card.call("create", { spaceId, name: "Secret" }), users.bob);
    other.id = hidden.id;
    const created = await run(store, card.call("create", { spaceId, name: "Plan" }));
    await run(store, card.call("remark", { spaceId, id: created.id, text: "ship it" }));
    const stored = await store.query(
        userContext(users.alice, spaceId, { environment: world }).access(),
        card.call("get", { spaceId, id: created.id }),
    );

    // list and read bob's card as the package, and find it hidden from alice's query
    expect(JSON.parse(stored.name)).toEqual({
        listed: ["Plan", "Secret"],
        read: "Secret",
        asCaller: "NOT_FOUND",
    });
});

/** Cards whose remark stamps the card through its package method. */
const stampHandler = defineHandler(
    card,
    {
        remark: async (call) => {
            await call.mutate(call.caller, [
                card.call("stamp", { spaceId, id: call.target.id, name: call.input.text }),
            ]);

            return call.target;
        },
    },
    { package: card.package },
);

test("call package methods from handlers", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // remark by stampHandler the card through its package method
    const { store } = await serveCards(world, definePackage({ ...testIdentity, objects: [card] }), [
        stampHandler,
    ]);
    const created = await run(store, card.call("create", { spaceId, name: "Plan" }));
    const remarked = await run(
        store,
        card.call("remark", { spaceId, id: created.id, text: "ship it" }),
    );
    const stored = await store.query(
        userContext(users.alice, spaceId, { environment: world }).access(),
        card.call("get", { spaceId, id: created.id }),
    );

    expect({ remarked: remarked.name, stored: stored.name }).toEqual({
        remarked: "Plan",
        stored: "ship it",
    });
});

test("use handler session capabilities", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // remark by deciding the caller's permissions and drawing from the mutation as the isolate sees it
    const seen: JsonValue[] = [];
    const { store, exchange } = await serveCards(
        world,
        definePackage({
            ...testIdentity,
            objects: [card],
        }),
        [
            defineHandler(
                card,
                {
                    remark: async (call) => {
                        const reference = card.reference(call.scope, call.target.id);
                        const decision = await call.check(card.permission("write"), reference);
                        await call.require(card.permission("write"), reference);
                        const permission = card.permission("write");
                        const permitted = await call.filter(card, permission, [call.target]);
                        const id = await call.deriveId(cardNote.identity);
                        seen.push({
                            isAllowed: decision.isAllowed,
                            permitted: permitted.map(({ name }) => name),
                            isNote: cardNote.idSchema.safeParse(id).success,
                            hasBase: typeof call.base === "object",
                            self: schema.json().parse(call.self.subject ?? null),
                        });

                        return call.target;
                    },
                },
                { package: card.package },
            ),
        ],
    );
    const created = await run(store, card.call("create", { spaceId, name: "Plan" }));
    await run(store, card.call("remark", { spaceId, id: created.id, text: "ship it" }));
    const context = await testServerContext(card.package, spaceId, world);

    // answer the check, the requirement, the filter and the position in the handler's session
    const reference = { packageId: card.package.id, type: "card", scope: spaceId, id: created.id };
    const write = { packageId: card.package.id, type: "card", name: "write" };
    expect({ seen, exchange: exchange.filter(([, kind]) => kind !== "handle") }).toEqual({
        seen: [
            {
                isAllowed: true,
                permitted: ["Plan"],
                isNote: true,
                hasBase: true,
                self: schema
                    .json()
                    .parse(principal.installation.reference(spaceId, context.installation)),
            },
        ],
        exchange: [
            ["session 1", "check", { kind: "check", permission: write, object: reference }],
            ["session 1", "answer", { isAllowed: true }],
            ["session 1", "require", { kind: "require", permission: write, object: reference }],
            ["session 1", "answer", null],
            [
                "session 1",
                "filter",
                {
                    kind: "filter",
                    table: card.table[TABLE].sqlName,
                    permission: "write",
                    ids: [created.id],
                },
            ],
            ["session 1", "answer", [created.id]],
            ["session 1", "position", { kind: "position" }],
            ["session 1", "answer", 0],
            ["session 1", "answer", { name: "Plan" }],
        ],
    });
});

test("filter objects from a handler in one request", async () => {
    // filter cards beside single checks in their space, and photos, which the cards do not serve
    const world = testSimulation().environment("test");
    const other = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000409");
    const seen: { filtered: unknown; checked: unknown; refused: string }[] = [];
    const given: { id: string; scope: string; name: string }[] = [];
    const { store, exchange } = await serveCards(
        world,
        definePackage({ ...testIdentity, objects: [card, cardNote] }),
        [
            defineHandler(
                card,
                {
                    remark: async (call) => {
                        const permission = card.permission("write");
                        const filtered = await call.filter(card, permission, given);
                        const checked: string[] = [];
                        for (const { id, name } of given.filter(({ scope }) => scope === spaceId)) {
                            const decision = await call.check(
                                permission,
                                card.reference(spaceId, id),
                            );
                            checked.push(...(decision.isAllowed ? [name] : []));
                        }
                        const photos = call.filter(photo, photo.permission("read"), given);
                        seen.push({
                            filtered: filtered.map(({ name }) => name),
                            checked,
                            refused: await photos.then(
                                () => "answered",
                                (error: unknown) => Failure.of(error).reason,
                            ),
                        });

                        return call.target;
                    },
                },
                { package: card.package },
            ),
        ],
    );

    // give alice's cards, bob's, one of each in another space, and a note
    const plan = await run(store, card.call("create", { spaceId, name: "Plan" }));
    const list = await run(store, card.call("create", { spaceId, name: "List" }));
    const written = [
        { scope: spaceId, name: "Bob's", owner: users.bob },
        { scope: other, name: "Alice's elsewhere", owner: users.alice },
        { scope: other, name: "Bob's elsewhere", owner: users.bob },
    ].map(({ owner, ...each }) => ({
        ...each,
        id: Identifier.create("card", world),
        owner: principal.user.reference(Scope.universe.id, owner),
        createdAt: 1,
        updatedAt: 1,
    }));
    const table: Table = card.table;
    const rows = written.map((each) => table[TABLE].row(each));
    await store.database.transaction(async (transaction) => await transaction.upsert(table, rows));
    given.push(
        ...[plan, list].map(({ id, name }) => ({ id, scope: spaceId, name })),
        ...written.map(({ id, scope, name }) => ({ id, scope, name })),
        {
            id: Identifier.create("note", world),
            scope: spaceId,
            name: "Note",
        },
    );
    await run(store, card.call("remark", { spaceId, id: plan.id, text: "ship it" }));

    // expect one request for all cards, and a refusal of the photos
    expect({
        seen,
        requests: exchange.filter(([, kind]) => kind === "filter").length,
    }).toEqual({
        seen: [{ filtered: ["Plan", "List"], checked: ["Plan", "List"], refused: "TABLE_DENIED" }],
        requests: 2,
    });
});

test("change a target from an isolated mutation", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // remark by renaming the card in place, and discard it by removing it, as an app's own methods do
    const { store, exchange } = await serveCards(
        world,
        definePackage({
            ...testIdentity,
            objects: [card],
        }),
        [
            defineHandler(
                card,
                {
                    remark: async (call) =>
                        call.update({ name: `${call.target.name}: ${call.input.text}` }),
                    discard: async (call) => {
                        await call.remove();

                        return call.target;
                    },
                },
                { package: card.package },
            ),
        ],
    );
    const created = await run(store, card.call("create", { spaceId, name: "Plan" }));
    const remarked = await run(
        store,
        card.call("remark", { spaceId, id: created.id, text: "ship it" }),
    );
    await run(store, card.call("discard", { spaceId, id: created.id }));
    const listed = await store.query(
        userContext(users.alice, spaceId, { environment: world }).access(),
        card.call("list", { spaceId }),
    );

    // run the update and the removal at the store, each in its handler's session
    expect({
        remarked: [remarked.name, remarked["revision"]],
        listed: listed.items,
        exchange: exchange.filter(([, kind]) => kind !== "handle"),
    }).toEqual({
        remarked: ["Plan: ship it", 2],
        listed: [],
        exchange: [
            ["session 1", "update", { kind: "update", changes: { name: "Plan: ship it" } }],
            ["session 1", "answer", { name: "Plan: ship it" }],
            ["session 1", "answer", { name: "Plan: ship it" }],
            ["session 2", "remove", { kind: "remove" }],
            ["session 2", "answer", null],
            ["session 2", "answer", { name: "Plan: ship it" }],
        ],
    });
});

test("serve the installation's own package", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { store } = await serveCards(
        world,
        definePackage({
            ...testIdentity,
            objects: [card],
        }),
    );

    expect(store.packages.map((served) => served.package.id)).toEqual([card.package.id]);
});

test("scope method callers by kind", () => {
    // ask each site for the package stamp, the installation mark and the client get
    const sites: readonly CallSite[] = [
        CallSite.store,
        CallSite.package(card.package.id, (type) => type.package.id),
        CallSite.package(OTHER_PACKAGE, () => OTHER_PACKAGE),
        CallSite.package(OTHER_PACKAGE, (type) => type.package.id),
        { kind: "installation" },
        CallSite.client,
    ];
    const covered = sites.map((site) =>
        ["stamp", "mark", "get"].map((name) => CallSite.covers(site, card, card.method(name))),
    );

    expect(covered).toEqual([
        [true, true, true],
        [true, true, true],
        [true, true, true],
        [false, true, true],
        [false, true, true],
        [false, false, true],
    ]);
});

test("read types without a handler", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // remark by titling the card after the caller's notes
    const { store } = await serveCards(
        world,
        definePackage({
            ...testIdentity,
            objects: [card, cardNote],
        }),
        [
            defineHandler(
                card,
                {
                    remark: async (call) => {
                        const notes = await call.read(cardNote).findMany();
                        await call.mutate(call.caller, [
                            card.call("update", {
                                spaceId,
                                id: call.target.id,
                                name: notes.map((row) => row.text).join(", "),
                            }),
                        ]);

                        return call.target;
                    },
                },
                { package: card.package },
            ),
        ],
    );

    // write a note and a card as alice, then remark on the card
    const caller = userContext(users.alice, spaceId, { environment: world }).access();
    await store.mutate(caller, {
        id: RequestId.create(store.environment),
        calls: [cardNote.call("create", { spaceId, text: "ship it" })],
    });
    const created = await run(store, card.call("create", { spaceId, name: "Plan" }));
    await run(store, card.call("remark", { spaceId, id: created.id, text: "now" }));
    const stored = await store.query(caller, card.call("get", { spaceId, id: created.id }));

    expect(stored.name).toBe("ship it");
});

test("refuse two installations of a package", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // install the cards twice in the space, each in a separate isolate
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { card, note: cardNote, space }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const cards = definePackage({
        ...testIdentity,
        objects: [card],
    });
    const installed = await testServerContext(card.package, spaceId, world);
    const client = (id: Identifier<"installation">) =>
        new ObjectHandlerClient({
            server: { ...installed, installation: id },
            declarations: declarationsOf(cards),
            send: () => Promise.reject(new TypeError("the cards do not have handlers")),
        });
    const first = schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-0000000000d1");
    const second = schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-0000000000d2");

    // serve both from one store
    const events = await testEvents(storage.database, world);
    const serve = () =>
        new ObjectStore({
            servers: [],
            chain: async () => undefined,
            environment: world,
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events,
            origin: { package: card.package },
            policies: [space],
            handlerClients: [client(first), client(second)],
        });

    // refuse the second installation alone, serving the first
    expect(serve().refused).toEqual([
        {
            installation: second,
            packageId: card.package.id,
            error: new TypeError(
                `installation '${first}' and installation '${second}' both implement card objects of '${card.package.id}'`,
            ),
        },
    ]);
});

/** Declare the types of an app that attaches two types to every authored object. */
function stickersPackage() {
    // declare both by the same permission of their hosts, which cannot derive it twice
    const identity = { id: OTHER_PACKAGE, name: "@app/stickers", version: "2026.9.0" };
    const module = { package: identity };
    const attaching = (name: string) =>
        defineObject(
            {
                name,
                plural: `${name}s`,
                title: t`${plural(argument("count"), { one: "sticker", other: "stickers" })}`,
                scope: space,
                fields: { text: field.string().labeled(t.context("label")`text`) },
                access: { permissions: { read: through("parent", "read") } },
                traits: [nested({ in: "any", add: "mark" })],
                on: [{ trait: "authored", by: "read" }],
            },
            (method) => ({ create: method.create({ permission: "read" }) }),
            module,
        );

    return definePackage(
        { ...testIdentity, objects: [attaching("sticker"), attaching("stamp")] },
        module,
    );
}

test("serve the others beside an installation whose types fail the store", async () => {
    // declare books that people write, and an app that breaks the types of others
    const id = schema.identifier("package").parse("package-01996ab0-0000-7000-8000-0000000000e2");
    const module = { package: { id, name: "@app/books", version: "2026.9.0" } };
    const book = defineObject(
        {
            name: "book",
            plural: "books",
            title: t`${plural(argument("count"), { one: "book", other: "books" })}`,
            scope: space,
            fields: { title: field.string().labeled(t.context("label")`title`) },
            access: { permissions: {} },
            traits: [authored({ by: "write" }), shareable({})],
        },
        (method) => ({ create: method.create({ permission: "write" }) }),
        module,
    );
    const books = definePackage({ ...testIdentity, objects: [book] }, module);
    const stickers = stickersPackage();
    const types = [book, ...Object.values(stickers.objects)];
    const objects = await TestObjectStore.open({
        packages: [
            Package.of(objectPackage, {
                objects: [...Object.values(objectPackage.objects), space],
            }),
        ],
        scope: space.reference(Scope.universe.id, spaceId),
        tables: types.map((type) => type.table),
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const { store, environment: world } = objects;

    // install the books before the stickers
    const client = async (handle: Package & PackageIdentity, last: string) =>
        new ObjectHandlerClient({
            server: {
                ...(await testServerContext(handle, spaceId, world)),
                installation: schema
                    .identifier("installation")
                    .parse(`installation-01996ab0-0000-7000-8000-0000000000${last}`),
            },
            declarations: declarationsOf(handle),
            send: () => Promise.reject(new TypeError("the apps do not have handlers")),
        });
    const good = await client(books, "d1");
    const bad = await client(stickers, "d2");
    const seen = () => ({
        served: types
            .filter((type) => store.objects.some((each) => each.same(type)))
            .map(({ name }) => name),
        refused: store.refused.map(({ packageId, error }) => [packageId, error.message]),
    });

    // open with both, whose order does not decide
    const own = store.servers;
    store.apply(own, [bad, good]);
    const opened = seen();

    // add the bad app to a store that serves the good one, then remove it
    store.apply(own, [good]);
    const alone = seen();
    store.apply(own, [bad, good]);
    const again = seen();
    store.apply(own, [good]);
    const message =
        "object layout already derives permission 'mark', which attaching 'stamps' also derives";
    const both = { served: ["book"], refused: [[OTHER_PACKAGE, message]] };
    const one = { served: ["book"], refused: [] };
    expect({ opened, alone, again, removed: seen() }).toEqual({
        opened: both,
        alone: one,
        again: both,
        removed: one,
    });
});

test("serve the others beside an installation with a layout of another release", async () => {
    // declare songs in a list
    const id = schema.identifier("package").parse("package-01996ab0-0000-7000-8000-0000000000e4");
    const module = { package: { id, name: "@app/songs", version: "2026.9.0" } };
    const song = defineObject(
        {
            name: "song",
            plural: "songs",
            title: t`${plural(argument("count"), { one: "song", other: "songs" })}`,
            scope: space,
            fields: { title: field.string().labeled(t.context("label")`title`) },
            access: { permissions: ["read", "write"] },
            traits: [
                presentable({
                    title: "title",
                    layouts: [Layout.of({ name: "all", title: t`All`, display: { kind: "list" } })],
                }),
                searchable({}),
            ],
        },
        (method) => ({ create: method.create({ permission: "write" }) }),
        module,
    );
    const songs = definePackage({ ...testIdentity, objects: [song] }, module);
    const reference = space.reference(Scope.universe.id, spaceId);
    const objects = await TestObjectStore.open({
        packages: [
            Package.of(objectPackage, {
                objects: [...Object.values(objectPackage.objects), space],
            }),
        ],
        scope: reference,
        tables: song.tables,
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const { store, environment: world } = objects;

    // install the songs with a display that this release does not know
    const declarations = declarationsOf(songs).map((each) => {
        const text = JSON.stringify(each.description ?? {});
        const changed = text.replace('"display":{"kind":"list"}', '"display":{"kind":"other"}');

        return { ...each, description: schema.jsonObject().parse(JSON.parse(changed)) };
    });
    const installation = new ObjectHandlerClient({
        server: await testServerContext(songs, spaceId, world),
        declarations,
        send: () => Promise.reject(new TypeError("the songs do not have handlers")),
    });
    store.apply(store.servers, [installation]);

    // expect a search of the others, and the songs refused alone
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    const { hits } = await store.search(alice, spaceId, "moon", { limit: 10 });
    expect({
        hits,
        types: store.objects.filter((type) => type.same(song)),
        refused: store.refused.map(({ packageId }) => packageId),
    }).toEqual({ hits: [], types: [], refused: [id] });
});

test("check a home's parent against its chain", async () => {
    // run in a world of its own, with a space's tables
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { space }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());

    // open the space's home below a parent, its chain at the account
    const accountId = "account-01996ab0-0000-7000-8000-000000000001";
    const blobs = testBlobs(storage.database, world);
    const open = async (parent: string) =>
        await ObjectStore.memory(space.reference(parent, spaceId), {
            servers: [],
            chain: async () => ({ kind: "home", parent: accountId }),
            environment: world,
            principal: spacePrincipal(spaceId),
            blobs,
            origin: { package: PackageVersion.of(objectPackage) },
            policies: [space],
        });

    // refuse a reference below the universe, then write the row below the account
    const misplaced = await open(Scope.universe.id).catch((error: unknown) => error);
    const store = await open(accountId);
    const [row] = await Scope.read(store.database.snapshot(), [spaceId]);

    expect([misplaced, row?.parent]).toEqual([
        new TypeError(
            `scope '${spaceId}' is invalid: its reference is below 'universe', its chain's parent is '${accountId}'`,
        ),
        accountId,
    ]);
});

test("serve platform and package cards", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // declare an installed package's card type beside the platform's
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { card, note: cardNote, space }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const cards = definePackage({
        ...testIdentity,
        objects: [card],
    });
    const installed = { ...card.package, id: OTHER_PACKAGE, name: "@app/cards" };
    const client = new ObjectHandlerClient({
        server: await testServerContext(installed, spaceId, world),
        declarations: declarationsOf(cards).map((entry) => moved(entry, installed)),
        send: () => Promise.reject(new TypeError("the cards do not have handlers")),
    });

    // serve the platform's cards and the installation's from one store
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        servers: [testLocal(defineServer(cards, {}))],
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: card.package },
        policies: [space],
        handlerClients: [client],
    });

    // serve both types, each package routing its type under the card route
    expect(store.objects.map((type) => type.typeReference)).toEqual([
        { packageId: card.package.id, type: "card" },
        { packageId: OTHER_PACKAGE, type: "card" },
    ]);
    expect(
        store.packages.map((served) =>
            Object.keys(typeof served.router === "function" ? served.router() : served.router),
        ),
    ).toEqual([["card"], ["card"]]);
});

test("describe both packages", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the platform's photos and an installed package's cards from one store
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { photo, card, space }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const photos = definePackage({
        ...testIdentity,
        objects: [photo],
    });
    const cards = definePackage({
        ...testIdentity,
        objects: [card],
    });
    const installed = { ...card.package, id: OTHER_PACKAGE, name: "@app/cards" };
    const client = new ObjectHandlerClient({
        server: await testServerContext(installed, spaceId, world),
        declarations: declarationsOf(cards).map((entry) => moved(entry, installed)),
        send: () => Promise.reject(new TypeError("the cards do not have handlers")),
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        servers: [testLocal(defineServer(photos, {}))],
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: card.package },
        policies: [space],
        handlerClients: [client],
    });

    // declare every type the store describes, the photo's image with its limits
    const types = ObjectTypePool.of([]).declare(store.types());
    const described = present(
        types.find((type) => type.name === "photo"),
        "the described photo type",
    );
    expect({
        types: types.map((type) => [type.package.id, type.name]),
        limits: described.fields["image"]?.limits,
    }).toEqual({
        types: [
            [OTHER_PACKAGE, "card"],
            [space.package.id, "space"],
            [card.package.id, "photo"],
        ],
        limits: { accept: ["image/*"] },
    });
});

test("list handler phases", () => {
    // declare controlled machines handling their creation, and implement the trait's observe
    const machine = defineObject(
        {
            name: "machine",
            plural: "machines",
            title: t`${plural(argument("count"), { one: "machine", other: "machines" })}`,
            scope: space,
            fields: { owner: field.reference(principal.user).caller() },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
            },
            traits: [controlled()],
        },
        (method) => ({
            create: method.create(),
        }),
    );
    const handler = defineHandler(
        machine,
        { create: (call, next) => next(call), observe: { authorize: async () => {} } },
        { package: machine.package },
    );

    // list only the package's phases
    expect({ declared: machine.phases, handler: handler.describe() }).toEqual({
        declared: {},
        handler: {
            type: machine.typeReference,
            phases: { create: ["handle"], observe: ["authorize"] },
        },
    });
});

test("rethrow handler failures faithfully", async () => {
    // fail a handler, and read its answer as JSON on the other side
    const thrown = new TypeError("the card has no title");
    const answer = Answer.parse(
        JSON.parse(
            JSON.stringify(
                await Answer.of(() => {
                    throw thrown;
                }),
            ),
        ),
    );

    // throw its code, status and message, caused by an error at the thrown stack
    const failed = (() => {
        try {
            return Answer.result(answer);
        } catch (error) {
            return error;
        }
    })();
    const cause = failed instanceof Error ? failed.cause : undefined;
    expect([
        Failure.of(failed),
        cause instanceof Error ? [cause.message, cause.stack] : cause,
    ]).toEqual([
        Failure.http("INTERNAL_SERVER_ERROR", "the card has no title"),
        ["the card has no title", thrown.stack],
    ]);
});

test("describe a view-only installation", async () => {
    // run in a world of its own, over the platform's tables alone
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({ packages: [objectPackage], follows: [], tables: [] }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());

    // install a package whose build declares one view and no objects, its handlers in an isolate
    const pagesVersion = PackageVersion.parse({
        id: OTHER_PACKAGE,
        name: "@example/pages",
        version: "2026.9.0",
    });
    const view = {
        kind: "view",
        kindPackageId: VIEW_PACKAGE,
        name: "home",
        description: { categories: ["home"] },
    };
    const installed = {
        ...(await testServerContext(pagesVersion, spaceId, world)),
        build: await MemoryBuild.of(pagesVersion, [view], world.crypto),
    };
    const client = new ObjectHandlerClient({
        server: installed,
        declarations: [],
        send: () => Promise.reject(new TypeError("the pages do not have handlers")),
    });
    const store = new ObjectStore({
        servers: [],
        chain: async () => undefined,
        environment: world,
        blobs: testBlobs(storage.database, world),
        principal: spacePrincipal(spaceId),
        origin: { package: PackageVersion.of(objectPackage) },
        policies: [space],
        handlerClients: [client],
    });

    // fail its first read, of the digest and then of the declarations
    const failure = new Error("connection closed");
    for (const method of ["digest", "declarations"] as const) {
        vi.spyOn(installed.build, method).mockRejectedValueOnce(failure);
        await expect(store.describe()).rejects.toBe(failure);
    }

    // describe it by its build, with no types
    const described = await store.describe();
    expect(described.packages.find((each) => each.packageId === pagesVersion.id)).toEqual({
        packageId: pagesVersion.id,
        scope: spaceId,
        installation: { id: installed.installation, name: installed.name },
        build: await installed.build.digest(),
        types: [],
        actions: [],
        kinds: [{ kind: "view", kindPackageId: VIEW_PACKAGE }],
    });

    // read the declarations again after the builds fail to digest
    const build = await installed.build.digest();
    const kind = { kindPackageId: PackageId.parse(VIEW_PACKAGE), kind: "view" };
    vi.spyOn(installed.build, "digest").mockRejectedValueOnce(failure);
    await expect(store.declarations(build, kind)).rejects.toBe(failure);
    expect((await store.declarations(build, kind)).map(({ name }) => name)).toEqual(["home"]);
});

/** The handle of the labels package, which the store serves only once applied. */
const LABELS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000a9",
    name: "@example/labels",
    version: "2026.9.0",
});

/** A label in a space. */
const label = defineObject(
    {
        name: "label",
        plural: "labels",
        title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
        scope: space,
        fields: { name: field.string(schema.string().min(1)) },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
    { package: LABELS },
);

/** The package of labels. */
const labelsPackage = definePackage(
    {
        ...testIdentity,
        objects: [label],
    },
    { package: LABELS },
);

test("take a transition input a later release adds", async () => {
    // store a lane of the first release
    const simulation = testSimulation();
    const scope = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000403");
    await using objects = await TestObjectStore.open({
        packages: [closingPackage],
        scope,
        simulation,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const lanes = objects.as(users.alice).client(closingPackage);
    const lane = await lanes.lane.create({ spaceId: objects.scope, title: "Today" });

    // apply the later release, then close the lane with a new title
    objects.apply([testLocal(defineServer(renamingPackage, {}))]);
    const renaming = objects.as(users.alice).client(renamingPackage);
    const closed = await renaming.lane.close({
        spaceId: objects.scope,
        id: lane.id,
        title: "Done",
    });

    expect({ status: closed.status, title: closed.title }).toEqual({
        status: "closed",
        title: "Done",
    });
});

test("describe a later release to a reader of the first", async () => {
    // serve lanes of the first release, and read which types a reader knows
    const simulation = testSimulation();
    const scope = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000404");
    await using objects = await TestObjectStore.open({
        packages: [closingPackage],
        scope,
        simulation,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { store } = objects;
    const lane = closingLane.typeReference;
    const known = store.types({ types: [lane] }).map((each) => ObjectDescription.key(each));

    // apply a later release with another type
    const buoy = defineObject(
        {
            name: "buoy",
            plural: "buoys",
            title: t`${plural(argument("count"), { one: "buoy", other: "buoys" })}`,
            scope: space,
            fields: { name: field.string(schema.string().min(1)) },
            traits: [shareable({})],
        },
        (method) => ({ create: method.create() }),
        { package: LANES_NEXT },
    );
    const buoyPackage = definePackage(
        { ...testIdentity, objects: [renamingLane, buoy] },
        { package: LANES_NEXT },
    );
    objects.apply([testLocal(defineServer(buoyPackage, {}))]);
    const read = (request: ObjectTypeRequest) =>
        store
            .types(request)
            .map((each) => `${each.name} ${each.package.version}`)
            .toSorted();

    // expect the added type once requested, and the changed one from a reader that knows none
    expect({
        known: read({ types: [lane], known }),
        added: read({ types: [buoy.typeReference], known }),
        upgrade: read({ types: [lane] }),
    }).toEqual({
        known: [],
        added: [`buoy ${LANES_NEXT.version}`],
        upgrade: [`lane ${LANES_NEXT.version}`, `space ${space.package.version}`],
    });
});

test("serve a later applied package", async () => {
    // serve notes and pages over a database that stores labels too
    const simulation = testSimulation();
    const scope = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000400");
    await using objects = await TestObjectStore.open({
        packages: [notesPackage, pagesPackage],
        tables: label.tables,
        scope,
        simulation,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const [, pagesVersion] = objects.store.packages;

    // serve labels as the scope's own, then apply them beside the others
    const labels = testLocal(defineServer(labelsPackage, {}));
    objects.apply([...objects.store.servers, labels]);

    // create a label through the applied package, pages keeping its handler
    const created = await objects.as(users.alice).client(labelsPackage).label.create({
        spaceId: objects.scope,
        name: "Urgent",
    });
    const [, kept] = objects.store.packages;

    expect({
        served: objects.store.packages.map((handler) => handler.package.id),
        isKept: kept === pagesVersion,
        name: created.name,
    }).toEqual({
        served: [notesPackage.id, pagesPackage.id, labelsPackage.id],
        isKept: true,
        name: "Urgent",
    });
});

test("leave a device's types to its store", async () => {
    // declare an app of its own, with the lamps of a space and a theme each device stores
    const id = schema.identifier("package").parse("package-01996ab0-0000-7000-8000-0000000000e3");
    const module = { package: { id, name: "@app/lamps", version: "2026.9.0" } };
    const lamp = defineObject(
        {
            name: "lamp",
            plural: "lamps",
            title: t`${plural(argument("count"), { one: "lamp", other: "lamps" })}`,
            scope: space,
            fields: { isOn: field.boolean() },
            access: { permissions: ["read", "write"] },
        },
        (method) => ({ create: method.create({ permission: "write" }) }),
        module,
    );
    const theme = defineObject(
        {
            name: "theme",
            plural: "themes",
            title: t`${plural(argument("count"), { one: "theme", other: "themes" })}`,
            scope: device,
            storage: "local",
            fields: { color: field.string() },
            access: { permissions: ["read", "write"] },
        },
        undefined,
        module,
    );
    const handle = definePackage({ ...testIdentity, objects: [lamp, theme] }, module);
    const reference = space.reference(Scope.universe.id, spaceId);
    const objects = await TestObjectStore.open({
        packages: [
            Package.of(objectPackage, {
                objects: [...Object.values(objectPackage.objects), space],
            }),
        ],
        scope: reference,
        tables: lamp.tables,
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const { store, environment: world } = objects;

    // serve the package from the store's own code, then as an installation
    const own = store.servers;
    const seen = () => ({
        served: store.objects
            .filter((type) => [lamp, theme].some((each) => each.same(type)))
            .map(({ name }) => name),
        refused: store.refused.map(({ error }) => error.message),
    });
    store.apply([...own, testLocal(defineServer(handle, {}))], []);
    const builtin = seen();
    const installation = new ObjectHandlerClient({
        server: await testServerContext(handle, spaceId, world),
        declarations: declarationsOf(handle),
        send: () => Promise.reject(new TypeError("the app does not have handlers")),
    });
    store.apply(own, [installation]);
    const installed = seen();

    // expect the space to serve its lamps alone
    expect([builtin, installed]).toEqual([
        { served: ["lamp"], refused: [] },
        { served: ["lamp"], refused: [] },
    ]);
});

test("refuse an unknown type as starting while an installation is pending", async () => {
    // serve notes alone
    const simulation = testSimulation();
    const scope = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000402");
    await using objects = await TestObjectStore.open({
        packages: [notesPackage],
        scope,
        simulation,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const labels = { packageId: labelsPackage.id, type: label.name };
    const read = () => {
        try {
            return objects.store.requireType(labels).name;
        } catch (error) {
            const { reason, message, retryAfter } = Failure.of(error);

            return [reason, message, retryAfter];
        }
    };

    // read labels while their installation is pending, then while another package's is
    const installation = schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000403");
    objects.store.setPending(new Map([[installation, labelsPackage.id]]));
    const pending = read();
    objects.store.setPending(new Map([[installation, notesPackage.id]]));
    const settled = read();

    // expect a starting refusal naming the installation, then a lasting one
    expect([pending, settled, objects.store.requireType(note.typeReference).name]).toEqual([
        [
            "SERVER_UNAVAILABLE",
            `server '${labelsPackage.id}' is unavailable: the store does not serve its label until '${installation}' start`,
            1000,
        ],
        [
            "TYPE_NOT_FOUND",
            `object type label of server '${labelsPackage.id}' not found`,
            undefined,
        ],
        "note",
    ]);
});

test("keep a device's change of a starting package until it serves", async () => {
    // serve notes over a database that stores labels too, whose installation starts
    const simulation = testSimulation();
    const scope = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000405");
    const alice = principal.user.reference(Scope.universe.id, users.alice);
    await using objects = await TestObjectStore.open({
        packages: [notesPackage],
        tables: label.tables,
        scope,
        simulation,
        owners: [alice],
    });
    const installation = schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000406");
    objects.store.setPending(new Map([[installation, labelsPackage.id]]));

    // create a label on a laptop, which the store refuses as starting
    const laptop = await objects.replicate(
        { note, label },
        { scope: objects.scope, caller: alice },
    );
    const created = laptop.label.create({ spaceId: objects.scope, name: "Urgent" });
    let outcome = "waiting";
    const answered = created.then(
        ({ name }) => (outcome = `stored ${name}`),
        (error: unknown) => (outcome = Failure.of(error).reason),
    );
    await created.predicted;
    await simulation.idle();
    const early = outcome;

    // serve labels
    objects.apply([...objects.store.servers, testLocal(defineServer(labelsPackage, {}))]);
    objects.store.setPending(new Map());
    await simulation.until(() => outcome !== "waiting");
    await answered;

    // expect it stored after attempts the laptop reports as warnings
    const reasons = objects.telemetry.take().map(({ message }) => message);
    expect({ early, outcome, reasons: [...new Set(reasons)] }).toEqual({
        early: "waiting",
        outcome: "stored Urgent",
        reasons: [
            `server '${labelsPackage.id}' is unavailable: the store does not serve its label until '${installation}' start`,
        ],
    });
});

test("decide on a pushed call of the releases it serves alone", async () => {
    // serve notes, and push a note as its author
    const simulation = testSimulation();
    const scope = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000407");
    const alice = principal.user.reference(Scope.universe.id, users.alice);
    await using objects = await TestObjectStore.open({
        packages: [notesPackage],
        scope,
        simulation,
        owners: [alice],
    });
    const { environment } = objects;
    const client = createRouterClient(
        { store: objects.store.procedures() },
        { context: userContext(users.alice, objects.scope, { environment }) },
    );
    const push = async (call: Partial<Call>) => {
        // answer the reason of the one change's outcome, or of the push it fails
        try {
            const { outcomes } = await client.store.push({
                scope: objects.scope,
                isQueued: true,
                mutations: [
                    {
                        id: RequestId.create(objects.environment),
                        calls: [
                            {
                                type: note.typeReference,
                                method: "create",
                                release: note.package.version,
                                edition: 1,
                                input: { spaceId: objects.scope },
                                ...call,
                            },
                        ],
                    },
                ],
            });
            const [first] = outcomes;

            return first !== undefined && "error" in first.outcome
                ? ["decided", first.outcome.error.reason]
                : ["stored"];
        } catch (error) {
            return ["undecided", Failure.of(error).reason];
        }
    };

    // refuse a method no release has, and leave those of a later release and of another package
    expect([
        await push({ method: "missing" }),
        await push({ method: "missing", release: "2099.1.0" }),
        await push({ edition: 99, release: "2099.1.0" }),
        await push({ type: label.typeReference }),
    ]).toEqual([
        ["decided", "METHOD_INVALID"],
        ["undecided", "METHOD_INVALID"],
        ["undecided", "RELEASE_INVALID"],
        ["undecided", "METHOD_INVALID"],
    ]);
});

test("establish a policy over the served types, then serve its type", async () => {
    // serve notes over a database that stores labels too
    const simulation = testSimulation();
    const scope = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000401");
    await using objects = await TestObjectStore.open({
        packages: [notesPackage],
        tables: label.tables,
        scope,
        simulation,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const decides = () => objects.store.authorizer.schema.find(label.typeReference) !== undefined;
    const before = decides();

    // establish the labels' policy
    objects.store.establish([label.policy]);
    const established = decides();

    // serve labels
    objects.apply([...objects.store.servers, testLocal(defineServer(labelsPackage, {}))]);

    expect({ before, established, served: decides() }).toEqual({
        before: false,
        established: true,
        served: true,
    });
});

test("wait for the reloaded loop", async () => {
    // serve notes and pages, idle once the loop runs
    const simulation = testSimulation();
    const scope = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000401");
    await using objects = await TestObjectStore.open({
        packages: [notesPackage, pagesPackage],
        tables: label.tables,
        scope,
        simulation,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    await objects.store.idle();

    // apply labels, which reloads the loop, then idle on the next loop before a deadline
    objects.apply([...objects.store.servers, testLocal(defineServer(labelsPackage, {}))]);
    const { clock } = objects.environment;
    const deadline = clock.now() + 1000;
    await objects.store.idle(deadline);
    const settled = clock.now();
    await objects.store.idle();

    // settle through the next loop before the deadline, serving labels beside the others
    expect({
        isBeforeDeadline: settled < deadline,
        served: objects.store.packages.map((handler) => handler.package.id),
    }).toEqual({
        isBeforeDeadline: true,
        served: [notesPackage.id, pagesPackage.id, labelsPackage.id],
    });
});

test("drop positions of removed jobs", async () => {
    // serve notes, and leave a position of a release that no longer runs
    const simulation = testSimulation();
    const scope = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000401");
    await using objects = await TestObjectStore.open({
        packages: [notesPackage],
        tables: label.tables,
        scope,
        simulation,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { log } = objects.store.database;
    await objects.store.idle();
    const running = await log.checkpoints("controller:");
    await log.advance({ name: "controller:replaced", tables: [] }, 0, Number.MAX_SAFE_INTEGER);

    // apply labels, which restarts the loop over the changed jobs, dropping the replaced position alone
    objects.apply([...objects.store.servers, testLocal(defineServer(labelsPackage, {}))]);
    await objects.store.idle();
    const kept = await log.checkpoints("controller:");
    expect(kept.filter((name) => running.includes(name) || name === "controller:replaced")).toEqual(
        running,
    );
});

/** The refusal of a method in the capped space, stating the way out of the cap. */
function refused(method: string): readonly [string, string, string] {
    return [
        "TOO_MANY_REQUESTS",
        "STORAGE_EXHAUSTED",
        `'${method}' exceeds the storage cap of scope '${spaceId}': delete data or change the plan`,
    ];
}

/** Serve the notes of a space as an installation storing them, with a client acting as alice. */
async function serveInstalledNotes(world: Environment) {
    // store the space's notes
    const storage = await TestDatabase.create(notesDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);

    // serve them as the notes installation, which sees nothing beyond its database here
    const server: ServerContext = {
        installation: schema
            .identifier("installation")
            .parse("installation-01996ab0-0000-7000-8000-000000000003"),
        name: "notes",
        scope: spaceId,
        build: await MemoryBuild.write(
            new Map(),
            { role: "app", package: note.package },
            world.crypto,
        ),
        environment: world,
        resources: new ResourceContext(),
        fetch: (sent) => Promise.reject(new Error(`the notes reach no '${sent.url}'`)),
        url: "https://notes--home.test",
        universe: "https://destack.test",
        remote: TestRemote.of({
            request: async () => {},
            stream: () => {
                throw new TypeError("the fixture streams no replicas");
            },
        }),
        dependencies: async () => [],
        distribution: new Distribution([], new Set()),
        layer: BuildLayer.empty(world.telemetry),
        settings: {},
        keys: await testKeys(world),
        connect: () => {
            throw new TypeError("the fixture reaches no installation");
        },
        at: () => {
            throw new TypeError("the fixture fetches no address");
        },
    };
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        server,
        servers: [
            {
                kind: "installation",
                implementation: defineServer(notesPackage, { types: [notebook, note] }),
                server,
            },
        ],
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: note.package },
    });
    const served = TestObjectStore.serve(store);
    onTestFinished(() => served[Symbol.asyncDispose]());

    return {
        environment: world,
        database,
        alice: ObjectCollection.http(
            notesPackage,
            served.as(users.alice).endpoint(notesPackage),
            world,
        ),
    };
}

test("cap writes over storage", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // create a notebook with two notes
    const { database, alice } = await serveInstalledNotes(world);
    const book = await alice.notebook.create({ spaceId, name: "Travel" });
    const packing = await alice.note.create({ spaceId, title: "Packing" });
    const tickets = await alice.note.create({ spaceId, title: "Tickets" });

    // cap the space's storage, as the replica of its scope row arrives from its machine
    await database.commit((transaction) => Scope.cap(transaction, spaceId, world.clock.now()));
    const created = await refusal(alice.note.create({ spaceId, title: "Hotels" }));
    const updated = await refusal(alice.notebook.update({ spaceId, id: book.id, name: "Trips" }));

    // list the notes, and move one to the trash, which frees storage
    const listed = await alice.note.findMany({ scope: spaceId });
    await alice.note.delete({ spaceId, id: packing.id });
    const restored = await refusal(alice.note.restore({ spaceId, id: packing.id }));

    // lift the cap, writing again
    await database.commit((transaction) => Scope.cap(transaction, spaceId, null));
    const hotels = await alice.note.create({ spaceId, title: "Hotels" });

    // state the refused method and the way out of the cap
    expect({
        created,
        updated,
        listed: listed.map((item) => item.title).toSorted(),
        restored,
        hotels: hotels.title,
        remaining: (await alice.note.findMany({ scope: spaceId }))
            .map((item) => item.id)
            .toSorted(),
    }).toEqual({
        created: refused("note.create"),
        updated: refused("notebook.update"),
        listed: ["Packing", "Tickets"],
        restored: refused("note.restore"),
        hotels: "Hotels",
        remaining: [tickets.id, hotels.id].toSorted(),
    });
});

/** The pages with a feed mount answering below /feed. */
const pages = definePackage({
    ...testIdentity,
    objects: [page],
    mounts: [defineMount({ name: "feed", path: "/feed" })],
});

/** The pages with a feed mount answering the space's installation alone. */
const customPages = definePackage({
    ...testIdentity,
    objects: [page],
    mounts: [defineMount({ name: "feed", path: "/feed", callers: "self" })],
});

/** Answer a feed request with the path and query it arrived at. */
const feed: MountFetch = async (request) => {
    const url = new URL(request.url);

    return Response.json({ path: url.pathname, query: url.search });
};

/** The pages as any served package, whose mounts any answers may claim to answer. */
const anyPackage: ObjectPackage = pages;

/** Serve the pages over a space's database, answering the given mounts. */
async function servePages(
    world: Environment,
    mounts: Readonly<Record<string, MountFetch>>,
    handle: ObjectPackage = anyPackage,
) {
    const storage = await TestDatabase.create(pageDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const events = await testEvents(storage.database, world);

    return async () =>
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(handle, { mounts }))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(handle) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events,
        });
}

test("answer below the mount", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the pages with their feed
    const composed = await servePages(world, { feed });
    const store = TestObjectStore.serve(await composed());
    onTestFinished(() => store[Symbol.asyncDispose]());
    const server = store.server(pages);

    // send requests below the feed, at it, and beside it
    const answer = async (path: string) => {
        const response = await server.fetch(new Request(`https://pages.test${path}`));

        return response.status === 200
            ? schema.json().parse(await response.json())
            : response.status;
    };

    expect([
        await answer("/feed/rss?limit=2"),
        await answer("/feed"),
        await answer("/feeds"),
    ]).toEqual([{ path: "/rss", query: "?limit=2" }, { path: "/", query: "" }, 404]);
});

test("refuse unanswered mounts", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the pages with each wrong answer
    const unanswered = await servePages(world, {});
    const stray = await servePages(world, { feed, atom: feed });

    await expect(unanswered()).rejects.toThrow(
        new TypeError(`package '${pages.name}' does not implement mount 'feed'`),
    );
    await expect(stray()).rejects.toThrow(
        new TypeError(`package '${pages.name}' does not declare mount 'atom'`),
    );
});

test("answer as the installation", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the feed to the space itself, its bearer the space's identifier
    const composed = await servePages(world, { feed }, customPages);
    const store = TestObjectStore.serve(await composed());
    onTestFinished(() => store[Symbol.asyncDispose]());
    const server = store.server(customPages);

    // call the feed as the space, as a user, and as no one
    const status = async (caller: Subject | undefined) => {
        const headers = caller === undefined ? {} : { authorization: TestBearer.header(caller) };
        const response = await server.fetch(new Request("https://pages.test/feed", { headers }));
        await response.body?.cancel();

        return response.status;
    };
    expect([
        await status(spacePrincipal(spaceId)),
        await status(principal.user.reference("universe", users.alice)),
        await status(undefined),
    ]).toEqual([200, 403, 401]);
});

/** A page its owner reads. */
const privatePage = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), title: field.string() },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    },
    (method) => ({ create: method.create(), list: method.list() }),
);

/** A task its owner reads. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), title: field.string() },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    },
    (method) => ({ create: method.create(), list: method.list() }),
);

/** A bookmark of a page or a task. */
const bookmark = defineObject(
    {
        name: "bookmark",
        plural: "bookmarks",
        title: t`${plural(argument("count"), { one: "bookmark", other: "bookmarks" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            /** The bookmarked page or task. */
            target: field.reference([privatePage, task]),
        },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    },
    (method) => ({ create: method.create(), list: method.list() }),
);

/** The package. */
const bookmarksPackage = definePackage({ ...testIdentity, objects: [privatePage, task, bookmark] });

/** The types a client follows. */
const OBJECTS = { page: privatePage, task, bookmark };

/** A row with a title, or none. */
const TITLED = schema.looseObject({ title: schema.string().nullable() });

/** The titles of a page's rows. */
const PAGES = schema.looseObject({ items: schema.array(TITLED) });

/** A space that asks another. */
const OTHER_SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000a5");

/** The space's database. */
const bookmarksDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: OBJECTS, tables: [] }],
        follows: [],
        tables: [],
    }),
});

test("include several reference types", async () => {
    // create alice's page and task, and bob's page
    const world = testSimulation().environment("test");
    const { connect, connection } = await serveBookmarks(world);
    const alice = connect(users.alice);
    const bob = connect(users.bob);
    const plan = await alice.page.create({ spaceId, title: "Plan" });
    const ship = await alice.task.create({ spaceId, title: "Ship" });
    const secret = await bob.page.create({ spaceId, title: "Secret" });

    // bookmark all three as alice
    const references = [
        privatePage.reference(spaceId, plan.id),
        task.reference(spaceId, ship.id),
        privatePage.reference(spaceId, secret.id),
    ];
    for (const reference of references) {
        await alice.bookmark.create({
            spaceId: spaceId,
            target: reference,
        });
    }

    // read the targets through the include and through get
    const laptop = await openClient(world, users.alice, connection(users.alice));
    const included = laptop.bookmark.findMany({ with: { target: true } }).subscribe();
    onTestFinished(async () => {
        await included.close();
    });
    await included.ready;
    const titles = (await included.read()).map(
        (item) => TITLED.parse(item.target ?? { title: null }).title,
    );
    const types: readonly ObjectType[] = [privatePage, task, privatePage];
    const got = await Promise.all(
        references.map((reference, index) =>
            laptop
                .$collection(nth(types, index))
                .findFirst({ scope: EVERY_SCOPE, where: { id: reference.id } }),
        ),
    );

    // expect bob's page absent from both
    expect([titles, got.map((row) => TITLED.parse(row ?? { title: null }).title)]).toEqual([
        ["Plan", "Ship", null],
        ["Plan", "Ship", null],
    ]);
});

test("query another home as the caller alone", async () => {
    // create a page of alice and one of bob at the home
    const world = testSimulation().environment("test");
    const { store: home, connect } = await serveBookmarks(world);
    await connect(users.alice).page.create({ spaceId, title: "Plan" });
    await connect(users.bob).page.create({ spaceId, title: "Secret" });

    // ask from another space
    const signers: Signer[] = [];
    const other = await askStore(world, async (scope, call, signer) => {
        const asked = present(signer, "the signer of a forwarded call");
        signers.push(asked);

        return await home.asRemote(asked).call(scope, call);
    });
    const listed = privatePage.call("list", { spaceId });
    const options = { home: { scope: spaceId, object: privatePage } };
    const titles = async (caller: AccessContext) =>
        PAGES.parse(await other.query(caller, listed, undefined, options)).items.map(
            ({ title }) => title,
        );
    const alice = userContext(users.alice, undefined, { environment: world }).access();
    const self = subjectContext(spacePrincipal(OTHER_SPACE), undefined, {
        environment: world,
    }).access();

    // read what each caller reads at the home
    expect({
        alice: await titles(alice),
        self: await titles(self),
        signers: signers.map(({ subject }) => subject),
    }).toEqual({
        alice: ["Plan"],
        self: [],
        signers: [
            principal.user.reference(Scope.universe.id, users.alice),
            spacePrincipal(OTHER_SPACE),
        ],
    });

    // refuse a caller without the permission
    const limited = AccessContext.of(
        { ...alice, permissions: [{ permission: privatePage.permission("read") }] },
        world.clock.now(),
    );
    await expect(other.query(limited, listed, undefined, options)).rejects.toMatchObject({
        reason: "DELEGATE_DENIED",
    });
    expect(signers.length).toBe(2);
});

test("list every scope of a served call within the caller's access", async () => {
    // create a page of alice and one of bob
    const world = testSimulation().environment("test");
    const { connect, connection } = await serveBookmarks(world);
    await connect(users.alice).page.create({ spaceId, title: "Plan" });
    await connect(users.bob).page.create({ spaceId, title: "Secret" });

    // list every scope as each person and as one without a page
    const call = privatePage.call("list", { spaceId: EVERY_SCOPE });
    const titles = async (user: Identifier<"user">) =>
        PAGES.parse(await connection(user).call(spaceId, call)).items.map(({ title }) => title);
    expect([await titles(users.alice), await titles(users.bob), await titles(users.carol)]).toEqual(
        [["Plan"], ["Secret"], []],
    );

    // refuse the wildcard at a foreign scope
    await expect(connection(users.alice).call(OTHER_SPACE, call)).rejects.toMatchObject({
        reason: "SCOPE_INVALID",
    });
});

test("refuse asking another home in a call that writes", async () => {
    // ask as a page is created
    const world = testSimulation().environment("test");
    const home = { scope: spaceId, object: privatePage };
    const asking = privatePage.implement({
        methods: {
            create: async (call, next) => {
                await call.queryRemote(privatePage.call("list", { spaceId }), home);

                return await next(call);
            },
        },
    });
    const calls: string[] = [];
    const other = await askStore(
        world,
        async (scope) => {
            calls.push(scope);

            return await Promise.resolve({ items: [] });
        },
        [asking],
    );
    const caller = userContext(users.alice, undefined, { environment: world }).access();
    const input = { spaceId: OTHER_SPACE, title: "Plan" };

    // refuse it before anything leaves
    await expect(
        other.mutate(caller, {
            id: RequestId.create(world),
            calls: [privatePage.call("create", input)],
        }),
    ).rejects.toThrow("'page.create' cannot ask another home while it writes");
    expect(calls).toEqual([]);
});

/** Open a store of another space. */
async function askStore(
    world: Environment,
    call: ObjectRemote["call"],
    types: readonly ObjectType[] = [],
): Promise<ObjectStore> {
    // store the other space's objects
    const storage = await TestDatabase.create(bookmarksDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, OTHER_SPACE);

    // reach every other home through the test
    const remote = TestRemote.of(
        {
            request: async () => {},
            stream: () => {
                throw new TypeError("the fixture streams no replicas");
            },
        },
        { call },
    );

    return await ObjectStore.memory(space.reference(Scope.universe.id, OTHER_SPACE), {
        servers: [testLocal(defineServer(bookmarksPackage, { types }))],
        chain: async () => undefined,
        environment: world,
        origin: { package: PackageVersion.of(bookmarksPackage) },
        principal: spacePrincipal(OTHER_SPACE),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        publisher: () => remote,
        remote,
    });
}

/** Serve the space to its users. */
async function serveBookmarks(world: Environment) {
    // store the space's objects
    const storage = await TestDatabase.create(bookmarksDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // authenticate each request as the user its bearer credential identifies
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        servers: [testLocal(defineServer(bookmarksPackage, {}))],
        chain: async () => undefined,
        environment: world,
        origin: { package: PackageVersion.of(bookmarksPackage) },
        principal: spacePrincipal(spaceId),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
    });
    const served = TestObjectStore.serve(store);
    onTestFinished(() => served[Symbol.asyncDispose]());
    const connection = (name: Identifier<"user">) => served.as(name).connect(bookmarksPackage);
    const connect = (name: Identifier<"user">) => served.as(name).client(bookmarksPackage);

    return { store, connect, connection };
}

/** Open a user's device client of the space. */
async function openClient(world: Environment, name: Identifier<"user">, remote: ObjectConnection) {
    // create the local database
    const storage = await TestDatabase.create(DeviceReplica.tables(OBJECTS), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, OBJECTS);
    const client = await DeviceReplica.open({
        environment: world,
        database: storage.database,
        objects: OBJECTS,
        scope: spaceId,
        caller: principal.user.reference("universe", name),
        remote,
    });

    // push and follow until the test finishes
    const loops = new TaskGroup();
    loops.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await loops.close();
        await client.$close();
    });

    return client;
}

/** The handle of the addresses package. */
const ADDRESSES = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000f8",
    name: "@example/addresses",
    version: "2026.9.0",
});

/** The fields of a type addressed by its name. */
const NAMED = { name: field.string(schema.string().min(1)) };

/** A tag of a space, addressed by its name. */
const tag = defineObject(
    {
        name: "tag",
        plural: "tags",
        title: t`${plural(argument("count"), { one: "tag", other: "tags" })}`,
        scope: space,
        key: "name",
        fields: NAMED,
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
    { package: ADDRESSES },
);

/** A badge of a space, addressed by its name as tags are. */
const badge = defineObject(
    {
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "badge", other: "badges" })}`,
        scope: space,
        key: "name",
        fields: NAMED,
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
    { package: ADDRESSES },
);

/** A memo of a space, addressed by its identifier alone. */
const memo = defineObject(
    {
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: space,
        fields: { text: field.string() },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
    { package: ADDRESSES },
);

/** The package of tags, badges and memos. */
const addressesPackage = definePackage(
    { ...testIdentity, objects: [tag, badge, memo] },
    { package: ADDRESSES },
);

/** The module an app's editor view mounts. */
const EDITOR_ENTRY = "browser/editor.js";

/** The module of the editor view's client render. */
const EDITOR_MODULE = "browser/editor-module.js";

/** Serve an app installed under a name, whose build compiles an editor of memos at a route. */
async function editorApp(
    name: string,
    installation: string,
    route: {
        readonly path: string;
        readonly search: "view";
        readonly priority: "default" | "option";
    },
    categories: readonly "main"[],
    environment: Environment,
): Promise<ObjectHandlerClient> {
    // compile the editor into the app's browser output
    const version = PackageVersion.parse({
        ...ADDRESSES,
        id: OTHER_PACKAGE,
        name: `@example/${name}`,
    });
    const editor = {
        entrypoint: EDITOR_ENTRY,
        stylesheets: [],
        sandbox: {},
        routes: [
            {
                ...route,
                objects: { memo: { packageId: ADDRESSES.id, type: "memo" } },
                collection: null,
                title: null,
            },
        ],
        opens: [],
        categories: [...categories],
        panels: [],
        actions: [],
        audience: "person" as const,
        packages: [],
        render: { mode: "client" as const, module: EDITOR_MODULE },
    };
    const build = await MemoryBuild.of(version, [], environment.crypto, {
        files: new Map(
            [EDITOR_ENTRY, EDITOR_MODULE].map((path) => [
                path,
                new TextEncoder().encode("export {};\n"),
            ]),
        ),
        outputs: {
            browser: {
                runtime: "browser",
                emit: true,
                workloads: {},
                views: { editor },
                directory: "browser",
                exports: {},
                peers: {},
            },
        },
    });

    // serve it isolated, under its name
    const server = {
        ...(await testServerContext(version, spaceId, environment)),
        installation: schema.identifier("installation").parse(installation),
        name,
        build,
    };

    return new ObjectHandlerClient({
        server,
        declarations: [],
        send: () => Promise.reject(new TypeError(`'${name}' does not have handlers`)),
    });
}

test("resolve a live identifier to its object", async () => {
    // create an issue with a number
    await using objects = await TestObjectStore.open({
        packages: [trackerPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(trackerPackage);
    const scope = objects.scope;
    const owner = await alice.team.create({ spaceId: scope, key: "COR" });
    const { id } = await alice.issue.create({
        spaceId: scope,
        title: "Fix the login",
        team: { id: owner.id },
    });

    // resolve its identifier
    const context = userContext(users.alice, scope, { environment: objects.environment });
    expect(await objects.store.resolve(scope, ["COR-1"], {}, context)).toEqual({
        object: { ...issue.typeReference, scope, id },
        view: null,
        path: "/",
        state: {},
    });
});

test("resolve, page and address a space's paths", async () => {
    // serve the addresses beside two apps editing memos, writer's the stronger route and main
    const simulation = testSimulation();
    const world = simulation.environment("apps");
    const writerId = "installation-019f5530-8000-7000-8000-00000000f101";
    const sketchId = "installation-019f5530-8000-7000-8000-00000000f102";
    await using objects = await TestObjectStore.open({
        packages: [addressesPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        simulation,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
        handlerClients: [
            await editorApp(
                "writer",
                writerId,
                { path: "/:memo", search: "view", priority: "default" },
                ["main"],
                world,
            ),
            await editorApp(
                "sketch",
                sketchId,
                { path: "/memos/:memo", search: "view", priority: "option" },
                [],
                world,
            ),
        ],
    });

    // store a tag, a tag and a badge sharing a name, and a memo
    const alice = objects.as(users.alice).client(addressesPackage);
    const scope = objects.scope;
    const urgent = await alice.tag.create({ spaceId: scope, name: "urgent" });
    await alice.tag.create({ spaceId: scope, name: "shared" });
    await alice.badge.create({ spaceId: scope, name: "shared" });
    const packing = await alice.memo.create({ spaceId: scope, text: "Packing list" });

    // resolve each kind of path as alice
    const context = userContext(users.alice, scope, { environment: objects.environment });
    const { store } = objects;
    const at = (id: string, type: ObjectType) => ({ ...type.typeReference, scope, id });
    const writer = principal.installation.reference(scope, writerId);
    const sketch = principal.installation.reference(scope, sketchId);
    const located = (path: [string, ...string[]]) =>
        refusal(store.resolve(scope, path, {}, context));
    expect(
        await Promise.all([
            store.resolve(scope, ["writer"], { tab: "recent" }, context),
            store.resolve(scope, ["writer", "drafts", "today"], {}, context),
            store.resolve(scope, ["urgent"], {}, context),
            store.resolve(scope, [packing.id], {}, context),
        ]),
    ).toEqual([
        { object: writer, view: null, path: "/", state: { tab: "recent" } },
        { object: writer, view: null, path: "/drafts/today", state: {} },
        { object: at(urgent.id, tag), view: null, path: "/", state: {} },
        { object: at(packing.id, memo), view: null, path: "/", state: {} },
    ]);

    // refuse a path naming nothing, a name two types hold, and a path below an object
    expect(
        await Promise.all([located(["nowhere"]), located(["shared"]), located(["urgent", "more"])]),
    ).toEqual([
        [
            "NOT_FOUND",
            "ADDRESS_NOT_FOUND",
            `address 'nowhere' of '${scope}' not found: no installation or object of that name`,
        ],
        [
            "BAD_REQUEST",
            "ADDRESS_INVALID",
            "address 'shared' is invalid: names objects of 'tag, badge', so use a typed identifier",
        ],
        [
            "NOT_FOUND",
            "ADDRESS_NOT_FOUND",
            `address 'urgent/more' of '${scope}' not found: nothing lies below 'urgent'`,
        ],
    ]);

    // open the memo at the strongest route and an app at its main view
    const memoAt = { object: at(packing.id, memo), view: null, path: "/", state: {} };
    const paged = (location: Location) => refusal(store.page(scope, location, context));
    expect(
        await Promise.all([
            store.page(scope, memoAt, context),
            store.page(scope, { ...memoAt, object: writer }, context),
        ]),
    ).toEqual([
        { installation: "writer", path: `/${Identifier.compact(packing.id)}` },
        { installation: "writer", path: "/" },
    ]);

    // refuse a view two apps serve, an app without a main view, and a view an app lacks
    expect(
        await Promise.all([
            paged({ ...memoAt, view: "editor" }),
            paged({ ...memoAt, object: sketch }),
            paged({ ...memoAt, object: writer, view: "board" }),
        ]),
    ).toEqual([
        [
            "BAD_REQUEST",
            "VIEW_INVALID",
            "view 'editor' is invalid: served by installations 'sketch', 'writer'",
        ],
        ["NOT_FOUND", "VIEW_NOT_FOUND", "main view of 'sketch' not found"],
        ["NOT_FOUND", "VIEW_NOT_FOUND", "view 'board' of 'writer' not found"],
    ]);

    // address each location
    const locations: Location[] = [
        { object: at(urgent.id, tag), view: null, path: "/", state: {} },
        memoAt,
        { object: writer, view: null, path: "/drafts/today", state: {} },
        { object: writer, view: "editor", path: "/drafts", state: {} },
    ];
    expect(
        await Promise.all(locations.map((location) => store.address(scope, location, context))),
    ).toEqual([["urgent"], [packing.id], ["writer", "drafts", "today"], ["writer", "drafts"]]);
});

test("run the jobs of each served build's declarations", async () => {
    // hear each word a build declares once a note changes, refusing a broken one and a misnamed one
    const heard: string[] = [];
    const Word = schema.object({ word: schema.string() });
    const kind = new Kind(notesPackage.id, "word", Word, undefined);
    const implementation = defineServer(notesPackage, {
        kinds: [
            {
                kind,
                controllers: (store, description) => {
                    const { word } = Word.parse(description);
                    if (word === "broken") {
                        throw new TypeError(`word '${word}' is invalid`);
                    }
                    const projection = ObjectController.project(store, note, {
                        name: `hear.${word}`,
                        keys: word === "changed" ? "changed" : "all",
                        reads:
                            word === "misnamed" ? [{ table: page.table, fields: ["owner"] }] : [],
                        reconcile: async () => {
                            heard.push(word);
                        },
                    });

                    return { controllers: [], projections: [projection] };
                },
            },
        ],
    });

    // serve three packages, each declaring a word
    const simulation = testSimulation();
    const { crypto } = simulation.environment("build");
    const serve = async (
        served: ReturnType<typeof defineServer>,
        word: string,
    ): Promise<PackageSource> => ({
        kind: "builtin",
        implementation: served,
        build: await MemoryBuild.of(
            PackageVersion.of(served.package),
            [
                ...ObjectPackage.declarations(served.package),
                { ...kind.identity, name: "word", description: { word } },
            ],
            crypto,
        ),
        dependencies: async () => [],
    });
    const notes = await serve(implementation, "notes");
    const listed = await serve(defineServer(pagesPackage, {}), "pages");
    const broken = await serve(defineServer(closingPackage, {}), "broken");
    const misnamed = await serve(defineServer(labelsPackage, {}), "misnamed");
    await using fixture = await TestObjectStore.open({
        packages: [notes, listed, broken, misnamed],
        simulation,
        scope: space.reference(Scope.universe.id, spaceId),
    });
    const alice = ObjectCollection.http(
        notesPackage,
        fixture.as(users.alice).endpoint(notesPackage),
        fixture.environment,
    );
    const hear = async (title: string) => {
        await simulation.idle();
        heard.length = 0;
        await alice.note.create({ spaceId, title });
        await simulation.idle();

        return [...new Set(heard)].toSorted();
    };

    // hear the words of the builds that work, reporting the broken one
    const both = await hear("Packing");
    const failures = fixture.telemetry
        .take()
        .map((each) => each.message)
        .toSorted();

    // hear a changed word after a reload, and no word of a package that left
    fixture.apply([await serve(implementation, "changed"), broken]);
    const changed = await hear("Tickets");
    fixture.telemetry.take();

    // position the job that follows changes by its name, past any release of the store
    const positions = await fixture.store.database.log.checkpoints("controller:");
    const named = positions.filter((name) => name.endsWith("/example.note.hear.changed"));
    expect([both, failures, changed, named.length]).toEqual([
        ["notes", "pages"],
        [
            `job 'example.note.hear.misnamed' reads fields 'owner' that table '${page.table[TABLE].sqlName}' does not log`,
            "word 'broken' is invalid",
        ],
        ["changed"],
        1,
    ]);
});

test("run new jobs before the declarations of a build are read", async () => {
    // read declarations only once a job heard the note, after the first serve
    const hearing = Promise.withResolvers<string>();
    let isHeld = false;
    const kind = {
        read: async () => {
            await (isHeld ? hearing.promise : undefined);

            return [];
        },
    };
    const notes = await testBuiltin(
        defineServer(notesPackage, {
            kinds: [{ kind, controllers: () => ({ controllers: [], projections: [] }) }],
        }),
    );
    const simulation = testSimulation();
    await using fixture = await TestObjectStore.open({
        packages: [notes],
        tables: page.tables,
        simulation,
        scope: space.reference(Scope.universe.id, spaceId),
    });
    const alice = ObjectCollection.http(
        notesPackage,
        fixture.as(users.alice).endpoint(notesPackage),
        fixture.environment,
    );
    const packing = await alice.note.create({ spaceId, title: "Packing" });
    await simulation.idle();

    // serve pages too, with a job over the notes
    const listening = page.implement({
        controllers: [
            {
                name: "listen",
                by: ["id"],
                for: { table: note.table, column: "id" },
                reconcile: async ({ key }) => {
                    hearing.resolve(key);
                },
            },
        ],
    });
    isHeld = true;
    const added = await testBuiltin(defineServer(pagesPackage, { types: [listening] }));
    fixture.apply([notes, added]);
    await simulation.idle();
    expect(await hearing.promise).toBe(packing.id);
});

/** Slips a person signs, whose package alone may stamp them. */
const slip = defineObject(
    {
        name: "slip",
        plural: "slips",
        title: t`${plural(argument("count"), { one: "slip", other: "slips" })}`,
        scope: space,
        fields: { title: field.string() },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        stamp: method.mutation({
            title: t.context("action")`Stamp`,
            permission: "write",
            visibility: "package",
        }),
        sign: method.mutation({
            title: t.context("action")`Sign`,
            permission: "read",
            prepared: schema.string(),
            isPredicted: false,
        }),
    }),
);

test("call the package's own methods for a person while preparing, within their access", async () => {
    // stamp a slip for the person who signs it, before the transaction
    const slips = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), slip],
    });
    await using objects = await TestObjectStore.open({
        packages: [
            defineServer(slips, {
                objects: {
                    slip: {
                        methods: {
                            stamp: (call) =>
                                call.update({ title: `${call.target.title}, stamped` }),
                            sign: {
                                prepare: async (call) => {
                                    const stamp = slip.call("stamp", slip.target(call.target));
                                    const [stamped] = await call.mutate(call.caller, [stamp]);

                                    return stamped.title;
                                },
                                handle: async (call) => call.target,
                            },
                        },
                    },
                },
            }),
        ],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000410"),
        visibility: "private",
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(slips).slip;
    const target = { spaceId: objects.scope };
    const { id } = await alice.create({ ...target, title: "Lease" });

    // let bob read it, and sign it as each person
    await new TestAccess(objects.database, objects.environment).relate({
        id: Identifier.create("relationship", objects.environment),
        object: slip.reference(objects.scope, id),
        role: Role.VIEWER.id,
        subject: principal.user.reference(Scope.universe.id, users.bob),
        createdAt: 0,
        expiresAt: null,
    });
    const bob = objects.as(users.bob).client(slips).slip;
    const denied = await refusal(bob.sign({ ...target, id }));
    const signed = await alice.sign({ ...target, id });
    expect({ denied: denied.slice(0, 2), signed: signed.title }).toEqual({
        denied: ["FORBIDDEN", "PERMISSION_DENIED"],
        signed: "Lease, stamped",
    });
});

test("report an invalid query of a handler", async () => {
    // sign a slip over a condition on a field that no slip has
    const where = { title: "Lease", signer: "Ada" };
    const slips = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), slip],
    });
    await using objects = await TestObjectStore.open({
        packages: [
            defineServer(slips, {
                objects: {
                    slip: {
                        methods: {
                            sign: {
                                prepare: async () => "signed",
                                handle: async (call) => {
                                    await call.read(slip).findMany({ where });

                                    return call.target;
                                },
                            },
                            stamp: (call) => call.update({ title: "Stamped" }),
                        },
                    },
                },
            }),
        ],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000410"),
        visibility: "private",
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(slips).slip;
    const target = { spaceId: objects.scope };
    const { id } = await alice.create({ ...target, title: "Lease" });

    // sign it, and list slips by the same field
    const broken = await refusal(alice.sign({ ...target, id }));
    const invalid = await refusal(alice.findMany({ scope: objects.scope, where }));
    const reported = worldTelemetry(objects.environment)
        .take()
        .map((each) => each.message);

    // expect a fault for the handler's query alone
    const message = "condition is invalid: missing field 'signer'";
    expect({ broken, invalid, reported }).toEqual({
        broken: ["INTERNAL_SERVER_ERROR", "INTERNAL_SERVER_ERROR", "internal server error"],
        invalid: ["BAD_REQUEST", "QUERY_INVALID", message],
        reported: [`method 'slip.sign' is broken: ${message}`],
    });
});

test("acquire a lease after a takeover", async () => {
    // open a migrated store database and acquire a lease, lock, and caller as machine-1
    const simulation = testSimulation();
    const environment = simulation.environment("host");
    const machineOne = "machine-01996ab0-0000-7000-8000-000000000001";
    const machineTwo = "machine-01996ab0-0000-7000-8000-000000000002";
    const now = environment.clock.now();
    const storage = await TestDatabase.create(
        defineDatabase({ name: "store", tables: [...SYSTEM_TABLES, card.table] }),
        { environment, isMigrated: true, scope: spaceId },
    );
    onTestFinished(() => storage.close());
    const store = new ObjectStore({
        chain: async () => undefined,
        environment,
        principal: spacePrincipal(spaceId),
        servers: serversOf([card]),
        callKey: testCallKey,
        events: await testEvents(storage.database, environment),
        origin: { package: card.package },
        partitions: [spaceId],
    });

    const firstAcquire = await Lease.acquire(storage.database, {
        name: "controller",
        key: spaceId,
        holder: machineOne,
        duration: LEASE_MILLISECONDS,
        now,
    });
    await storage.database.transaction(async (transaction) => {
        await transaction.insert(lock).values({
            name: "controller",
            instance: spaceId,
            holder: machineOne,
        });
        await transaction.insert(replicaCaller).values({
            scope: Scope.universe.id,
            caller: Caller.schema.parse(
                Caller.of(principal.machine.reference(Scope.universe.id, machineOne)),
            ),
        });
    });

    // machine-2 is blocked while machine-1's lease is present, then acquires immediately after forgetMachine
    const blocked = await Lease.acquire(storage.database, {
        name: "controller",
        key: spaceId,
        holder: machineTwo,
        duration: LEASE_MILLISECONDS,
        now,
    });
    await store.forgetMachine();
    const secondAcquire = await Lease.acquire(storage.database, {
        name: "controller",
        key: spaceId,
        holder: machineTwo,
        duration: LEASE_MILLISECONDS,
        now,
    });
    const remainingLocks = await storage.database.select().from(lock);
    const remainingCallers = await storage.database.select().from(replicaCaller);

    expect({
        firstKind: firstAcquire.kind,
        blockedKind: blocked.kind,
        secondKind: secondAcquire.kind,
        remainingLocks: remainingLocks.length,
        remainingCallers: remainingCallers.length,
    }).toEqual({
        firstKind: "acquired",
        blockedKind: "busy",
        secondKind: "acquired",
        remainingLocks: 0,
        remainingCallers: 0,
    });
});
