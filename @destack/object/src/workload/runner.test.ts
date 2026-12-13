import { LineExporter } from "@destack/environment/line";
import { PackageVersion, type PackageId, WorkloadPath } from "@destack/package";
import { MemoryBuild } from "@destack/package/manifest";
import { afterAll, expect, onTestFinished, test } from "@destack/test";
import { Caller, principal } from "@destack/access";
import { Exchange } from "@destack/access/token";
import { BearerProtocol, REFUSAL_PROTOCOL } from "@destack/environment";
import { present, schema } from "@destack/schema";
import { Package } from "../declare/index.ts";
import { PackageMount } from "../declare/mount.ts";
import { startTelemetry } from "@destack/telemetry/bun";
import { startSilentTelemetry } from "@destack/telemetry/test";
import { WorkloadRunner } from "./runner.ts";
import type { RequestContext } from "../server/index.ts";
import { WORKLOAD_FORMAT, type WorkloadStart } from "./start.ts";
import { defineWorkload, type EphemeralHost } from "./workload.ts";
import { SOCKET_HEADER } from "./socket.ts";
import { testSimulation } from "@destack/test/world";
import { TestRemote } from "../test/publisher.ts";
import { STORE_FORMAT } from "../replica/connection.ts";
import type { ServerContext } from "./workload.ts";

/** The OTLP logs or traces export the observability service receives. */
const OtlpExport = schema
    .object({
        /** The logs by resource. */
        resourceLogs: schema
            .array(
                schema
                    .object({
                        /** The resource of the logs, read for its string attributes. */
                        resource: schema
                            .object({
                                attributes: schema.array(
                                    schema
                                        .object({
                                            key: schema.string(),
                                            value: schema
                                                .object({ stringValue: schema.string() })
                                                .loose(),
                                        })
                                        .loose(),
                                ),
                            })
                            .loose(),
                        /** The logs by instrumentation scope. */
                        scopeLogs: schema.array(
                            schema
                                .object({
                                    /** The records. */
                                    logRecords: schema.array(
                                        schema
                                            .object({
                                                /** The record's event name. */
                                                eventName: schema.string().exactOptional(),
                                            })
                                            .loose(),
                                    ),
                                })
                                .loose(),
                        ),
                    })
                    .loose(),
            )
            .exactOptional(),
        /** The spans by resource, read for their names. */
        resourceSpans: schema
            .array(
                schema
                    .object({
                        /** The spans by instrumentation scope. */
                        scopeSpans: schema.array(
                            schema
                                .object({
                                    /** The spans. */
                                    spans: schema.array(
                                        schema.object({ name: schema.string() }).loose(),
                                    ),
                                })
                                .loose(),
                        ),
                    })
                    .loose(),
            )
            .exactOptional(),
    })
    .loose();

/** The ephemeral host of runners with workloads that have no ephemeral objects. */
const refusingEphemeral: EphemeralHost = {
    open: () => Promise.reject(new Error("the fixture runner stores no ephemeral objects")),
};

/** The runner's package. */
const NOTES = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000a1",
    name: "@example/notes",
    version: "2026.9.0",
});

/** The handle of the runner's package. */
const notes = Package.of(NOTES, {});

/** Another package the runner's workload also serves. */
const events = Package.of(
    PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000e1",
        name: "@example/events",
        version: "2026.10.0",
    }),
    {},
);

/** The space the installation serves. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The host's start message. */
const start: WorkloadStart = {
    format: WORKLOAD_FORMAT.tag,
    development: null,
    root: "00".repeat(32),
    instance: schema.identifier("instance").parse("instance-01996ab0-0000-7000-8000-000000000002"),
    scope: spaceId,
    installation: schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000003"),
    name: "notes",
    bindings: {},
    settings: { [`${notes.id}/language`]: "de" },
    secret: "forwarding",
    egress: "http://host.test/.destack/workload/egress",
    url: "https://notes--home.test",
    universe: "https://destack.test",
    telemetry: { delay: 5000 },
};

/** The world the runners' telemetry starts in, its failures and identifiers its own. */
const world = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 24) });

afterAll(async () => {
    await world[Symbol.asyncDispose]();
});

/** Leave a workload's local lines unprinted, as the tests read its records from its export. */
function unprinted(): void {}

test("start and export telemetry", async () => {
    const node = world.environment("test");
    // capture the telemetry the runner exports to its host
    const exported: {
        url: string;
        authorization: string | null;
        release: Record<string, string>[];
        events: string[];
        spans: string[];
    }[] = [];
    const exporting = async (request: Request) => {
        const body = OtlpExport.parse(await request.json());
        exported.push({
            url: request.url,
            authorization: request.headers.get("authorization"),
            release: (body.resourceLogs ?? []).map((group) =>
                Object.fromEntries(
                    group.resource.attributes
                        .filter(
                            ({ key }) => key.startsWith("service.") || key.startsWith("destack."),
                        )
                        .map(({ key, value }) => [key, value.stringValue]),
                ),
            ),
            events: (body.resourceLogs ?? []).flatMap((group) =>
                group.scopeLogs.flatMap((scope) =>
                    scope.logRecords.map((record) => record.eventName ?? ""),
                ),
            ),
            spans: (body.resourceSpans ?? []).flatMap((group) =>
                group.scopeSpans.flatMap((scope) => scope.spans.map((span) => span.name)),
            ),
        });

        return Response.json({});
    };

    // send the runner's requests through a network that captures them
    const environment = {
        ...node,
        network: { ...node.network, fetch: exporting },
    };

    // start a workload with packages that answer with the path and the caller, reading its installation's settings
    let settings: unknown;
    const publisher = TestRemote.of({
        request: async () => {},
        stream: () => {
            throw new Error("the fixture publisher streams no replicas");
        },
    });
    const runner = await WorkloadRunner.start(
        {
            environment,
            log: new LineExporter(unprinted),
            ephemeral: refusingEphemeral,
            workload: defineWorkload(
                {
                    name: "main",
                    start: async (started) => {
                        settings = started.server?.settings;

                        return {
                            packages: [notes, events].map((handle) => ({
                                package: handle,
                                router: {},
                                fetch: async (request: Request, context: RequestContext) =>
                                    Response.json({
                                        package: handle.name,
                                        path: new URL(request.url).pathname,
                                        caller: context.caller().subject?.id ?? null,
                                    }),
                            })),
                        };
                    },
                },
                { package: NOTES },
            ),
            resources: {},
            remote: () => publisher,
        },
        start,
        await MemoryBuild.write(new Map(), { role: "app", package: NOTES }, environment.crypto),
        (options) => startTelemetry(options, world.environment("runner")),
        (error) => {
            throw error;
        },
    );

    // read what it exported once its start settled
    await world.idle();
    const started = exported.map((request) => [...request.spans, ...request.events]);

    // refuse a request without the host's secret
    const mount = `http://runner.test${PackageMount.path(notes.id)}`;
    const unauthorized = await runner.fetch(new Request(`${mount}/notes`));
    const refusal: unknown = await unauthorized.json();
    const now = node.clock.now();
    const alice = principal.user.reference("universe", "alice");
    const forwarded = (audience: PackageId) => {
        const headers = new Headers({ authorization: "Bearer forwarding" });
        Caller.forward(
            {
                caller: Caller.of(alice),
                credential: {
                    kind: "session",
                    id: "session",
                    audience,
                    scope: spaceId,
                    verifiedAt: now,
                    expiresAt: now + 60_000,
                },
            },
            headers,
        );

        return headers;
    };
    const headers = forwarded(notes.id);
    const served: unknown = await (
        await runner.fetch(new Request(`${mount}/notes`, { headers }))
    ).json();
    const received: unknown = await (
        await runner.fetch(
            new Request(`http://runner.test${PackageMount.path(events.id)}/receive`, {
                headers: forwarded(events.id),
            }),
        )
    ).json();
    const other = await runner.fetch(new Request("http://runner.test/other/notes", { headers }));

    // close and export what remains
    await runner.close();

    expect({
        started,
        settings,
        unauthorized: [unauthorized.status, refusal],
        served,
        received,
        other: other.status,
        exported: exported
            .filter((request) => request.events.length > 0)
            .map(({ spans: _spans, ...request }) => request),
    }).toEqual({
        started: [
            ["destack.workload.start"],
            [
                "destack.health.changed",
                "destack.health.changed",
                "destack.workload.served",
                "destack.workload.started",
            ],
        ],
        settings: { [`${notes.id}/language`]: "de" },
        unauthorized: [
            401,
            {
                defined: true,
                code: "UNAUTHORIZED",
                status: 401,
                message: "authentication required: host secret does not match",
                reason: "HOST_SECRET_UNAUTHENTICATED",
                domain: "@destack/object",
            },
        ],
        served: { package: notes.name, path: "/notes", caller: "alice" },
        received: { package: events.name, path: "/receive", caller: "alice" },
        other: 404,
        exported: [
            {
                url: "http://host.test/.destack/telemetry/v1/logs",
                authorization: "Bearer forwarding",
                release: [
                    {
                        "service.name": notes.name,
                        "service.version": notes.version,
                    },
                ],
                events: [
                    "destack.health.changed",
                    "destack.health.changed",
                    "destack.workload.served",
                    "destack.workload.started",
                ],
            },
            {
                url: "http://host.test/.destack/telemetry/v1/logs",
                authorization: "Bearer forwarding",
                release: [
                    {
                        "service.name": notes.name,
                        "service.version": notes.version,
                    },
                ],
                events: [
                    "destack.health.changed",
                    "destack.health.changed",
                    "destack.health.changed",
                    "destack.health.changed",
                    "destack.workload.stopped",
                ],
            },
        ],
    });
});

test("stop a runner whose last export fails, reporting the failure", async () => {
    // start a runner whose host refuses every export
    const node = world.environment("test");
    const environment = {
        ...node,
        network: { ...node.network, fetch: async () => new Response(null, { status: 404 }) },
    };
    const reported: unknown[] = [];
    const runner = await WorkloadRunner.start(
        {
            environment,
            log: new LineExporter(unprinted),
            ephemeral: refusingEphemeral,
            workload: defineWorkload(
                { name: "main", start: async () => ({ packages: [] }) },
                { package: NOTES },
            ),
            resources: {},
            remote: () =>
                TestRemote.of({
                    request: async () => {},
                    stream: () => {
                        throw new Error("the fixture publisher streams no replicas");
                    },
                }),
        },
        start,
        await MemoryBuild.write(new Map(), { role: "app", package: NOTES }, environment.crypto),
        (options) => startTelemetry(options, world.environment("runner")),
        (error) => reported.push(error),
    );
    await world.idle();

    // stop it, reporting each failed export once
    await runner.close();
    expect(reported.map(readReport)).toEqual([
        ["Error: telemetry failed", "FamilyError: otlp 'logs' export failed with 404: ''"],
        [
            "AggregateError: telemetry export failed",
            ["FamilyError: otlp 'traces' export failed with 404: ''"],
        ],
        ["Error: telemetry failed", "FamilyError: otlp 'logs' export failed with 404: ''"],
        [
            "Error: telemetry failed",
            "Error: PeriodicExportingMetricReader: metrics export failed (error FamilyError: otlp 'metrics' export failed with 404: '')",
        ],
        [
            "AggregateError: telemetry export failed",
            ["FamilyError: otlp 'traces' export failed with 404: ''"],
        ],
    ]);
});

test("open a subject's sockets at each scope's path as the subject", async () => {
    // record and refuse the runner's sockets
    const node = world.environment("test");
    const opened: (readonly [string, string | readonly string[] | undefined])[] = [];
    const environment = {
        ...node,
        network: {
            ...node.network,
            websocket: (url: string, protocols?: string | readonly string[]) => {
                opened.push([url, protocols]);

                return node.network.websocket(url, protocols);
            },
        },
    };

    // start a workload that keeps its server
    let server: ServerContext | undefined;
    const runner = await WorkloadRunner.start(
        {
            environment,
            log: new LineExporter(unprinted),
            ephemeral: refusingEphemeral,
            workload: defineWorkload(
                {
                    name: "main",
                    start: async (started) => {
                        server = started.server;

                        return { packages: [] };
                    },
                },
                { package: NOTES },
            ),
            resources: {},
            remote: () =>
                TestRemote.of({
                    request: async () => {},
                    stream: () => {
                        throw new Error("the fixture publisher streams no replicas");
                    },
                }),
        },
        start,
        await MemoryBuild.write(new Map(), { role: "app", package: NOTES }, environment.crypto),
        (options) => startSilentTelemetry(options, world.environment("runner")),
        (error) => {
            throw error;
        },
    );
    onTestFinished(() => runner[Symbol.asyncDispose]());

    // call the space's store, then the universe's, as a person through the server's connection
    const asked = { subject: principal.user.reference("universe", "alice"), grants: [] };
    const connection = present(server, "the workload's server").connectAs(asked);
    await connection.store.watermark({ scope: spaceId, homes: [] }).catch(() => undefined);
    const universe = connection.home("universe");
    await universe.store.watermark({ scope: "universe", homes: [] }).catch(() => undefined);
    connection.close("the test finished");
    universe.close("the test finished");

    // dial each scope's path at the stack, offering the bearer token and the person
    const protocols = [
        STORE_FORMAT.token,
        REFUSAL_PROTOCOL,
        BearerProtocol.write(start.secret),
        Exchange.protocol(asked),
    ];
    const stack = "ws://host.test/.destack/workload/egress/@destack/installation/.destack";
    expect(opened).toEqual([
        [`${stack}/${spaceId}/store/connect`, protocols],
        [`${stack}/universe/store/connect`, protocols],
    ]);
});

test("relay hibernated sockets", async () => {
    const node = world.environment("test");
    // start a workload echoing each message and recording each close, its host in memory
    const sent: (readonly [string, string, string])[] = [];
    const closed: string[] = [];
    let accepted: Response | undefined;
    const host = {
        url: "https://host.test/.destack/workload/socket",
        fetch: async (request: Request) => {
            sent.push([request.method, new URL(request.url).pathname, await request.text()]);

            return new Response(null, { status: 204 });
        },
    };
    const runner = await WorkloadRunner.start(
        {
            environment: node,
            log: new LineExporter(unprinted),
            ephemeral: refusingEphemeral,
            workload: defineWorkload(
                {
                    name: "main",
                    start: async (context) => {
                        accepted = context.hibernation?.accept({
                            id: "socket-1",
                            attachment: { room: "lobby" },
                        });

                        return {
                            packages: [{ package: notes, router: {} }],
                            sockets: {
                                message: async (socket, message) => {
                                    await socket.send(
                                        `echo ${typeof message === "string" ? message : new TextDecoder().decode(message)}`,
                                    );
                                },
                                close: async (socket) => {
                                    closed.push(socket.id);
                                },
                            },
                        };
                    },
                },
                { package: NOTES },
            ),
            resources: {},
            remote: () =>
                TestRemote.of({
                    request: async () => {},
                    stream: () => {
                        throw new Error("the fixture publisher streams no replicas");
                    },
                }),
            socketHost: host,
        },
        start,
        await MemoryBuild.write(
            new Map(),
            { role: "app", package: NOTES },
            world.environment("runner").crypto,
        ),
        (options) => startSilentTelemetry(options, world.environment("runner")),
        (error) => {
            throw error;
        },
    );
    onTestFinished(() => runner.close());

    // hand the workload two messages and the close of a socket the host hibernates
    const event = (method: string, body?: string) =>
        runner.fetch(
            new Request(`http://runner.test${WorkloadPath.socket}/socket-1`, {
                method,
                headers: {
                    authorization: "Bearer forwarding",
                    [SOCKET_HEADER]: JSON.stringify({
                        id: "socket-1",
                        attachment: { room: "lobby" },
                    }),
                },
                ...(body === undefined ? {} : { body }),
            }),
        );
    const statuses = [
        (await event("POST", "one")).status,
        (await event("POST", "two")).status,
        (await event("DELETE")).status,
    ];

    expect([accepted?.headers.get(SOCKET_HEADER), statuses, sent, closed]).toEqual([
        JSON.stringify({ id: "socket-1", attachment: { room: "lobby" } }),
        [204, 204, 204],
        [
            ["POST", "/.destack/workload/socket/socket-1", "echo one"],
            ["POST", "/.destack/workload/socket/socket-1", "echo two"],
        ],
        ["socket-1"],
    ]);
});

/** Read a report as its message and its cause, or its errors. */
function readReport(error: unknown): unknown {
    return error instanceof AggregateError
        ? [String(error), error.errors.map(String)]
        : [String(error), String(error instanceof Error ? error.cause : undefined)];
}
