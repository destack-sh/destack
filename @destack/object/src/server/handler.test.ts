import { PackageVersion } from "@destack/package";
import { AccessError, none, Policy, principal, through } from "@destack/access";
import { DatabaseError, Expression } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { nth, schema } from "@destack/schema";
import { expect, single, test, refusal } from "@destack/test";
import { createClient } from "../client/index.ts";
import { RequestId } from "@destack/sync";
import { CallError } from "../error/index.ts";
import { Health } from "./health.ts";
import { field } from "../field/index.ts";
import { callableProcedures } from "../method/procedure.ts";
import { defineObject } from "../object/object.ts";
import { EDITION_HEADER, Procedure, VERSION_HEADER, eventIterator } from "../procedure/index.ts";
import { fixturePackage } from "../test/fixture.ts";
import { space } from "../test/space.ts";
import { testSimulation } from "../test/world.ts";
import { implement, RequestHandler, type RequestHandlerOptions } from "./handler.ts";
import { FileSystemError } from "@destack/environment";
import { startTelemetry } from "@destack/telemetry/bun";
import { TelemetryMeterProvider } from "@destack/telemetry/sdk";

/** Hide the notes from carol, and refuse everyone else but alice. */
const authorize: NonNullable<
    RequestHandlerOptions<{ caller: string; request: Request }>["authorize"]
> = async ({ request: state, access }) => {
    // conceal the denial from carol
    const denial = CallError.http("FORBIDDEN", {
        message:
            "permission 'node.read' is forbidden: user 'universe/user-1' cannot read node 'space-1/node-1'",
    });
    const { permission } = access;
    const isNotesRead =
        typeof permission === "object" &&
        "name" in permission &&
        permission.packageId === import.meta.destack.package.id &&
        permission.type === "notes" &&
        permission.name === "read";
    if (state.caller === "carol") {
        throw CallError.conceal(denial, "notes", "node-1");
    } else if (state.caller !== "alice" || access.authentication !== "identity" || !isNotesRead) {
        throw denial;
    }
};

/** Wait until a signal aborts. */
function aborted(signal: AbortSignal | undefined): Promise<never> {
    return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
    });
}

/** Read the call count of a histogram point. */
function countOf(value: number | { readonly count: number }): number {
    if (typeof value === "number") {
        throw new TypeError("a call duration point is a histogram");
    }

    return value.count;
}

test("enforce access over HTTP", async () => {
    // run in a world whose telemetry records the calls' spans and metrics
    const simulation = testSimulation();
    const world = simulation.environment("server");

    // declare a protected audited stream
    const notes = new Policy(import.meta.destack.package, {
        name: "notes",
        relations: {},
        permissions: { read: none() },
    });
    const procedures = {
        read: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "identity",
            permission: notes.permission("read"),
            audit: "access",
        })
            .route({ method: "GET", path: "/notes" })
            .output(eventIterator(schema.string())),
    };
    const implementation = implement(procedures);
    let invoked = 0;
    const router = implementation.router({
        read: implementation.read.handler(async function* () {
            invoked++;
            yield "first";
            yield "last";
        }),
    });

    // report the server's health
    const health = new Health("notes", world.telemetry);

    // reject missing enforcement
    expect(
        () =>
            new RequestHandler(router, {
                package: fixturePackage,
                environment: world,
                health,
            }),
    ).toThrow(new TypeError("protected procedures require authorization"));
    expect(
        () =>
            new RequestHandler(router, {
                package: fixturePackage,
                environment: world,
                health,
                authorize,
            }),
    ).toThrow(new TypeError("audited procedures require audit recording"));

    // record audit outcomes
    const records: { caller: string; outcome: string }[] = [];
    const handler = new RequestHandler(router, {
        package: fixturePackage,
        environment: world,
        health,
        authorize,
        audit: async ({ context, outcome }) => {
            records.push({ caller: context.request.caller, outcome });
        },
    });
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const response = await handler.handle(request, {
                    context: { caller: "alice", request },
                });

                return response.matched ? response.response : new Response(null, { status: 404 });
            },
        },
        world,
    );

    // record success after the stream finishes
    const values = [];
    for await (const value of await client.read()) {
        values.push(value);
    }
    expect(values).toEqual(["first", "last"]);
    expect(records).toEqual([{ caller: "alice", outcome: "success" }]);

    // record a denial without running the handler
    const denied = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const response = await handler.handle(request, {
                    context: { caller: "bob", request },
                });

                return response.matched ? response.response : new Response(null, { status: 404 });
            },
        },
        world,
    );
    await expect(denied.read()).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect(invoked).toBe(1);
    expect(records).toEqual([
        { caller: "alice", outcome: "success" },
        { caller: "bob", outcome: "denied" },
    ]);

    // answer a concealed denial as a missing resource
    const bodies: unknown[] = [];
    const concealed = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const response = await handler.handle(request, {
                    context: { caller: "carol", request },
                });
                bodies.push(response.matched ? await response.response.clone().json() : undefined);

                return response.matched ? response.response : new Response(null, { status: 404 });
            },
        },
        world,
    );
    await expect(concealed.read()).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    expect(bodies).toEqual([
        {
            defined: true,
            code: "NOT_FOUND",
            status: 404,
            message: "notes 'node-1' not found",
            reason: "OBJECT_NOT_FOUND",
            domain: "@destack/object",
        },
    ]);
    expect(records.at(-1)).toEqual({ caller: "carol", outcome: "denied" });

    // fail the call when its audit fails at the end
    const unavailable = new RequestHandler(router, {
        package: fixturePackage,
        environment: world,
        health,
        authorize,
        audit: async () => {
            throw CallError.http("SERVICE_UNAVAILABLE", {
                message: "audit storage unavailable",
            });
        },
    });
    const blocked = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const response = await unavailable.handle(request, {
                    context: { caller: "alice", request },
                });

                return response.matched ? response.response : new Response(null, { status: 404 });
            },
        },
        world,
    );
    const drained = (async () => {
        await Array.fromAsync(await blocked.read());
    })();
    await expect(drained).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        status: 503,
        message: "audit storage unavailable",
    });
    expect(invoked).toBe(2);

    // serve probes without authorization
    const probe = new Request("https://test.local/readyz");
    const starting = await handler.handle(probe, { context: { caller: "", request: probe } });
    expect(starting.matched && starting.response.status).toBe(503);
    health.set("up", "the handler is ready");
    const ready = await handler.handle(probe, { context: { caller: "", request: probe } });
    expect(ready.matched && ready.response.status).toBe(200);

    // record call metrics without request values
    const collected = await simulation.telemetry.metrics();
    const calls = collected
        .flatMap((each) => each.scopeMetrics)
        .flatMap((scope) => scope.metrics)
        .map((metric) => ({
            name: metric.descriptor.name,
            calls: metric.dataPoints.map((point) => ({
                attributes: point.attributes,
                count: countOf(point.value),
            })),
        }))
        .toSorted((left, right) => left.name.localeCompare(right.name));
    const outcomes = [
        { attributes: { "rpc.system.name": "orpc", "rpc.method": "read" }, count: 1 },
        {
            attributes: {
                "rpc.system.name": "orpc",
                "rpc.method": "read",
                "error.type": "FORBIDDEN",
            },
            count: 1,
        },
        {
            attributes: {
                "rpc.system.name": "orpc",
                "rpc.method": "read",
                "error.type": "NOT_FOUND",
            },
            count: 1,
        },
        {
            attributes: {
                "rpc.system.name": "orpc",
                "rpc.method": "read",
                "error.type": "SERVICE_UNAVAILABLE",
            },
            count: 1,
        },
    ];
    expect(calls).toEqual([
        { name: "rpc.client.call.duration", calls: outcomes },
        { name: "rpc.server.call.duration", calls: outcomes },
    ]);
    expect(new Set(simulation.telemetry.spans.map((span) => span.spanContext().traceId)).size).toBe(
        4,
    );
});

/** Withhold streamed values after access is revoked. */
test("withhold streamed values after access revocation", async () => {
    const world = testSimulation().environment("test");
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let isAllowed = true;
    let isClosed = false;
    const outcomes: string[] = [];
    const procedures = {
        watch: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "identity",
            permission: { principals: [principal.user, principal.machine, principal.installation] },
            audit: "access",
        })
            .route({ method: "GET", path: "/watch" })
            .output(eventIterator(schema.string())),
    };
    const implementation = implement(procedures);
    const router = implementation.router({
        watch: implementation.watch.handler(async function* () {
            try {
                waiting.resolve();
                await release.promise;
                yield "private";
            } finally {
                isClosed = true;
            }
        }),
    });

    // revoke access during a pending read
    const handler = new RequestHandler(router, {
        package: fixturePackage,
        environment: world,
        health: new Health("watch", world.telemetry),
        authorize: async () => {
            if (!isAllowed) {
                throw CallError.http("FORBIDDEN", {
                    message:
                        "permission 'node.read' is forbidden: user 'universe/user-1' cannot read node 'space-1/node-1'",
                });
            }
        },
        audit: async ({ outcome }) => {
            outcomes.push(outcome);
        },
    });
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const result = await handler.handle(request, { context: { request } });

                return result.matched ? result.response : new Response(null, { status: 404 });
            },
        },
        world,
    );
    const received = (async () => {
        const values: string[] = [];
        for await (const value of await client.watch()) {
            values.push(value);
        }

        return values;
    })();
    const rejected = expect(received).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await waiting.promise;
    isAllowed = false;
    release.resolve();
    await rejected;
    expect(isClosed).toBe(true);
    expect(outcomes).toEqual(["denied"]);
});

test("cancel calls the caller aborts", async () => {
    // wait until the caller aborts
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const waiting = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;
    const outcomes: string[] = [];
    const procedures = {
        wait: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: "access",
        })
            .route({ method: "GET", path: "/wait" })
            .output(schema.string()),
        watch: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: "access",
        })
            .route({ method: "GET", path: "/watch" })
            .output(eventIterator(schema.string())),
    };
    const implementation = implement(procedures);
    const router = implementation.router({
        wait: implementation.wait.handler(async ({ signal }) => {
            waiting[0].resolve();
            await aborted(signal);

            return "never";
        }),
        watch: implementation.watch.handler(async function* ({ signal }) {
            waiting[1].resolve();
            await aborted(signal);
            yield "never";
        }),
    });
    const handler = new RequestHandler(router, {
        package: fixturePackage,
        environment: world,
        health: new Health("watch", world.telemetry),
        audit: async ({ outcome }) => {
            outcomes.push(outcome);
        },
    });
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const result = await handler.handle(request, { context: { request } });

                return result.matched ? result.response : new Response(null, { status: 404 });
            },
        },
        world,
    );

    // abort the call once it waits
    const calling = new AbortController();
    const called = client.wait(undefined, { signal: calling.signal }).catch(() => undefined);
    await nth(waiting, 0).promise;
    calling.abort();
    await called;

    // abort the stream once it waits
    const watching = new AbortController();
    const reading = (async () => {
        for await (const value of await client.watch(undefined, { signal: watching.signal })) {
            return value;
        }

        return undefined;
    })().catch(() => undefined);
    await nth(waiting, 1).promise;
    watching.abort();
    await reading;

    // record both as cancelled, and expect zero captured exceptions
    const captured = simulation.telemetry.logs.filter((record) => record.eventName === "exception");
    expect({ outcomes, captured }).toEqual({ outcomes: ["cancelled", "cancelled"], captured: [] });
});

test("answer by error code", async () => {
    const world = testSimulation().environment("test");
    // throw the SERVICE_UNAVAILABLE code from a handler
    const procedures = {
        read: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: false,
        })
            .route({ method: "GET", path: "/read" })
            .output(schema.string()),
    };
    const implementation = implement(procedures);
    const router = implementation.router({
        read: implementation.read.handler(async () => {
            throw CallError.http("SERVICE_UNAVAILABLE", { message: "the instance is starting" });
        }),
    });
    const handler = new RequestHandler(router, {
        package: fixturePackage,
        environment: world,
        health: new Health("read", world.telemetry),
    });

    // answer 503 Service Unavailable with the code and message
    const statuses: number[] = [];
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const result = await handler.handle(request, { context: { request } });
                const response = result.matched
                    ? result.response
                    : new Response(null, { status: 404 });
                statuses.push(response.status);

                return response;
            },
        },
        world,
    );
    await expect(client.read()).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        status: 503,
        message: "the instance is starting",
    });
    expect(statuses).toEqual([503]);
});

test("answer unavailable to a caller once the server aborts the call", async () => {
    const world = testSimulation().environment("test");
    // abort in a handler, as a stopping server does, while the caller waits
    const procedures = {
        read: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: false,
        })
            .route({ method: "GET", path: "/read" })
            .output(schema.string()),
    };
    const implementation = implement(procedures);
    const router = implementation.router({
        read: implementation.read.handler(async () => {
            throw new DOMException("The connection was closed.", "AbortError");
        }),
    });
    const handler = new RequestHandler(router, {
        package: fixturePackage,
        environment: world,
        health: new Health("read", world.telemetry),
    });

    // answer 503 Service Unavailable with the code and message
    const statuses: number[] = [];
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const result = await handler.handle(request, { context: { request } });
                const response = result.matched
                    ? result.response
                    : new Response(null, { status: 404 });
                statuses.push(response.status);

                return response;
            },
        },
        world,
    );
    await expect(client.read()).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        status: 503,
        message: "the server stopped the call",
    });
    expect(statuses).toEqual([503]);
});

test("answer lower package failures", async () => {
    const simulation = testSimulation();
    const world = simulation.environment("test");
    // throw a database failure, an access challenge and an unknown failure from handlers
    const procedures = {
        read: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: false,
        })
            .route({ method: "GET", path: "/read" })
            .input(schema.object({ failure: schema.enum(["duplicate", "challenge", "unknown"]) }))
            .output(schema.string()),
    };
    const challenged = {
        permission: {
            packageId: "package-01996ab0-0000-7000-8000-0000000000f1",
            type: "note",
            name: "archive",
        },
        scope: "space-1",
        objectId: "note-1",
        assurance: 2,
        maxAge: 300_000,
    };
    const failures = {
        duplicate: DatabaseError.of(
            "ROW_EXISTS",
            "a record with the same unique key already exists",
            { data: null },
        ),
        challenge: AccessError.of(
            "ASSURANCE_UNAUTHENTICATED",
            "authentication required: authenticate again",
            {
                data: challenged,
            },
        ),
        unknown: new Error("the disk is full"),
    };
    const implementation = implement(procedures);
    const router = implementation.router({
        read: implementation.read.handler(async ({ input }) => {
            throw failures[input.failure];
        }),
    });
    const handler = new RequestHandler(router, {
        package: fixturePackage,
        environment: world,
        health: new Health("read", world.telemetry),
    });
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const result = await handler.handle(request, { context: { request } });

                return result.matched ? result.response : new Response(null, { status: 404 });
            },
        },
        world,
    );

    // receive each failure's mapped code, status, message and details
    const received = await Promise.all(
        (["duplicate", "challenge", "unknown"] as const).map((failure) =>
            client.read({ failure }).then(
                () => "done",
                (error: CallError<string, unknown>) => [
                    error.code,
                    error.status,
                    error.message,
                    error.data,
                ],
            ),
        ),
    );

    // return the unknown failure with the trace its exception is captured in
    const captured = single(
        simulation.telemetry.logs.filter((record) => record.eventName === "exception"),
    );
    const traceId = captured.spanContext?.traceId;
    expect(received).toEqual([
        ["CONFLICT", 409, "a record with the same unique key already exists", null],
        ["UNAUTHORIZED", 401, "authentication required: authenticate again", challenged],
        ["INTERNAL_SERVER_ERROR", 500, "internal server error", { traceId }],
    ]);
});

/** Declare a public read procedure of the fixture package at a path. */
function declared(path: `/${string}`) {
    return Procedure.of({
        package: PackageVersion.of(fixturePackage),
        authentication: "public",
        permission: "anyone",
        audit: false,
    })
        .route({ method: "GET", path })
        .output(schema.string());
}

test("capture unknown failures once", async ({ onTestFinished }) => {
    const world = testSimulation().environment("test");
    // record the message of each captured exception, in a world
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 24) });
    const captured: unknown[] = [];
    const telemetry = await startTelemetry(
        {
            name: "notes",
            version: "2026.9.0",
            report: (error) => {
                throw error;
            },
            meters: () => TelemetryMeterProvider.none(),
            signals: () => ({
                traces: {},
                logs: {
                    processors: [
                        {
                            onEmit: (record) => {
                                captured.push(record.attributes["exception.message"]);
                            },
                            forceFlush: async () => {},
                            shutdown: async () => {},
                        },
                    ],
                },
            }),
        },
        simulation.environment("server"),
    );
    onTestFinished(() => telemetry.shutdown());
    const environment = { ...world, telemetry };

    // fail a handler
    const procedures = {
        read: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: "anyone",
            audit: false,
        })
            .route({ method: "GET", path: "/read" })
            .output(schema.string()),
    };
    const implementation = implement(procedures);
    const router = implementation.router({
        read: implementation.read.handler(async () => {
            throw new Error("the disk is full");
        }),
    });
    const handler = new RequestHandler(router, {
        package: fixturePackage,
        environment,
        health: new Health("read", world.telemetry),
    });
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const result = await handler.handle(request, { context: { request } });

                return result.matched ? result.response : new Response(null, { status: 404 });
            },
        },
        environment,
    );

    // report the answer where the client handles it
    const answered = await client.read().then(
        () => undefined,
        (error: unknown) => error,
    );
    const reported = CallError.report(answered, telemetry);

    // capture the failure in the server only
    expect([captured, reported.status, reported.message]).toEqual([
        ["the disk is full"],
        500,
        "internal server error",
    ]);
});

test("hide host failures", async ({ onTestFinished }) => {
    // record the message of each captured exception, in a world
    const world = testSimulation().environment("test");
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 24) });
    const captured: unknown[] = [];
    const telemetry = await startTelemetry(
        {
            name: "notes",
            version: "2026.9.0",
            report: (error) => {
                throw error;
            },
            meters: () => TelemetryMeterProvider.none(),
            signals: () => ({
                traces: {},
                logs: {
                    processors: [
                        {
                            onEmit: (record) => {
                                captured.push(record.attributes["exception.message"]);
                            },
                            forceFlush: async () => {},
                            shutdown: async () => {},
                        },
                    ],
                },
            }),
        },
        simulation.environment("server"),
    );
    onTestFinished(() => telemetry.shutdown());
    const environment = { ...world, telemetry };

    // fail one handler with a file system failure naming a host path, and another with another package's refusal for callers
    const procedures = { foreign: declared("/foreign"), own: declared("/own") };
    const implementation = implement(procedures);
    const router = implementation.router({
        foreign: implementation.foreign.handler(async () => {
            throw FileSystemError.of("FILE_NOT_FOUND", "file '/machine/files/secret' not found");
        }),
        own: implementation.own.handler(async () => {
            throw AccessError.of("ROLE_NOT_FOUND", "role not found");
        }),
    });
    const handler = new RequestHandler(router, {
        package: fixturePackage,
        environment,
        health: new Health("read", world.telemetry),
    });
    const client = createClient(
        { router: procedures },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const result = await handler.handle(request, { context: { request } });

                return result.matched ? result.response : new Response(null, { status: 404 });
            },
        },
        environment,
    );

    // answer the file system failure as an internal error, captured, and the caller family's refusal as it is
    expect({
        foreign: await refusal(client.foreign()),
        own: await refusal(client.own()),
        captured,
    }).toEqual({
        foreign: ["INTERNAL_SERVER_ERROR", "INTERNAL_SERVER_ERROR", "internal server error"],
        own: ["NOT_FOUND", "ROLE_NOT_FOUND", "role not found"],
        captured: ["file '/machine/files/secret' not found"],
    });
});

/** Shapes whose `title` became `label`, with an opacity, in the second edition. */
const shape = defineObject(
    {
        name: "shape",
        plural: "shapes",
        title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
        scope: space,
        convert: { 2: { opacity: Expression.literal(1), label: Expression.column("title") } },
        fields: { label: field.string(), opacity: field.integer() },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        createMany: method.createMany({ fields: ["label", "opacity"] }),
        updateItems: method.updateItems({ fields: ["label", "opacity"] }),
        updateMany: method.updateMany({ fields: ["opacity"], match: ["label"] }),
        deleteMany: method.deleteMany({ match: ["label"] }),
    }),
);

test("convert each method's input of an earlier edition", async () => {
    // serve the shapes' methods, recording the input each takes
    const world = testSimulation().environment("test");
    const taken: Record<string, unknown> = {};
    const implementation = implement(callableProcedures(shape));
    const router = implementation.router(
        Object.fromEntries(
            Object.entries(implementation).flatMap(([name, method]) =>
                name in shape.methods
                    ? [
                          [
                              name,
                              method.handler(({ input }) => {
                                  taken[name] = input;
                                  throw CallError.http("CONFLICT", { message: "recorded" });
                              }),
                          ],
                      ]
                    : [],
            ),
        ),
    );
    const handler = new RequestHandler(router, {
        package: fixturePackage,
        environment: world,
        health: new Health("shapes", world.telemetry),
        authorize: async () => undefined,
    });

    // call each as a client of the first edition does
    const id = "shape-01996ab0-0000-7000-8000-000000000041";
    const spaceId = "space-01996ab0-0000-7000-8000-000000000001";
    const requestId = RequestId.create(world);
    const call = async (name: string, body: object) => {
        const { route } = shape.procedure(name);
        const path = `${shape.route.prefix}/shapes${route.path}`
            .replace("{spaceId}", spaceId)
            .replace("{id}", id);
        const request = new Request(`https://test.local${path}`, {
            method: route.method ?? "POST",
            headers: {
                "content-type": "application/json",
                [VERSION_HEADER]: shape.package.version,
                [EDITION_HEADER]: "1",
            },
            body: JSON.stringify({ requestId, ...body }),
        });
        await handler.handle(request, { context: { caller: "alice", request } });
    };
    await call("create", { title: "Plan" });
    await call("update", { title: "Plan" });
    await call("createMany", { items: [{ title: "Plan" }, { title: "Map" }] });
    await call("updateItems", { items: [{ id, revision: 1, title: "Plan" }] });
    await call("updateMany", { where: { title: "Plan" }, opacity: 2 });
    await call("deleteMany", { where: { title: "Plan" } });

    // expect the opacity in creations alone, and the title as the label everywhere
    expect(taken).toEqual({
        create: { requestId, spaceId, label: "Plan", opacity: 1 },
        update: { requestId, spaceId, id, label: "Plan" },
        createMany: {
            requestId,
            spaceId,
            items: [
                { label: "Plan", opacity: 1 },
                { label: "Map", opacity: 1 },
            ],
        },
        updateItems: {
            requestId,
            spaceId,
            items: [{ id, revision: 1, label: "Plan" }],
        },
        updateMany: { requestId, spaceId, where: { label: "Plan" }, opacity: 2 },
        deleteMany: { requestId, spaceId, where: { label: "Plan" } },
    });
});
