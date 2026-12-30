import { testSimulation, testEvents } from "../test/index.ts";
import { ObjectStore } from "../server/store.ts";
import { AccessContext, Caller } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { PackageVersion } from "@destack/package";
import {
    replica,
    replicaPosition,
    ReplicaSet,
    replicaSubscription,
    RequestId,
    Scope,
    SyncError,
    type Publisher,
} from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { present, schema } from "@destack/schema";
import { Failure } from "@destack/error";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { type ObjectQueryInput, Shape } from "../index.ts";
import { defineServer } from "../server/index.ts";
import { page, pageDatabase, pagesPackage } from "../../tests/fixture/page.ts";
import { openSpace, spacePrincipal } from "../test/space.ts";
import { testLocal } from "../test/server.ts";

/** The space with the pages. */
const spaceId = schema.identifier("space").parse(`space-01996ab0-0000-7000-8000-00000000a005`);

/** Follow the universe's pages titled Plan. */
const plans = {
    scope: Scope.universe.id,
    queries: [page.query({ where: { title: "Plan" } })],
};

/** Follow the pages of each icon the space's pages show. */
const icons = Shape.per(page, {
    parameters: async () => undefined,
    shape: async (row) =>
        row.icon === null
            ? undefined
            : { scope: row.scope, queries: [page.query({ where: { icon: row.icon } })] },
});

test("refuse a final failure", async () => {
    // mark a follow as failed
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create(pageDatabase, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const name = Shape.replicaName(
        Shape.typeOf(present(plans.queries[0], "the query"), [page]).publication,
    );
    const fail = (error: Error) =>
        new ReplicaSet(database).fail({ name, scope: plans.scope }, Failure.of(error));

    // expect no refusal of an outage or a fault
    fail(SyncError.of("CONNECTION_UNAVAILABLE", "connection is unavailable: lost"));
    const lost = await Shape.isReady(database, plans, [page]);
    fail(new TypeError("table 'page' not found"));
    const broken = await Shape.isReady(database, plans, [page]);

    // refuse a final failure, also during a wait
    const waiting = refusal(Shape.ready(database, plans, [page], new AbortController().signal));
    fail(SyncError.of("SCOPE_NOT_FOUND", "scope not found"));
    const read = refusal(Shape.isReady(database, plans, [page]));
    const refused = ["NOT_FOUND", "SCOPE_NOT_FOUND", "scope not found"];
    expect({ lost, broken, read: await read, waited: await waiting }).toEqual({
        lost: false,
        broken: false,
        read: refused,
        waited: refused,
    });
});

test("read a shape's own queries alone", async () => {
    // store a replica with a followed query, a refused one and an unreadable one
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create(pageDatabase, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const { scope } = plans;
    const followed = page.query({ where: { title: "Plan" } });
    const refused = page.query({ where: { title: "Draft" } });
    const unreadable = page.query({ where: { title: "Broken" } });
    const denied = SyncError.of("SCOPE_NOT_FOUND", "scope not found");
    const name = Shape.replicaName(Shape.typeOf(followed, [page]).publication);
    await database.transaction(async (transaction) => {
        await transaction.insert(replica).values({ name, scope, tables: [] });
        await transaction
            .insert(replicaPosition)
            .values({ name, scope, log: "log", epoch: "epoch", sequence: 1 });
        await transaction.insert(replicaSubscription).values({
            name,
            scope,
            publication: "durable",
            target: spaceId,
            audience: "contained",
            parameters: {
                queries: schema.json().parse({
                    [Shape.named(followed)]: followed,
                    [Shape.named(unreadable)]: "none",
                }),
                refusals: { [Shape.named(refused)]: Failure.of(denied) },
            },
        });
    });

    // expect the followed one ready, the refused one refused and the other missing
    const isReady = (query: ObjectQueryInput) =>
        Shape.isReady(database, { scope, queries: [query] }, [page]);
    expect({
        followed: await isReady(followed),
        refused: await refusal(isReady(refused)),
        both: await refusal(
            Shape.isReady(database, { scope, queries: [followed, refused] }, [page]),
        ),
        absent: await isReady(page.query({ where: { title: "Other" } })),
    }).toEqual({
        followed: true,
        refused: ["NOT_FOUND", "SCOPE_NOT_FOUND", "scope not found"],
        both: ["NOT_FOUND", "SCOPE_NOT_FOUND", "scope not found"],
        absent: false,
    });
    await expect(isReady(unreadable)).rejects.toThrow(
        new TypeError(`query '${Shape.named(unreadable)}' is invalid: no object`),
    );
});

test("subscribe fixed and row shapes", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    // compose the pages with the follows over the space's database, with each scope's publisher
    const storage = await TestDatabase.create(pageDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const publishers = new Map<string, Publisher>();
    const store = new ObjectStore({
        servers: [testLocal(defineServer(pagesPackage, { shapes: [plans, icons] }))],
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        origin: { package: PackageVersion.of(pagesPackage) },
        principal: spacePrincipal(spaceId),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        publisher: (scope) => {
            // use one publisher per scope
            const publisher = publishers.get(scope) ?? {
                request: async () => {},
                stream: () => (async function* () {})(),
            };
            publishers.set(scope, publisher);

            return publisher;
        },
    });
    const subscriber = present(store.subscriber, "the store's subscriber");

    // create a page with an icon, list the subscriptions, then add a page of another icon
    const create = (title: string, icon: string | null) =>
        store.mutate(AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()), {
            id: RequestId.create(world),
            calls: [page.call("create", { spaceId, title, ...(icon === null ? {} : { icon }) })],
        });
    await create("Plan", "📌");
    await create("Notes", null);
    const listed = async () =>
        (await subscriber.subscriptions(storage.database.snapshot())).map(
            ({ subscription, home }) => ({
                name: subscription.name,
                publication: subscription.publication,
                scope: subscription.scope,
                target: subscription.target,
                parameters: subscription.parameters,
                isScopePublisher:
                    present(subscriber.publisher, "the publisher")(home) ===
                    publishers.get(subscription.scope),
            }),
        );
    const first = await listed();
    await simulation.jump(simulation.clock.now() + 1);
    await create("Ideas", "💡");
    const second = await listed();

    // follow each scope's shapes as one replica, naming each query by its digest and type
    const followed = (scope: string, queries: readonly ObjectQueryInput[]) => ({
        name: "durable",
        publication: "durable",
        scope,
        target: spaceId,
        parameters: {
            queries: Object.fromEntries(queries.map((query) => [Shape.named(query), query])),
        },
        isScopePublisher: true,
    });
    const plan = followed(Scope.universe.id, [page.query({ where: { title: "Plan" } })]);
    const icon = (...glyphs: readonly string[]) =>
        followed(
            spaceId,
            glyphs.map((glyph) => page.query({ where: { icon: glyph } })),
        );
    // follow the store's scope chain beside the follows in one replica from the space's publisher, with the grants at the universe
    const chained = [
        {
            name: `chain/${spaceId}`,
            publication: "chain",
            scope: spaceId,
            target: spaceId,
            parameters: {
                scopes: [spaceId, Scope.universe.id],
                local: [page.typeReference],
                replicated: [spaceId, Scope.universe.id].map((scope) => ({ scope, types: [] })),
                via: [],
                between: [],
            },
            isScopePublisher: true,
        },
    ];
    expect({
        first,
        second,
        isWatched: store.watched.includes(page.table),
    }).toEqual({
        first: [...chained, plan, icon("📌")],
        second: [...chained, plan, icon("📌", "💡")],
        isWatched: true,
    });
});
