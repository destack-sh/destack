import { BuildLayer } from "@destack/package/manifest";
import { schema } from "@destack/schema";
import { ResourceContext } from "@destack/resource/context";
import { MemoryBuild } from "@destack/package/test";
import { defineTable, text, Table, TABLE } from "@destack/db";
import { ControlLoop, type Controller, type DatabaseConnection } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { expect, onTestFinished, test } from "@destack/test";
import { defineWorkload, type ServerContext } from "./workload.ts";
import { WorkloadInstance } from "./instance.ts";
import { PackageVersion, Distribution } from "@destack/package";
import { Package } from "../declare/index.ts";
import { hosting, authenticateByName } from "../test/fixture.ts";
import { testCallKey } from "../test/context.ts";
import { Environment, waitAborted } from "@destack/environment";
import { tablesOf } from "../index.ts";
import { testSimulation } from "../test/world.ts";
import { TestRemote } from "../test/publisher.ts";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import { testEvents, serversOf } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";
import { principal } from "@destack/access";
import { subjectContext } from "@destack/object/test";
import { RequestId, Scope } from "@destack/sync";
import type { RequestContext } from "@destack/object/server";
import { notebook, note, notesDatabase } from "../test/note.ts";
import { openSpace, spacePrincipal, space } from "../test/space.ts";
import { spaceId } from "../../tests/fixture/device.ts";
import { ObjectStore } from "../server/store.ts";

/** The first fixture package. */
const first = Package.of(
    PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-00000000a001",
        name: "@destack/first",
        version: "2026.9.0",
    }),
    {},
);
/** The second fixture package. */
const second = Package.of(
    PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-00000000a002",
        name: "@destack/second",
        version: "2026.9.0",
    }),
    {},
);
/** A logged table giving the controllers' database its change log. */
const marker = defineTable(
    "instance_marker",
    { id: text("id").primaryKey(), scope: text("scope").notNull() },
    { log: {} },
);

/** A remote streaming no replicas and taking no writes. */
const remote = TestRemote.of({
    request: async () => {},
    stream: () => {
        throw new Error("the fixture remote streams no replicas");
    },
});

/** Read the fixture installation's server context in a test's world, with its empty build. */
const serverIn = async (world: Environment): Promise<ServerContext> => ({
    installation: schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000002"),
    name: "notes",
    scope: "space-01996ab0-0000-7000-8000-000000000001",
    build: await MemoryBuild.write(new Map(), { role: "app", package: first }, world.crypto),
    environment: world,
    distribution: new Distribution([], new Set()),
    layer: BuildLayer.empty(),
    settings: {},
    capabilities: [],
    resources: new ResourceContext(),
    keys: {
        derive: () => Promise.reject(new Error("the fixture derives no secret")),
        derivePrivateKey: () => Promise.reject(new Error("the fixture derives no private key")),
    },
    fetch: (request) =>
        Promise.reject(new Error(`the fixture sends no request to '${request.url}'`)),
    url: "https://notes--home.test",
    universe: "https://destack.test",
    remote,
    connect: () => remote,
    connectAs: () => {
        throw new TypeError("the fixture acts for no subject");
    },
    at: (address) => ({
        url: address,
        fetch: () => Promise.reject(new Error("the fixture installation cannot call an address")),
    }),
});

test("release resources on early shutdown", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const events: string[] = [];
    await expect(
        WorkloadInstance.start(
            defineWorkload({
                name: "fixture",
                start: (context) => {
                    context.defer(() => {
                        events.push("resources");
                    });
                    context.shutdown();

                    return {
                        packages: [{ package: first, router: {} }],
                    };
                },
            }),
            {
                environment: world,
                callKey: testCallKey,
                resources: hosting.resources,
                server: await serverIn(world),
                serverOptions: (handle) => ({
                    ...hosting,
                    authenticate: authenticateByName(world.clock),
                    package: handle,
                    drainTimeout: 100,
                }),
            },
        ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(events).toEqual(["resources"]);
});

test("drain before shared cleanup", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const events: string[] = [];
    const accepted = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const instance = await WorkloadInstance.start(
        defineWorkload({
            name: "fixture",
            start: async (context) => {
                context.defer(() => {
                    events.push("resources");
                });
                context.signal.addEventListener("abort", () => events.push("shutdown"));

                return {
                    packages: [
                        {
                            package: first,
                            router: {},
                            fetch: async () => {
                                accepted.resolve();
                                await released.promise;

                                return new Response("complete");
                            },
                        },
                        { package: second, router: {} },
                    ],
                };
            },
        }),
        {
            environment: world,
            callKey: testCallKey,
            resources: hosting.resources,
            server: await serverIn(world),
            serverOptions: (handle) => ({
                ...hosting,
                authenticate: authenticateByName(world.clock),
                package: handle,
                drainTimeout: 1000,
            }),
        },
    );

    // dispatch to every package
    const probe = await instance.fetch(second, new Request("https://fixture.test/readyz"));
    expect([probe.status, await probe.text()]).toEqual([200, "ok\n"]);
    const request = instance.fetch(first, new Request("https://fixture.test/work"));
    await accepted.promise;
    const closing = instance.close();
    expect(instance.close()).toBe(closing);
    expect(events).toEqual(["shutdown"]);

    // retain resources until the response is consumed
    released.resolve();
    const response = await request;
    expect(await response.text()).toBe("complete");
    await closing;
    expect(events).toEqual(["shutdown", "resources"]);
});

test("retain resources until cancelled", async () => {
    // run in a world of its own, moving its time while the drain waits
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const accepted = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const events: string[] = [];
    const instance = await WorkloadInstance.start(
        defineWorkload({
            name: "fixture",
            start: async (context) => {
                context.defer(() => {
                    events.push("resources");
                });

                return {
                    packages: [
                        {
                            package: first,
                            router: {},
                            fetch: async (request: Request) => {
                                request.signal.addEventListener("abort", () => cancelled.resolve());
                                accepted.resolve();
                                await released.promise;
                                request.signal.throwIfAborted();

                                return new Response();
                            },
                        },
                    ],
                };
            },
        }),
        {
            environment: world,
            callKey: testCallKey,
            resources: hosting.resources,
            server: await serverIn(world),
            serverOptions: (handle) => ({
                ...hosting,
                authenticate: authenticateByName(world.clock),
                package: handle,
                drainTimeout: 5,
            }),
        },
    );

    // observe failures while the request stays open
    const response = simulation.wait(
        instance.fetch(first, new Request("https://fixture.test/work")),
    );
    const responseFailure = expect(response).rejects.toMatchObject({
        name: "TimeoutError",
        message: "server drain deadline exceeded with requests open: GET fixture.test/work",
    });
    await accepted.promise;
    const closing = simulation.wait(instance.close());
    const closeFailure = expect(closing).rejects.toMatchObject({
        message: "workload shutdown failed",
        errors: [
            {
                name: "TimeoutError",
                message: "server drain deadline exceeded with requests open: GET fixture.test/work",
            },
        ],
    });
    await cancelled.promise;
    expect(events).toEqual([]);

    // release after the handler stops
    released.resolve();
    await Promise.all([responseFailure, closeFailure]);
    expect(events).toEqual(["resources"]);
});

test("reject a package served twice", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const events: string[] = [];
    const implementation = { package: first, router: {} };
    await expect(
        WorkloadInstance.start(
            defineWorkload({
                name: "fixture",
                start: async (context) => {
                    context.defer(() => {
                        events.push("resources");
                    });

                    return { packages: [implementation, implementation] };
                },
            }),
            {
                environment: world,
                callKey: testCallKey,
                resources: hosting.resources,
                server: await serverIn(world),
                serverOptions: (handle) => ({
                    ...hosting,
                    authenticate: authenticateByName(world.clock),
                    package: handle,
                    drainTimeout: 1000,
                }),
            },
        ),
    ).rejects.toThrow(`duplicate workload package: '${first.name}'`);
    expect(events).toEqual(["resources"]);
});

test("pass the server context", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const server = await serverIn(world);

    // start a workload that records its server context
    let received: ServerContext | undefined;
    await using instance = await WorkloadInstance.start(
        defineWorkload({
            name: "fixture",
            start: async (context) => {
                received = context.server;

                return { packages: [] };
            },
        }),
        {
            environment: world,
            callKey: testCallKey,
            resources: hosting.resources,
            server,
            serverOptions: (handle) => ({
                ...hosting,
                authenticate: authenticateByName(world.clock),
                package: handle,
                drainTimeout: 100,
            }),
        },
    );
    expect([instance.packages, received]).toEqual([[], server]);
});

test("reload beside the previous start", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // start a workload serving the first package, then the second after a reload
    const events: string[] = [];
    let starts = 0;
    const instance = await WorkloadInstance.start(
        defineWorkload({
            name: "fixture",
            start: (context) => {
                const start = ++starts;
                context.defer(() => {
                    events.push(`release ${start}`);
                });

                return { packages: [{ package: start === 1 ? first : second, router: {} }] };
            },
        }),
        {
            environment: world,
            callKey: testCallKey,
            resources: hosting.resources,
            server: await serverIn(world),
            serverOptions: (handle) => ({
                ...hosting,
                authenticate: authenticateByName(world.clock),
                package: handle,
                drainTimeout: 100,
            }),
        },
    );
    expect(instance.packages).toEqual([first]);

    // switch to the next start
    await instance.reload();
    expect(instance.packages).toEqual([second]);

    // release the previous start once drained, and the next one at close
    await instance.close();
    expect(events).toEqual(["release 1", "release 2"]);
});

test("fold pending reloads", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // start a workload whose second start waits until released
    let starts = 0;
    const gate = Promise.withResolvers<void>();
    const instance = await WorkloadInstance.start(
        defineWorkload({
            name: "fixture",
            start: async () => {
                starts += 1;
                if (starts === 2) {
                    await gate.promise;
                }

                return { packages: [{ package: first, router: {} }] };
            },
        }),
        {
            environment: world,
            callKey: testCallKey,
            resources: hosting.resources,
            server: await serverIn(world),
            serverOptions: (handle) => ({
                ...hosting,
                authenticate: authenticateByName(world.clock),
                package: handle,
                drainTimeout: 100,
            }),
        },
    );

    // request three reloads while the second start runs, then let it finish
    const running = instance.reload();
    const folded = [instance.reload(), instance.reload(), instance.reload()];
    gate.resolve();
    await Promise.all([running, ...folded]);

    // start once more for the three reloads
    expect(starts).toBe(3);
    await instance.close();
});

test("close during reload", async () => {
    // run in a world of its own, recording which starts run their store
    const world = testSimulation().environment("test");
    const runs: number[] = [];
    let starts = 0;
    const instance = await WorkloadInstance.start(
        defineWorkload({
            name: "fixture",
            start: () => {
                const start = ++starts;

                return {
                    packages: [],
                    store: {
                        run: async (signal) => {
                            runs.push(start);
                            await waitAborted(signal);
                        },
                        idle: async () => {},
                    },
                };
            },
        }),
        {
            environment: world,
            callKey: testCallKey,
            resources: hosting.resources,
            server: await serverIn(world),
            serverOptions: (handle) => ({
                ...hosting,
                authenticate: authenticateByName(world.clock),
                package: handle,
                drainTimeout: 100,
            }),
        },
    );

    // reload and close at once
    const reloading = instance.reload();
    await instance.close();
    await reloading.catch(() => undefined);
    expect(runs).toEqual([1]);
});

test("run one start's controllers", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // record each start's controller running and stopping, over an access database
    const storage = await TestDatabase.create(
        tablesOf({ packages: [], follows: [], tables: [marker] }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await storage.database.transaction(
        async (transaction) =>
            await transaction
                .insert(marker)
                .values(
                    Table.completeRow(marker, Table.values(marker, { id: "key", scope: "space" })),
                ),
    );
    const events: string[] = [];
    const running = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let starts = 0;
    const instance = await WorkloadInstance.start(
        defineWorkload({
            name: "fixture",
            start: () => {
                const start = ++starts;
                const controller: Controller<typeof marker> = {
                    name: "follower",
                    table: marker,
                    when: {},
                    follow: async (_rows, { signal, synced }) => {
                        events.push(`run ${start}`);
                        synced();
                        running[start - 1]?.resolve();
                        await new Promise((resolve) => {
                            signal.addEventListener("abort", resolve, { once: true });
                        });
                        events.push(`stop ${start}`);
                    },
                };

                // run the controller in the start's store loop
                const loop = new ControlLoop(storage.database, [
                    { controllers: [controller], projections: [], cursors: [] },
                ]);

                return {
                    packages: [{ package: first, router: {} }],
                    store: { run: (signal) => loop.run(signal), idle: () => loop.idle() },
                };
            },
        }),
        {
            environment: world,
            callKey: testCallKey,
            resources: hosting.resources,
            server: await serverIn(world),
            serverOptions: (handle) => ({
                ...hosting,
                authenticate: authenticateByName(world.clock),
                package: handle,
                drainTimeout: 100,
            }),
        },
    );

    // reload once the first start's controller runs, then wait for the second one's
    await running[0]?.promise;
    await instance.reload();
    await running[1]?.promise;
    await instance.close();

    // stop the first start's controller before the second start's runs
    expect(events).toEqual(["run 1", "stop 1", "run 2", "stop 2"]);
});

test("follow writes across instances", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve one database from two instances with separate connections
    const storage = await TestDatabase.create(notesDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const east = await serve(world, storage.database);
    const west = await serve(world, await storage.connect(notesDatabase));

    // follow the notebooks on the west instance, snapshot first
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const pages = west.source.relayed(
        {
            ...west.source.queriesPublication.subscription({
                name: "objects",
                scope: spaceId,
                target: spaceId,
                parameters: {
                    queries: { notebooks: notebook.query() },
                },
            }),
            revision: FOLLOWER_REVISION,
        },
        requestContext(controller.signal, world),
    );
    const next = await pages.next();
    if (next.done === true) {
        throw new TypeError("the sync stream ended before its snapshot");
    }
    const snapshot = next.value;

    // write on the east instance and follow on the west
    const created = await east
        .mutate(requestContext(controller.signal, world).access(), {
            id: RequestId.create(world),
            calls: [notebook.call("create", { spaceId, name: "Travel" })],
        })
        .then(([written]) => written);
    let names: unknown[] = [];
    for await (const page of pages) {
        names = page.changes
            .filter((change) => change.table === notebook.table[TABLE].sqlName)
            .map((change) => [change.operation, change.row["id"], change.row["name"]]);
        if (names.length > 0) {
            break;
        }
    }
    expect([snapshot.complete, names]).toEqual([true, [["insert", created.id, "Travel"]]]);
});

/** Serve the notes over one connection as alice. */
async function serve(world: Environment, database: DatabaseConnection) {
    return await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([notebook, note]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: {
            package: notebook.package,
        },
    });
}

/** Build alice's request context in the space, ending with the signal. */
function requestContext(signal: AbortSignal, world: Environment): RequestContext {
    return subjectContext(principal.user.reference("universe", users.alice), spaceId, {
        environment: world,
        signal,
    });
}
