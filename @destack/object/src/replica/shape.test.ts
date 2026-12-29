import { testSimulation, testEvents } from "../test/index.ts";
import { ObjectStore } from "../server/store.ts";
import { AccessContext, Caller } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { PackageVersion } from "@destack/package";
import { ReplicaSet, RequestId, Scope, SyncError, type Publisher } from "@destack/sync";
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
