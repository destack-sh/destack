import { ObjectStorePath } from "../declare/store.ts";
import { testSimulation } from "../test/index.ts";
import { principal } from "@destack/access";
import { PackageId, PackageVersion } from "@destack/package";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { schema } from "@destack/schema";
import { health } from "../health/index.ts";
import { Health } from "./health.ts";
import { serveHealth } from "./health.ts";
import { createClient } from "../client/index.ts";
import { eventIterator, Procedure } from "../procedure/index.ts";
import { implement, Server, type ServerOptions } from "./index.ts";
import { authenticateUser, fixturePackage, hosting, authenticateByName } from "../test/fixture.ts";
import { Observable } from "../client/observable.ts";
import { CallError } from "../error/index.ts";
import type { RequestContext } from "./context.ts";
import { Bookmark, BOOKMARK_HEADER } from "../procedure/bookmark.ts";
import { Watermark } from "@destack/sync";

/** The authentication lifetime of the lapsing callers, which the scenarios' clock moves past. */
const LAPSE_MILLISECONDS = 200;

/** Read a call's outcome: "accepted", or its failure's code, reason and message. */
function outcomeOf(call: Promise<unknown>): Promise<string> {
    return refusal(call).then((refused) => (refused === "done" ? "accepted" : refused.join(": ")));
}

test("reauthenticate snapshot subscriptions", async () => {
    const world = testSimulation().environment("test");
    // serve a finite snapshot subscription
    let requests = 0;
    const procedures = {
        watch: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "identity",
            permission: { principals: [principal.user, principal.machine, principal.installation] },
            audit: false,
        })
            .route({ method: "GET", path: "/watch" })
            .output(eventIterator(schema.number())),
    };
    const implementation = implement(procedures)
        .$context<RequestContext>()
        .use(({ next }) => next({ context: { application: "snapshot" } }));
    const server = Server.start({
        environment: world,
        ...hosting,
        health: new Health("snapshot", world.telemetry),
        drainTimeout: 1000,
        authenticate: async (request) => {
            requests++;
            if (requests === 3) {
                throw CallError.http("UNAUTHORIZED", {
                    message: "authentication required: bearer credential does not verify",
                });
            }

            return authenticateByName(world.clock)(request);
        },
        router: implementation.router({
            watch: implementation.watch.handler(async function* ({ context }) {
                expect(context.caller().subject?.id).toBe("alice");
                expect(context.caller().subject?.id).toBe("alice");
                expect(context.application).toBe("snapshot");
                yield requests;
            }),
        }),
    });
    const controller = new AbortController();
    try {
        const client = createClient(
            { router: procedures },
            {
                url: "https://test.local",
                headers: { authorization: "alice" },
                fetch: (request) => server.fetch(request),
            },
            world,
        );
        const stream = Observable.observe(
            (signal) => client.watch(undefined, { signal }),
            controller.signal,
        );

        // renew subscriptions but not after an authorization failure
        expect(await stream.next()).toEqual({ done: false, value: 1 });
        expect(await stream.next()).toEqual({ done: false, value: 2 });
        expect(await refusal(stream.next())).toEqual([
            "UNAUTHORIZED",
            "UNAUTHORIZED",
            "authentication required: bearer credential does not verify",
        ]);
        expect(requests).toBe(3);
    } finally {
        controller.abort();
        await server.close();
    }
});

test.for([
    {
        name: "complete the run as verified",
        revoked: false,
        outcome: { values: [1, 2], error: undefined },
    },
    {
        name: "refuse the value once revoked",
        revoked: true,
        outcome: { values: [1], error: "FORBIDDEN" },
    },
] as const)(
    "serve a stream past its caller's lapse to its next consistent point: $name",
    async ({ revoked, outcome }) => {
        const world = testSimulation().environment("test");
        // serve a run of two values with the second after the caller's lapse
        const simulation = testSimulation();
        const { clock } = simulation;
        let isRevoked = false;
        const procedures = {
            watch: Procedure.of({
                package: PackageVersion.of(fixturePackage),
                authentication: "identity",
                permission: {
                    principals: [principal.user, principal.machine, principal.installation],
                },
                audit: false,
            })
                .route({ method: "GET", path: "/watch" })
                .output(eventIterator(schema.number())),
        };
        const implementation = implement(procedures).$context<RequestContext>();
        const server = Server.start({
            environment: simulation.environment("server"),
            ...hosting,
            health: new Health("lapse", world.telemetry),
            drainTimeout: 1000,
            authenticate: async () => {
                const alice = authenticateUser("alice", clock.now());

                return {
                    ...alice,
                    credential: {
                        ...alice.credential,
                        expiresAt: clock.now() + LAPSE_MILLISECONDS,
                    },
                };
            },
            authorizeMachine: async () => {
                if (isRevoked) {
                    throw CallError.http("FORBIDDEN", {
                        message:
                            "permission 'node.watch' is forbidden: user 'universe/user-1' cannot watch node 'space-1/node-1'",
                    });
                }
            },
            router: implementation.router({
                watch: implementation.watch.handler(async function* ({ context }) {
                    yield 1;
                    await new Promise((resolve) => {
                        context.signal.addEventListener("abort", resolve, { once: true });
                    });
                    isRevoked = revoked;
                    yield 2;
                }),
            }),
        });

        // read every value until the stream ends
        try {
            const client = createClient(
                { router: procedures },
                {
                    url: "https://test.local",
                    headers: { authorization: "alice" },
                    fetch: (request) => server.fetch(request),
                },
                world,
            );
            const values: number[] = [];
            const error = await (async () => {
                for await (const value of await client.watch()) {
                    // lapse the caller once the first value arrived
                    values.push(value);
                    await simulation.jump(clock.now() + LAPSE_MILLISECONDS);
                }
            })().then(
                () => undefined,
                (failure: CallError<string, unknown>) => failure.code,
            );

            // complete the run as verified
            expect({ values, error }).toEqual(outcome);
        } finally {
            await server.close();
        }
    },
);

test("end a stream once its caller's credential is revoked", async () => {
    // serve a stream that waits for its end
    const simulation = testSimulation();
    const { clock } = simulation;
    const server = simulation.environment("server");
    const revoking = new AbortController();
    const procedures = {
        watch: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "identity",
            permission: { principals: [principal.user] },
            audit: false,
        })
            .route({ method: "GET", path: "/watch" })
            .output(eventIterator(schema.number())),
    };
    const implementation = implement(procedures).$context<RequestContext>();
    await using serving = Server.start({
        environment: server,
        ...hosting,
        health: new Health("revoked", server.telemetry),
        drainTimeout: 1000,
        authenticate: async () => ({
            ...authenticateUser("alice", clock.now()),
            revocation: revoking.signal,
        }),
        authorizeMachine: async () => {},
        router: implementation.router({
            watch: implementation.watch.handler(async function* ({ context }) {
                yield 1;
                await new Promise((resolve) => {
                    context.drain.addEventListener("abort", resolve, { once: true });
                });
            }),
        }),
    });
    const client = createClient(
        { router: procedures },
        { url: "https://test.local", headers: {}, fetch: (request) => serving.fetch(request) },
        server,
    );

    // revoke the credential once the first value arrived, long before it expires
    const values: number[] = [];
    const since = clock.now();
    for await (const value of await client.watch()) {
        values.push(value);
        revoking.abort();
    }

    expect({ values, elapsed: clock.now() - since }).toEqual({ values: [1], elapsed: 0 });
});

test("drain streams before stopping", async () => {
    const world = testSimulation().environment("test");
    // declare health and an open stream
    const release = Promise.withResolvers<void>();
    const readiness = new Health("reader", world.telemetry);
    const procedures = {
        health,
        read: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: false,
        })
            .route({ method: "GET", path: "/read" })
            .output(eventIterator(schema.string())),
    };

    // block the response until released
    const implementation = implement(procedures);
    const router = implementation.router({
        health: serveHealth(readiness),
        read: implementation.read.handler(async function* () {
            yield "first";
            await release.promise;
            yield "last";
        }),
    });

    for (const callback of ["authenticate", "authorizeMachine"] as const) {
        const missing: ServerOptions = {
            environment: world,
            ...hosting,
            authenticate: authenticateByName(world.clock),
            router,
            health: readiness,
            drainTimeout: 1000,
        };
        Reflect.deleteProperty(missing, callback);
        expect(() => Server.start(missing)).toThrow(
            `'${callback}' must be configured before starting a server`,
        );
    }
    const server = Server.start({
        environment: world,
        ...hosting,
        authenticate: authenticateByName(world.clock),
        router,
        health: readiness,
        fetch: async (request, context) => {
            const path = new URL(request.url).pathname;
            if (path === "/auth/redirect") {
                return Response.redirect("https://identity.local/sign-in", 303);
            } else if (path === "/auth/keys") {
                return Response.json({ keys: [] });
            } else if (path === "/auth/caller") {
                return Response.json({ subject: context.caller().subject?.id ?? null });
            } else {
                return undefined;
            }
        },
        responseHeaders: { "Cache-Control": "no-store" },
        drainTimeout: 1000,
    });

    // serve a public protocol endpoint
    const keys = await server.fetch(new Request("https://test.local/auth/keys"));
    expect([keys.status, keys.headers.get("Cache-Control"), await keys.json()]).toEqual([
        200,
        "no-store",
        { keys: [] },
    ]);

    // give the protocol the authenticated caller and its credential failure
    const caller = async (headers: Record<string, string>) => {
        const response = await server.fetch(
            new Request("https://test.local/auth/caller", { headers }),
        );

        const body: unknown = await response.json();

        return [response.status, body];
    };
    expect([await caller({ authorization: "alice" }), (await caller({}))[0]]).toEqual([
        [200, { subject: "alice" }],
        401,
    ]);

    // record the redirect status and location
    const redirect = await server.fetch(new Request("https://test.local/auth/redirect"));
    expect([
        redirect.status,
        redirect.headers.get("Location"),
        redirect.headers.get("Cache-Control"),
    ]).toEqual([303, "https://identity.local/sign-in", "no-store"]);

    // start a stream before shutdown
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            headers: { authorization: "alice" },
            fetch: (request) => server.fetch(request),
        },
        world,
    );
    const stream = await client.read();
    expect(await stream.next()).toEqual({ done: false, value: "first" });

    // watch health
    const healthStream = await client.health.watch();
    expect(await healthStream.next()).toEqual({
        done: false,
        value: {
            name: "reader",
            status: "up",
            reason: "the server serves without a readiness wait",
        },
    });

    // end health subscriptions on drain
    const closing = server.close();
    expect(await healthStream.next()).toEqual({
        done: false,
        value: { name: "reader", status: "draining", reason: "the server drains its requests" },
    });
    expect(await healthStream.next()).toEqual({ done: true, value: undefined });

    // refuse new work while the stream stays open
    expect(server.close()).toBe(closing);
    expect((await server.fetch(new Request("https://test.local/readyz"))).status).toBe(503);
    expect((await server.fetch(new Request("https://test.local/livez"))).status).toBe(200);
    expect((await server.fetch(new Request("https://test.local/read"))).status).toBe(503);
    expect((await server.fetch(new Request("https://test.local/auth/keys"))).status).toBe(503);
    expect(server.health.status).toBe("draining");

    // finish the response before stopping
    release.resolve();
    expect(await stream.next()).toEqual({ done: false, value: "last" });
    expect(await stream.next()).toEqual({ done: true, value: undefined });
    await closing;
    expect(server.health.check()).toEqual({
        name: "reader",
        status: "stopped",
        reason: "the server drained and stopped",
    });
});

test("end streams on drain", async () => {
    const world = testSimulation().environment("test");
    // declare a stream that yields until its context signal aborts
    const procedures = {
        follow: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: false,
        })
            .route({ method: "GET", path: "/follow" })
            .output(eventIterator(schema.string())),
    };
    const implementation = implement(procedures).$context<RequestContext>();
    const router = implementation.router({
        follow: implementation.follow.handler(async function* ({ context }) {
            yield "first";
            await new Promise((resolve) => {
                context.signal.addEventListener("abort", resolve, { once: true });
            });
            yield "last";
        }),
    });
    const server = Server.start({
        environment: world,
        ...hosting,
        authenticate: authenticateByName(world.clock),
        router,
        health: new Health("follower", world.telemetry),
        drainTimeout: 5000,
    });

    // open the stream, then drain the server
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            headers: { authorization: "alice" },
            fetch: (request) => server.fetch(request),
        },
        world,
    );
    const stream = await client.follow();
    const first = await stream.next();
    const closing = server.close();

    // end the stream with its last value and stop
    expect([first, await stream.next(), await stream.next()]).toEqual([
        { done: false, value: "first" },
        { done: false, value: "last" },
        { done: true, value: undefined },
    ]);
    await closing;
    expect(server.health.status).toBe("stopped");
});

test("end request signals", async () => {
    const world = testSimulation().environment("test");
    // record the context of a call that answers at once
    let seen: RequestContext | undefined;
    const procedures = {
        get: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: false,
        })
            .route({ method: "GET", path: "/answer" })
            .output(schema.string()),
    };
    const implementation = implement(procedures).$context<RequestContext>();
    const router = implementation.router({
        get: implementation.get.handler(({ context }) => {
            seen = context;

            return "answered";
        }),
    });
    const server = Server.start({
        environment: world,
        ...hosting,
        authenticate: authenticateByName(world.clock),
        router,
        health: new Health("answerer", world.telemetry),
        drainTimeout: 5000,
    });
    onTestFinished(() => server.close());

    // call it in process, where the request's signal never ends
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            headers: { authorization: "alice" },
            fetch: (request) => server.fetch(request),
        },
        world,
    );
    const answer = await client.get();

    // end the context's signal, and the waits bound to it, with the answer
    expect([answer, seen?.signal.aborted]).toEqual(["answered", true]);
});

test("serialize authentication failures", async () => {
    // run in a world of its own, moving its time while the drain waits
    await using simulation = testSimulation();
    const world = simulation.environment("test");

    // leave a request open past the drain deadline
    const waiting = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const procedures = {
        get: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: false,
        })
            .route({ method: "GET", path: "/work" })
            .output(schema.string()),
    };

    // block the handler until cancellation
    const implementation = implement(procedures);
    const router = implementation.router({
        get: implementation.get.handler(async ({ signal }) => {
            entered.resolve();
            await waiting.promise;
            signal?.throwIfAborted();

            return "complete";
        }),
    });

    // observe stopping
    let isStopped = false;
    const server = Server.start({
        environment: world,
        ...hosting,
        authenticate: authenticateByName(world.clock),
        router,
        health: new Health("work", world.telemetry),
        drainTimeout: 5,
    });
    void server.stopped.then(() => {
        isStopped = true;
    });

    // reject unauthenticated requests
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: (request) => server.fetch(request),
        },
        world,
    );
    await expect(client.get()).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });

    // release requests that fail before dispatch
    const consumed = new Request("https://test.local/work", { method: "POST", body: "used" });
    await consumed.text();
    const failure = await server.fetch(consumed);
    expect(failure.status).toBe(500);
    await failure.arrayBuffer();

    // accept an authenticated request
    const authorized = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            headers: { authorization: "alice" },
            fetch: (request) => server.fetch(request),
        },
        world,
    );

    // record the drain timeout cause
    const pending = simulation.wait(authorized.get());
    const rejected = expect(pending).rejects.toMatchObject({
        message: "Cannot parse response body, please check the response body and content-type.",
        cause: {
            name: "TimeoutError",
            message: "server drain deadline exceeded with requests open: GET test.local/work",
        },
    });

    // retain resources until cancellation is acknowledged
    await entered.promise;
    try {
        await expect(simulation.wait(server.close())).rejects.toMatchObject({
            name: "TimeoutError",
        });
        expect(isStopped).toBe(false);
        expect(server.health.status).toBe("draining");
    } finally {
        waiting.resolve();
    }

    // finish cleanup
    await rejected;
    await simulation.wait(server.stopped);
    expect(isStopped).toBe(true);
    expect(server.health.status).toBe("stopped");
});

test("return observed watermarks", async () => {
    const world = testSimulation().environment("test");
    // observe write watermarks and require read watermarks
    const procedures = {
        write: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "identity",
            permission: { principals: [principal.user, principal.machine, principal.installation] },
            audit: false,
        })
            .route({ method: "POST", path: "/write" })
            .output(schema.object({})),
        read: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "identity",
            permission: { principals: [principal.user, principal.machine, principal.installation] },
            audit: false,
        })
            .route({ method: "GET", path: "/read" })
            .output(schema.array(Watermark)),
    };
    const implementation = implement(procedures).$context<RequestContext>();
    const server = Server.start({
        environment: world,
        ...hosting,
        authenticate: authenticateByName(world.clock),
        health: new Health("bookmark", world.telemetry),
        drainTimeout: 1000,
        router: implementation.router({
            write: implementation.write.handler(({ context }) => {
                context.observed.observe({
                    scope: "space-1",
                    log: "log-1",
                    epoch: "epoch-1",
                    sequence: 7,
                });
                context.observed.observe({
                    scope: "space-1",
                    log: "log-1",
                    epoch: "epoch-1",
                    sequence: 5,
                });

                return {};
            }),
            read: implementation.read.handler(({ context }) => [...context.bookmark.watermarks]),
        }),
    });
    try {
        const bookmark = new Bookmark();
        const client = createClient(
            { router: procedures },
            {
                url: "https://test.local",
                headers: { authorization: "alice" },
                fetch: (request) => server.fetch(request),
                bookmark,
            },
            world,
        );
        expect(await client.read()).toEqual([]);
        await client.write();
        expect(bookmark.watermarks).toEqual([
            { scope: "space-1", log: "log-1", epoch: "epoch-1", sequence: 7 },
        ]);
        expect(await client.read()).toEqual([
            { scope: "space-1", log: "log-1", epoch: "epoch-1", sequence: 7 },
        ]);
    } finally {
        await server.close();
    }
});

test("require credential watermarks", async () => {
    const world = testSimulation().environment("test");
    // authenticate callers whose credentials include the position their grant was written at
    const granted = { scope: "universe", log: "log-1", epoch: "epoch-1", sequence: 3 };
    const procedures = {
        read: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "identity",
            permission: { principals: [principal.user] },
            audit: false,
        })
            .route({ method: "GET", path: "/read" })
            .output(schema.array(Watermark)),
    };
    const implementation = implement(procedures).$context<RequestContext>();
    const server = Server.start({
        environment: world,
        ...hosting,
        authenticate: async (request: Request) => {
            const authentication = await authenticateByName(world.clock)(request);

            return {
                ...authentication,
                credential: { ...authentication.credential, watermarks: [granted] },
            };
        },
        health: new Health("bookmark", world.telemetry),
        drainTimeout: 1000,
        router: implementation.router({
            read: implementation.read.handler(({ context }) => [...context.bookmark.watermarks]),
        }),
    });
    try {
        // read the watermarks a request requires, with and without a separate bookmark
        const read = (header?: string) =>
            createClient(
                { router: procedures },
                {
                    url: "https://test.local",
                    headers: {
                        authorization: "alice",
                        ...(header === undefined ? {} : { [BOOKMARK_HEADER]: header }),
                    },
                    fetch: (request) => server.fetch(request),
                },
                world,
            ).read();
        const local = { scope: "space-1", log: "log-1", epoch: "epoch-1", sequence: 7 };
        expect([await read(), await read(JSON.stringify([local]))]).toEqual([
            [granted],
            [local, granted],
        ]);
    } finally {
        await server.close();
    }
});

test.for(["before the call", "during the call", "between events"] as const)(
    "end a server stream once its caller aborts %s",
    async (moment) => {
        // count the running generators, in a world of their own
        let running = 0;
        const simulation = testSimulation();
        const world = simulation.environment("server");
        const procedures = {
            follow: Procedure.of({
                package: PackageVersion.of(fixturePackage),
                authentication: "identity",
                permission: {
                    principals: [principal.user, principal.machine, principal.installation],
                },
                audit: false,
            })
                .route({ method: "GET", path: "/follow" })
                .output(eventIterator(schema.number())),
        };
        const implementation = implement(procedures).$context<RequestContext>();
        const server = Server.start({
            environment: world,
            ...hosting,
            authenticate: authenticateByName(world.clock),
            health: new Health("follow", world.telemetry),
            drainTimeout: 1000,
            router: implementation.router({
                follow: implementation.follow.handler(async function* ({ context }) {
                    running += 1;
                    try {
                        yield 1;
                        await new Promise<void>((resolve) => {
                            context.signal.addEventListener("abort", () => resolve(), {
                                once: true,
                            });
                            if (context.signal.aborted) {
                                resolve();
                            }
                        });
                    } finally {
                        running -= 1;
                    }
                }),
            }),
        });

        // abort the call at the moment under test
        const client = createClient(
            { router: procedures },
            {
                url: "https://test.local",
                headers: { authorization: "alice" },
                fetch: (request) => server.fetch(request),
            },
            world,
        );
        const controller = new AbortController();
        if (moment === "before the call") {
            controller.abort();
        }
        const calling = client.follow(undefined, { signal: controller.signal });
        if (moment === "during the call") {
            controller.abort();
        }
        const read = async () => {
            const events = await calling;
            await events.next();
            await collectGarbage();
            if (moment === "between events") {
                controller.abort();
            }

            return await events.next();
        };
        const outcome = await read().then(
            () => "read",
            () => "aborted",
        );

        // end every generator before the drain timeout
        const started = world.clock.now();
        await server.close();
        expect([outcome, running, world.clock.now() - started < 1000]).toEqual([
            "aborted",
            0,
            true,
        ]);
    },
);

/** Collect garbage until weakly referenced objects are gone. */
async function collectGarbage(): Promise<void> {
    // require the runtime's collector
    const collect = globalThis.gc;
    if (collect === undefined) {
        throw new TypeError("collecting garbage needs the runtime's gc");
    }

    // collect a few rounds
    for (let round = 0; round < 3; round++) {
        collect();
        await new Promise((resolve) => {
            setImmediate(resolve);
        });
    }
}

test("classify invalid input and output", async () => {
    const world = testSimulation().environment("test");
    // serve a procedure whose handler breaks its output schema
    const routes = {
        echo: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: false,
        })
            .route({ method: "POST", path: "/echo" })
            .input(schema.object({ text: schema.string().min(3) }))
            .output(schema.object({ text: schema.string().min(3) })),
    };
    const implementation = implement(routes);
    await using server = Server.start({
        environment: world,
        ...hosting,
        authenticate: authenticateByName(world.clock),
        health: new Health("echo", world.telemetry),
        drainTimeout: 1000,
        router: implementation.router({
            echo: implementation.echo.handler(() => ({ text: "no" })),
        }),
    });
    const client = createClient(
        { router: routes },
        {
            url: "https://test.local",
            headers: { authorization: "alice" },
            fetch: (request) => server.fetch(request),
        },
        world,
    );

    expect([
        await outcomeOf(client.echo({ text: "hello" })),
        await outcomeOf(client.echo({ text: "hi" })),
    ]).toEqual([
        "INTERNAL_SERVER_ERROR: INTERNAL_SERVER_ERROR: internal server error",
        "BAD_REQUEST: INPUT_INVALID: invalid input: text: too small: expected string to have >=3 characters",
    ]);
});

test("delay requests while starting", async () => {
    // run in a world of its own, moving its time by hand
    await using simulation = testSimulation();
    const world = simulation.environment("test");

    // serve a procedure behind a readiness the test opens
    const routes = {
        echo: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: false,
        })
            .route({ method: "POST", path: "/echo" })
            .input(schema.object({ text: schema.string() }))
            .output(schema.object({ text: schema.string() })),
    };
    const implementation = implement(routes);
    const opened = Promise.withResolvers<void>();
    const server = Server.start({
        environment: world,
        ...hosting,
        authenticate: authenticateByName(world.clock),
        health: new Health("echo", world.telemetry),
        drainTimeout: 1000,
        ready: () => opened.promise,
        router: implementation.router({
            echo: implementation.echo.handler(({ input }) => input),
        }),
    });
    onTestFinished(() => server.close());
    const client = createClient(
        { router: routes },
        {
            url: "https://test.local",
            headers: { authorization: "alice" },
            fetch: (request) => server.fetch(request),
        },
        world,
    );

    // refuse a request still starting once the window passes
    const refused = server.fetch(new Request("https://test.local/echo", { method: "POST" }));
    await simulation.sleep(1000);
    const starting = await refused;

    // delay a call within the window and answer it once the server opens
    const answered = client.echo({ text: "hello" });
    await simulation.sleep(100);
    opened.resolve();

    expect([
        starting.status,
        starting.headers.get("retry-after"),
        await answered,
        server.health.status,
    ]).toEqual([503, "1", { text: "hello" }, "up"]);
});

test("end waits on stop", async () => {
    const world = testSimulation().environment("test");
    // start a server whose readiness waits until its stop aborts it
    const server = Server.start({
        environment: world,
        ...hosting,
        authenticate: authenticateByName(world.clock),
        health: new Health("waiting", world.telemetry),
        drainTimeout: 1000,
        ready: (signal) =>
            new Promise<void>((_resolve, reject) => {
                signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            }),
        router: implement({}).router({}),
    });

    // stop it before it serves
    const ready = refusal(server.ready());
    await server.close();

    expect([await ready, server.health.status]).toEqual([
        [
            "SERVICE_UNAVAILABLE",
            "SERVER_UNAVAILABLE",
            "server 'waiting' is unavailable: stopped: the server drained and stopped",
        ],
        "stopped",
    ]);
});

test("refuse foreign package callers", async () => {
    // serve an audited procedure to a caller with a credential for another package
    const procedures = {
        get: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: "access",
        })
            .route({ method: "GET", path: "/work" })
            .output(schema.string()),
    };
    const implementation = implement(procedures);
    const audited: string[] = [];
    const world = testSimulation().environment("server");
    const alice = authenticateUser("alice", world.clock.now());
    const server = Server.start({
        environment: world,
        ...hosting,
        router: implementation.router({ get: implementation.get.handler(() => "complete") }),
        health: new Health("work", world.telemetry),
        drainTimeout: 5,
        authenticate: async () => ({
            ...alice,
            credential: {
                ...alice.credential,
                audience: PackageId.parse("package-019f7480-0000-7000-8000-0000000000ff"),
            },
        }),
        audit: async (event) => {
            audited.push(event.context.request.authenticationError?.message ?? "verified");
        },
    });
    onTestFinished(() => server.close());

    // answer unauthorized, recording the failed authentication
    const client = createClient(
        { router: procedures },
        { url: "https://test.local", fetch: (request) => server.fetch(request) },
        world,
    );
    expect(await outcomeOf(client.get())).toBe(
        "UNAUTHORIZED: AUDIENCE_UNAUTHENTICATED: authentication required: caller authentication has a different audience or scope",
    );
    expect(audited).toEqual([
        "authentication required: caller authentication has a different audience or scope",
    ]);
});

test("refuse during drain", async () => {
    // serve a store connection whose caller verifies only once released
    const world = testSimulation().environment("test");
    const release = Promise.withResolvers<void>();
    const implementation = implement({ health });
    const server = Server.start({
        environment: world,
        ...hosting,
        health: new Health("connections", world.telemetry),
        drainTimeout: 1000,
        authenticate: async (request) => {
            await release.promise;

            return authenticateByName(world.clock)(request);
        },
        router: implementation.router({
            health: serveHealth(new Health("connections", world.telemetry)),
        }),
    });
    await server.health.waitUp(world.clock.timeout(1000));

    // ask to connect, drain the server meanwhile, then verify the caller
    const upgrade = new Request(`https://test.local${ObjectStorePath.connect}`, {
        headers: { authorization: "alice", upgrade: "websocket", connection: "Upgrade" },
    });
    const connecting = server.fetch(upgrade);
    const closing = server.close();
    release.resolve();

    // answer the connection as draining, the drain ending with it
    const answered = await connecting;
    const body = schema.looseObject({ reason: schema.string(), message: schema.string() });
    const { reason, message } = body.parse(await answered.json());
    await closing;
    expect([answered.status, reason, message, server.health.status]).toEqual([
        503,
        "SERVER_UNAVAILABLE",
        "server 'connections' is unavailable: draining: the server drains its requests",
        "stopped",
    ]);
});
