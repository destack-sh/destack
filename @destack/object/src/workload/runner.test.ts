import { LineExporter } from "@destack/environment/line";
import { Simulation } from "@destack/environment/simulation";
import { PackageVersion, type PackageId } from "@destack/package";
import { MemoryBuild } from "@destack/package/test";
import { afterAll, expect, onTestFinished, test } from "@destack/test";
import { Caller, principal } from "@destack/access";
import { schema } from "@destack/schema";
import { Package } from "../declare/index.ts";
import { PackageMount } from "../declare/mount.ts";
import { startTelemetry } from "@destack/telemetry/bun";
import { startSilentTelemetry } from "@destack/telemetry/test";
import { WorkloadRunner } from "./runner.ts";
import type { RequestContext } from "../server/index.ts";
import type { WorkloadStart } from "./start.ts";
import { defineWorkload, type EphemeralHost } from "./workload.ts";
import { SOCKET_HEADER, SOCKET_PATH } from "./socket.ts";
import { testSimulationOptions } from "@destack/test/world";
import { TestRemote } from "../test/publisher.ts";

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
    development: null,
    root: "00".repeat(32),
    capabilities: [],
    instance: schema.identifier("instance").parse("instance-01996ab0-0000-7000-8000-000000000002"),
    scope: spaceId,
    installation: schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000003"),
    name: "notes",
    bindings: {},
    settings: { [`${notes.id}/language`]: "de" },
    secret: "forwarding",
    egress: "http://host.test/.destack/egress",
    url: "https://notes--home.test",
    universe: "https://destack.test",
    telemetry: { sampling: 1, delay: 5000 },
};

/** The world the runners' telemetry starts in, its failures and identifiers its own. */
const world = new Simulation({
    ...testSimulationOptions(),
    seed: 1,
    start: Date.UTC(2026, 9, 24),
});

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

test("relay hibernated sockets", async () => {
    const node = world.environment("test");
    // start a workload echoing each message and recording each close, its host in memory
    const sent: (readonly [string, string, string])[] = [];
    const closed: string[] = [];
    let accepted: Response | undefined;
    const host = {
        url: "https://host.test/.destack/socket",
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
            new Request(`http://runner.test${SOCKET_PATH}/socket-1`, {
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
            ["POST", "/.destack/socket/socket-1", "echo one"],
            ["POST", "/.destack/socket/socket-1", "echo two"],
        ],
        ["socket-1"],
    ]);
});
