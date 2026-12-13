import { installation } from "@destack/installation/object";
import { Failure } from "@destack/error";
import { eq } from "@destack/db";
import { ConnectionKind, defineConnection } from "@destack/connection/declare";
import { EGRESS_PROVIDER, ResourceId } from "@destack/resource";
import { testSimulation, testKeys } from "@destack/object/test";
import { MemoryBuild } from "@destack/package/manifest";
import { expect, refusal, test, onTestFinished } from "@destack/test";
import { Authentication, Caller, CALLER_HEADER, principal } from "@destack/access";
import { PackageId } from "@destack/package";
import { Digest, Identifier, type JsonValue, nth, present, schema } from "@destack/schema";
import { Exchange } from "@destack/access/token";
import {
    CallError,
    Egress,
    InstallationMount,
    PackageMount,
    SpaceMount,
    VERSION_HEADER,
    ObjectStorePath,
    ScopePath,
} from "@destack/object";
import { PARTITION_HEADER, ROUTE_HEADER } from "@destack/object/workload";
import { Scope, ReplicaSet, RequestId } from "@destack/sync";
import objectPackage from "@destack/object/package";
import {
    InstanceSpec,
    type Runtime,
    type WorkloadResource,
    EgressCaller,
} from "../runtime/runtime.ts";
import { ids, TestSpace } from "../test/space.ts";
import { Traffic } from "./traffic.ts";
import { RecordingTokenExchange } from "./test/exchange.ts";
import { deployNotes, openGateway } from "./test/gateway.ts";
import * as accountObject from "@destack/account/object";
import type { SpaceResource } from "@destack/account/object";
import { testHost } from "@destack/test/host";
import { connection } from "@destack/connection";
import { TestConnection } from "@destack/connection/test";
import { fixtureBuild } from "../test/build.ts";
import type { Crypto } from "@destack/environment";
import installationPackage from "@destack/installation/package";
import accountPackage from "@destack/account/package";

/** The image of the instance's build, which the test never reads. */
const IMAGE = Digest.parse("1".repeat(64));

/** The deployment of notes' earlier release. */
const EARLIER = {
    instanceId: schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000c1"),
    release: "2026.9.0",
    status: "draining",
} as const;

/** The deployment of notes serving only releases since its release. */
const NEWEST = {
    instanceId: schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000c3"),
    release: "2026.10.0",
    since: "2026.10.0",
    status: "active",
} as const;

/** The package of the space's own packages another origin is called at. */
const REMOTE_PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000a5");

/** The connections a workload binds: one applies a header, one a client certificate. */
const TOKEN_CONNECTION = schema
    .identifier("connection")
    .parse("connection-01996ab0-0000-7000-8000-0000000000d1");

/** The connection lending a client certificate. */
const CERTIFICATE_CONNECTION = schema
    .identifier("connection")
    .parse("connection-01996ab0-0000-7000-8000-0000000000d2");

/** The egress the calling instance sends its calls below. */
const EGRESS = "http://127.0.0.1:7470/.destack/workload/egress";

/** A resource of the calling workload, such as a binding of an installation. */
function resource(
    id: string,
    fields: Pick<WorkloadResource, "kind" | "provider" | "reference" | "spec">,
): WorkloadResource {
    return {
        id: ResourceId.parse(id),
        scope: ids.space,
        packageId: ids.package,
        name: id,
        ...fields,
    };
}

/** The calling workload: a tasks instance in the space, bound to notes and to two lent APIs. */
const tasks: InstanceSpec = {
    code: "image",
    settings: {},
    instanceId: schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000b1"),
    installationId: schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-0000000000b2"),
    name: "tasks",
    scope: ids.space,
    deploymentId: schema
        .identifier("deployment")
        .parse("deployment-01996ab0-0000-7000-8000-0000000000b3"),
    image: IMAGE,
    build: await MemoryBuild.write(
        new Map(),
        {
            role: "app",
            package: {
                id: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000a7"),
                name: "@example/tasks",
                version: "2026.9.0",
            },
        },
        testSimulation().environment("fixture").crypto,
    ),
    output: "bun",
    workload: "main",
    kind: "call",
    sandbox: {},
    directories: [],
    served: [],
    installations: [],
    resources: [
        resource("installation-01996ab0-0000-7000-8000-0000000000e1", {
            kind: "installation",
            provider: "http",
            reference: "notes",
            spec: { package: ids.package },
        }),
        resource(TOKEN_CONNECTION, {
            kind: ConnectionKind.name,
            provider: EGRESS_PROVIDER,
            reference: TOKEN_CONNECTION,
            spec: { resource: "https://api.example.com/v1", scopes: [] },
        }),
        resource(CERTIFICATE_CONNECTION, {
            kind: ConnectionKind.name,
            provider: EGRESS_PROVIDER,
            reference: CERTIFICATE_CONNECTION,
            spec: { resource: "https://api.example.com/v1", scopes: [] },
        }),
    ],
};

/** A runtime recording the calls it forwards, knowing the calling instance by its secret. */
class RecordingRuntime implements Runtime {
    /** The server runtime. */
    readonly name = "bun";
    /** The forwarded calls: instance, path, caller subject and authorization. */
    readonly forwarded: [string, string, string | null, string | null][] = [];
    /** The forwarded authentications. */
    readonly authentications: Authentication[] = [];
    /** The delivered webhook requests: instance, path and authorization. */
    readonly received: [string, string, string | null][] = [];

    /** Start nothing. */
    async start(): Promise<void> {}

    /** Stop nothing. */
    async stop(): Promise<void> {}

    /** Report every instance running. */
    isRunning(): boolean {
        return true;
    }

    /** Wait forever, as a recorded run never exits. */
    exited(): Promise<never> {
        return new Promise(() => {});
    }

    /** Find the calling instance by its secret. */
    identify(secret: string): InstanceSpec | undefined {
        return secret === "tasks-secret"
            ? tasks
            : secret === "tasks-view-secret"
              ? { ...tasks, kind: "view" }
              : undefined;
    }

    /** Record a forwarded call and answer the instance it reached. */
    async fetch(
        instanceId: string,
        path: string,
        request: Request,
        authentication: Authentication | undefined,
    ): Promise<Response> {
        // record the caller, none for a mount's anonymous caller
        if (authentication !== undefined) {
            this.authentications.push(authentication);
        }
        this.forwarded.push([
            instanceId,
            path,
            authentication?.caller.subject.id ?? null,
            request.headers.get("authorization"),
        ]);

        return Response.json({ instanceId });
    }

    /** Record a delivered webhook request. */
    async deliver(instanceId: string, path: string, request: Request): Promise<Response> {
        this.received.push([instanceId, path, request.headers.get("authorization")]);

        return new Response(null, { status: 202 });
    }

    /** Refuse a call of a build's export, which the gateway never makes. */
    async call(): Promise<JsonValue> {
        throw new Error("the gateway calls no export");
    }
}

/** Serve the fixture space's gateway over notes' deployments, recording what leaves it. */
async function openNotes(
    deployments: Parameters<typeof deployNotes>[1] = [EARLIER, NEWEST],
    options: Parameters<typeof openGateway>[1] = {},
) {
    const space = await TestSpace.open();
    await deployNotes(space, deployments);

    return { space, ...notesGateway(space, options) };
}

/** Open a gateway over a space serving notes, recording its runtime and token exchanges. */
function notesGateway(space: TestSpace, options: Parameters<typeof openGateway>[1] = {}) {
    const recording = new RecordingRuntime();
    const tokens = new RecordingTokenExchange(space.machine.environment);
    const gateway = openGateway(space, { runtimes: [recording], tokens, ...options });

    return { runtime: recording, tokens, gateway };
}

/** A person's verified call toward notes, as a page's origin hands it. */
function personAt(now: number): Authentication {
    return {
        caller: Caller.of(principal.user.reference(Scope.universe.id, "user-owner")),
        credential: {
            kind: "session",
            id: "fixture",
            audience: ids.package,
            verifiedAt: now,
            expiresAt: now + 60_000,
        },
    };
}

/** Read a gateway's answer: its JSON once it succeeds, else its refusal. */
async function answerOf(response: Response): Promise<unknown> {
    if (response.ok) {
        return response.json();
    }
    const failure = await Failure.read(response);

    return [failure.code, failure.reason, failure.message].join(": ");
}

/** Call an address below the egress as the calling instance, with forged identity headers. */
function egress(
    address: string,
    path: string,
    init: Omit<RequestInit, "headers"> & { readonly headers?: Record<string, string> } = {},
    secret = "tasks-secret",
) {
    return new Request(`${Egress.url(EGRESS, address)}${path}`, {
        ...init,
        headers: {
            authorization: `Bearer ${secret}`,
            [VERSION_HEADER]: "2026.10.0",
            [CALLER_HEADER]: "forged",
            [ROUTE_HEADER]: "route-forged",
            cookie: "session=forged",
            ...init.headers,
        },
    });
}

/** The webhook mount notes declares, at its path below its package's path. */
const PUSHES = {
    installationId: ids.notes,
    packageId: ids.package,
    name: "pushes",
    path: "/webhooks/pushes",
};

/** Make a delivery to notes' webhook mount below its package's path, as a sender posts it. */
function delivery(): Request {
    const mount = InstallationMount.url("http://127.0.0.1:7470", ids.space, ids.notes);

    return new Request(`${mount}${PackageMount.path(ids.package)}/webhooks/pushes/notes`, {
        method: "POST",
        body: "{}",
    });
}

/** Answer that the called space moved to another machine. */
function movedAnswer(): Response {
    const misdirected = new CallError("MISDIRECTED_REQUEST", {
        reason: "SCOPE_MOVED",
        domain: "@destack/installation",
        message: `'${ids.space}' moved`,
        data: { scope: ids.space, machine: ids.machine },
    });

    return Response.json(misdirected.toJSON(), { status: misdirected.status });
}

test("serve notes' ingress", async () => {
    // open one space serving notes' two deployments, each section with its own gateway
    const space = await TestSpace.open();
    await deployNotes(space, [EARLIER, NEWEST]);

    // route to the caller's release
    {
        // call notes as a person speaking each release
        const { gateway } = notesGateway(space, {});
        const authentication = personAt(space.machine.clock.now());
        const call = async (version?: string) => {
            const forwarded = gateway.ingress(
                ids.notes,
                "/notes/list",
                new Request("http://notes.test/", {
                    headers: version === undefined ? {} : { [VERSION_HEADER]: version },
                }),
                authentication,
            );
            const refused = await refusal(forwarded);

            return refused === "done"
                ? schema
                      .looseObject({ instanceId: schema.string() })
                      .parse(await (await forwarded).json()).instanceId
                : refused.join(": ");
        };

        // route each caller's version to the deployment serving it
        expect([
            await call("2026.8.0"),
            await call("2026.9.0"),
            await call("2026.10.0"),
            await call("2026.11.0"),
            await call(import.meta.destack.package.version),
            await call(),
            await call("next"),
        ]).toEqual([
            EARLIER.instanceId,
            EARLIER.instanceId,
            NEWEST.instanceId,
            `SERVICE_UNAVAILABLE: DEPLOYMENT_UNAVAILABLE: deployment of installation '${ids.notes}' is unavailable: none running serves the call`,
            `SERVICE_UNAVAILABLE: DEPLOYMENT_UNAVAILABLE: deployment of installation '${ids.notes}' is unavailable: none running serves the call`,
            "BAD_REQUEST: VERSION_INVALID: requires Destack-Version",
            "BAD_REQUEST: VERSION_INVALID: invalid Destack-Version: next",
        ]);
    }

    // count requests and bytes
    {
        // serve two calls through the space's traffic
        const traffic = new Traffic();
        const { gateway } = notesGateway(space, { traffic });
        const call = () =>
            gateway.ingress(
                ids.notes,
                "/notes/list",
                new Request("http://notes.test/", { headers: { [VERSION_HEADER]: "2026.9.0" } }),
                personAt(space.machine.clock.now()),
            );
        const read = traffic.countEgress(ids.space, ids.notes, await call());
        const unread = traffic.countEgress(ids.space, ids.notes, await call());
        const body = await read.text();
        const first = traffic.take();
        const rest = await unread.text();
        const second = traffic.take();
        const third = traffic.take();

        // count the requests and each response's bytes, tracing no work
        const bytes = new TextEncoder().encode(body).byteLength;
        const counted = {
            scope: ids.space,
            installation: ids.notes,
            cpuMilliseconds: 0,
            ingress: 0,
        };
        expect({ first, second, third, isSame: rest === body }).toEqual({
            first: [{ ...counted, requests: 2, egress: bytes }],
            second: [{ ...counted, requests: 0, egress: bytes }],
            third: [],
            isSame: true,
        });
    }

    // forward a verified person's call
    {
        // call notes as a verified person
        const { gateway, runtime: recording, tokens } = notesGateway(space, {});
        const authentication = personAt(space.machine.clock.now());
        await gateway.ingress(
            ids.notes,
            "/notes/list",
            new Request("http://notes.test/", { headers: { [VERSION_HEADER]: "2026.10.0" } }),
            authentication,
        );

        expect([nth(recording.authentications, 0), tokens.exchanged]).toEqual([authentication, []]);
    }

    // refuse an unknown installation origin
    {
        // ask for an origin whose installation name the space has none of
        const { gateway } = notesGateway(space, {});
        const answered = await gateway.serve(new Request("http://nots--space--example.localhost/"));

        expect([answered.status, await answerOf(answered)]).toEqual([
            404,
            "NOT_FOUND: INSTALLATION_NOT_FOUND: installation 'nots' served by this machine in this space not found",
        ]);
    }
});

test("send notes' egress", async () => {
    // open one space serving notes' two deployments, each section with its own gateway
    const space = await TestSpace.open();
    await deployNotes(space, [EARLIER, NEWEST]);

    // sign calls leaving the machine
    {
        // serve the object package in the space and record the calls leaving the machine
        const served: [string, string, string | null, string | null][] = [];
        const sent: [string, string | null, string | null][] = [];
        const { gateway, runtime: recording } = notesGateway(space, {
            packages: [objectPackage],
            call: async (_packageId, request, vouching) => {
                const authentication = await vouching?.(request);
                served.push([
                    new URL(request.url).pathname,
                    present(authentication, "the served call's caller").credential.audience,
                    request.headers.get("authorization"),
                    request.headers.get(CALLER_HEADER) ?? request.headers.get("cookie"),
                ]);

                return Response.json({});
            },
            sign: (claims) => `signed ${claims.sub} for ${String(claims.aud)}`,
            send: async (request) => {
                sent.push([
                    request.url,
                    request.headers.get("authorization"),
                    request.headers.get(CALLER_HEADER) ?? request.headers.get("cookie"),
                ]);

                return Response.json({});
            },
        });
        const call = async (address: string, path: string, secret?: string) => {
            const forwarded = gateway.egress(egress(address, `${path}?limit=1`, {}, secret));
            const refused = await refusal(forwarded);

            return refused === "done" ? (await forwarded).status : refused.join(": ");
        };

        // call the bound notes, the served object package and the space's packages at its machine, and refuse an unknown secret
        const remote = `${PackageMount.path(REMOTE_PACKAGE)}/notes/list`;
        const statuses = [
            await call("notes", "/notes/list"),
            await call("@destack/object", "/notes/list"),
            await call(ids.space, remote),
            await call("notes", "/notes/list", "other"),
        ];
        const caller = principal.installation.reference(ids.space, tasks.installationId).id;
        const located = await space.machine.directory.locate(ids.space, space.machine.clock.now());
        expect({ statuses, forwarded: recording.forwarded, served, sent }).toEqual({
            statuses: [
                200,
                200,
                200,
                "UNAUTHORIZED: INSTANCE_SECRET_UNAUTHENTICATED: authentication required: the instance secret is invalid",
            ],
            forwarded: [
                [NEWEST.instanceId, `${PackageMount.path(ids.package)}/notes/list`, caller, null],
            ],
            served: [["/notes/list", objectPackage.id, null, null]],
            sent: [
                [
                    `${SpaceMount.url(located.url, ids.space)}${remote}?limit=1`,
                    `Bearer signed ${caller} for ${PackageId.resource(installationPackage.id)}`,
                    null,
                ],
            ],
        });
    }

    // resend to a moved space
    {
        // answer the first call that the space moved, and the second as served
        const sent: [string, string][] = [];
        const { gateway } = notesGateway(space, {
            sign: () => "signed",
            send: async (request) => {
                sent.push([new URL(request.url).pathname, await request.text()]);

                return sent.length === 1 ? movedAnswer() : Response.json({ created: true });
            },
        });

        // call the space's own package with a sized body
        const body = JSON.stringify({ title: "Launch" });
        const path = `${PackageMount.path(REMOTE_PACKAGE)}/notes/create`;
        const response = await gateway.egress(
            egress(ids.space, path, {
                method: "POST",
                body,
                headers: { "content-length": String(body.length) },
            }),
        );

        // resolve the address again and resend the whole body once
        const target = `${SpaceMount.path(ids.space)}${path}`;
        expect({ status: response.status, sent }).toEqual({
            status: 200,
            sent: [
                [target, body],
                [target, body],
            ],
        });
    }

    // send large bodies once
    {
        // answer every call that the space moved
        const sent: [string, number][] = [];
        const { gateway } = notesGateway(space, {
            sign: () => "signed",
            send: async (request) => {
                sent.push([new URL(request.url).pathname, (await request.text()).length]);

                return movedAnswer();
            },
        });

        // call with a body above the resend bound and with a stream of unknown length
        const path = `${PackageMount.path(REMOTE_PACKAGE)}/notes/create`;
        const large = "x".repeat(1024 * 1024 + 1);
        const sized = await gateway.egress(
            egress(ids.space, path, {
                method: "POST",
                body: large,
                headers: { "content-length": String(large.length) },
            }),
        );
        const streamed = await gateway.egress(
            egress(ids.space, path, {
                method: "POST",
                body: new Blob([JSON.stringify({ title: "Launch" })]).stream(),
                duplex: "half",
            }),
        );

        // answer misdirected to the caller after one attempt with the whole body
        const target = `${SpaceMount.path(ids.space)}${path}`;
        expect({ statuses: [sized.status, streamed.status], sent }).toEqual({
            statuses: [421, 421],
            sent: [
                [target, large.length],
                [target, JSON.stringify({ title: "Launch" }).length],
            ],
        });
    }

    // pass an unreadable 421
    {
        // answer a 421 without a call error
        let sent = 0;
        const { gateway } = notesGateway(space, {
            sign: () => "signed",
            send: async () => {
                sent += 1;

                return new Response("misdirected request", { status: 421 });
            },
        });
        const response = await gateway.egress(
            egress(ids.space, `${PackageMount.path(REMOTE_PACKAGE)}/notes/create`, {
                method: "POST",
                body: "{}",
                headers: { "content-length": "2" },
            }),
        );

        expect({ answer: [response.status, await response.text()], sent }).toEqual({
            answer: [421, "misdirected request"],
            sent: 1,
        });
    }

    // relay an instance's OTLP export
    {
        // record each export the space observes
        const observed: [string, unknown][] = [];
        const { gateway } = notesGateway(space, {
            observe: async (signal, body) => {
                observed.push([signal, body]);
            },
        });
        const send = async (secret: string, path: string, body: string) =>
            answerOf(
                await gateway.serve(
                    new Request(`http://127.0.0.1:7470${path}`, {
                        method: "POST",
                        headers: { authorization: `Bearer ${secret}` },
                        body,
                    }),
                ),
            );

        // relay the export of the instance the secret proves, also one past a call's 1 MiB
        const large = `{"resourceSpans":[]}${" ".repeat(2 * 1024 * 1024)}`;
        expect([
            await send("tasks-secret", "/.destack/telemetry/v1/traces", '{"resourceSpans":[]}'),
            await send("tasks-secret", "/.destack/telemetry/v1/traces", large),
            await send("other", "/.destack/telemetry/v1/traces", '{"resourceSpans":[]}'),
            await send("tasks-secret", "/.destack/telemetry/v1/profiles", "{}"),
            await send("tasks-secret", "/.destack/telemetry/v1/logs", "logs"),
            observed,
        ]).toEqual([
            {},
            {},
            "UNAUTHORIZED: INSTANCE_SECRET_UNAUTHENTICATED: authentication required: the instance secret is invalid",
            "NOT_FOUND: SIGNAL_NOT_FOUND: OTLP signal at this path not found",
            "BAD_REQUEST: BODY_INVALID: 'an OTLP/JSON logs export' is invalid: not JSON",
            [
                ["traces", { resourceSpans: [] }],
                ["traces", { resourceSpans: [] }],
            ],
        ]);
    }

    // borrow a connection as a person
    {
        // borrow a key lease as whoever calls, and record what leaves the machine
        const borrowed: (string | undefined)[] = [];
        const sent: [string, string | null][] = [];
        const { gateway } = notesGateway(space, {
            borrow: async (_lent, consumer) => {
                borrowed.push(consumer.id);
                const protocol = {
                    kind: "key",
                    header: "authorization",
                    scheme: "Bearer",
                } as const;
                const material = { kind: "key", key: "person-key" } as const;

                return {
                    protocol,
                    credential: { material },
                    resource: "https://api.example.com/v1",
                };
            },
            send: async (request) => {
                sent.push([request.url, request.headers.get("authorization")]);

                return Response.json({});
            },
        });

        // call through the connection as the person, then anonymously
        const path = `/.destack/space/connection/${TOKEN_CONNECTION}/items?page=2`;
        const call = async (authentication?: Authentication) =>
            (
                await gateway.serve(
                    new Request(`http://127.0.0.1:7470${path}`),
                    authentication === undefined ? undefined : async () => authentication,
                )
            ).status;
        const statuses = [await call(personAt(space.machine.clock.now())), await call()];

        expect({ statuses, borrowed, sent }).toEqual({
            statuses: [200, 401],
            borrowed: ["user-owner"],
            sent: [["https://api.example.com/v1/items?page=2", "Bearer person-key"]],
        });
    }

    // send exchanged and signed calls
    {
        // record each call leaving the machine
        const sent: [string, string | null, string | null][] = [];
        const { gateway, tokens } = notesGateway(space, {
            sign: () => "signed",
            send: async (request) => {
                sent.push([
                    new URL(request.url).pathname,
                    request.headers.get("authorization"),
                    request.headers.get(Exchange.header),
                ]);

                return Response.json({});
            },
        });

        // call the space's package for a person under their grant, and as the installation
        const person = principal.user.reference(Scope.universe.id, "user-ada");
        const asked = {
            subject: person,
            grants: [Identifier.create("grant", space.machine.environment)],
        };
        const path = `${PackageMount.path(REMOTE_PACKAGE)}/note/get`;
        await gateway.egress(egress(ids.space, path, { headers: Exchange.ask(asked) }));
        await gateway.egress(egress(ids.space, path));

        const target = `${SpaceMount.path(ids.space)}${path}`;
        expect({ exchanged: tokens.exchanged, sent }).toEqual({
            exchanged: [
                [
                    principal.installation.reference(tasks.scope, tasks.installationId),
                    asked,
                    { audience: installationPackage.id, scope: ids.space },
                ],
            ],
            sent: [
                [target, "Bearer exchanged-1", null],
                [target, "Bearer signed", null],
            ],
        });
    }
});

/** List an installation's mounts: notes' webhook mount, none for any other. */
function notesMounts(installationId: string) {
    return installationId === ids.notes ? [PUSHES] : [];
}

test("forward a call below a scope's path at the stack to its primary, a render's to read", async () => {
    // record the calls leaving the machine
    const space = await TestSpace.open();
    await deployNotes(space, [NEWEST]);
    const sent: [string, string | null][] = [];
    const { gateway, tokens } = notesGateway(space, {
        send: async (request) => {
            sent.push([request.url, request.headers.get("authorization")]);

            return Response.json({});
        },
    });

    // call the universe's store as a person from the main and view workloads, then without a subject
    const person = {
        subject: principal.user.reference(Scope.universe.id, "user-owner"),
        grants: [],
    };
    const path = `${ScopePath.of(Scope.universe.id)}${ObjectStorePath.connect}`;
    const call = async (headers: Record<string, string>, secret?: string) => {
        const forwarded = gateway.egress(
            egress(installationPackage.name, path, { headers }, secret),
        );
        const refused = await refusal(forwarded);

        return refused === "done" ? (await forwarded).status : refused.join(": ");
    };
    const statuses = [
        await call({ ...Exchange.ask(person) }),
        await call({ ...Exchange.ask(person) }, "tasks-view-secret"),
        await call({}),
    ];

    // connect to the account store confined to the universe, a render's token reading alone
    const caller = principal.installation.reference(ids.space, tasks.installationId);
    const connect = `https://destack.cloud/${accountPackage.id}${ObjectStorePath.connect}`;
    expect({ statuses, exchanged: tokens.exchanged, sent }).toEqual({
        statuses: [
            200,
            200,
            "FORBIDDEN: SUBJECT_DENIED: scope 'universe' is forbidden: an installation cannot call it as itself",
        ],
        exchanged: [
            [caller, person, { audience: accountPackage.id }],
            [caller, person, { audience: accountPackage.id, access: "read" }],
        ],
        sent: [
            [`${connect}?scope=universe`, "Bearer exchanged-1"],
            [`${connect}?scope=universe`, "Bearer exchanged-2"],
        ],
    });
});

test("forward to the newest deployment", async () => {
    // deliver to notes' webhook mount over its two deployments, and over none
    const deployed = await openNotes(undefined, { mounts: notesMounts });
    const accepted = await deployed.gateway.serve(delivery());
    const undeployed = await openNotes([], { mounts: notesMounts });
    const refused = await undeployed.gateway.serve(delivery());

    // forward it below the installation, anonymously, to the newest deployment
    const path = `${PackageMount.path(ids.package)}/webhooks/pushes/notes`;
    expect({
        accepted: [accepted.status, deployed.runtime.forwarded],
        refused: await answerOf(refused),
    }).toEqual({
        accepted: [200, [[NEWEST.instanceId, path, null, null]]],
        refused: `SERVICE_UNAVAILABLE: DEPLOYMENT_UNAVAILABLE: deployment of installation '${ids.notes}' is unavailable: none running serves the call`,
    });
});

test("wait for a deploying installation", async () => {
    // call notes speaking its release while it has no running deployment, deployed and then still deploying
    const { gateway, space } = await openNotes([]);
    const call = async () => {
        const answered = await gateway.serve(
            new Request(
                `${InstallationMount.url("http://127.0.0.1:7470", ids.space, ids.notes)}/notes/list`,
                {
                    headers: { [VERSION_HEADER]: "2026.9.0" },
                },
            ),
            async () => personAt(space.machine.clock.now()),
        );

        return [answered.headers.get("retry-after"), await answerOf(answered)];
    };
    const deployed = await call();
    await space.database.transaction(
        async (transaction) =>
            await transaction
                .update(installation.table)
                .set({ conditions: {} })
                .where(eq(installation.table.id, ids.notes)),
    );

    // refuse the deployed installation outright, and ask a second's wait of the deploying one
    expect([deployed, await call()]).toEqual([
        [
            null,
            `SERVICE_UNAVAILABLE: DEPLOYMENT_UNAVAILABLE: deployment of installation '${ids.notes}' is unavailable: none running serves the call`,
        ],
        [
            "1",
            `SERVICE_UNAVAILABLE: DEPLOYMENT_UNAVAILABLE: deployment of installation '${ids.notes}' is unavailable: starting`,
        ],
    ]);
});

test("apply a connection's credential", async () => {
    // borrow a header from one connection and a client certificate from the other
    const sent: [
        string,
        string | null,
        string | null,
        string | null,
        string | null,
        string | undefined,
    ][] = [];
    const { gateway } = await openNotes([EARLIER, NEWEST], {
        borrow: async (lent) => {
            const api = "https://api.example.com/v1";
            if (lent.id === CERTIFICATE_CONNECTION) {
                const material = { kind: "mtls", certificate: "CERT", privateKey: "KEY" } as const;

                return { protocol: { kind: "mtls" }, credential: { material }, resource: api };
            }
            const protocol = { kind: "key", header: "authorization", scheme: "Bearer" } as const;

            return {
                protocol,
                credential: { material: { kind: "key", key: "lent-token" } },
                resource: api,
            };
        },
        send: async (request, options) => {
            sent.push([
                request.url,
                request.headers.get("authorization"),
                request.headers.get(CALLER_HEADER),
                request.headers.get(ROUTE_HEADER),
                request.headers.get("cookie"),
                options?.certificate?.certificate,
            ]);

            return Response.json({});
        },
    });

    // call both lent APIs as the instance with forged identity headers
    const call = async (id: string) => (await gateway.egress(egress(id, "/items?page=2"))).status;
    const statuses = [await call(TOKEN_CONNECTION), await call(CERTIFICATE_CONNECTION)];

    expect({ statuses, sent }).toEqual({
        statuses: [200, 200],
        sent: [
            [
                "https://api.example.com/v1/items?page=2",
                "Bearer lent-token",
                null,
                null,
                null,
                undefined,
            ],
            ["https://api.example.com/v1/items?page=2", null, null, null, null, "CERT"],
        ],
    });
});

test("resend to the right partition", async () => {
    // serve a room's calls only in the room's partition, recording each call's partition and body
    const room = "room-01996ab0-0000-7000-8000-0000000000c1";
    const reached: [string, string][] = [];
    const recording: Runtime = {
        name: "bun",
        start: async () => {},
        stop: async () => {},
        isRunning: () => true,
        exited: () => new Promise(() => {}),
        identify: () => undefined,
        deliver: async () => new Response(null, { status: 404 }),
        call: () => Promise.reject(new Error("the fixture calls no export")),
        fetch: async (_instanceId, _path, request, _caller, partition) => {
            reached.push([partition ?? "root", await request.text()]);

            // answer in the room's partition, and point any other partition there
            const misdirected = new CallError("MISDIRECTED_REQUEST", {
                reason: "PARTITION_MOVED",
                domain: "@destack/object",
                message: `'${room}' is served by partition '${room}'`,
                data: { scope: room, partition: room },
            });

            return partition === room
                ? Response.json({ posted: true })
                : Response.json(misdirected.toJSON(), { status: misdirected.status });
        },
    };
    const { gateway, space } = await openNotes([NEWEST], { runtimes: [recording] });
    const post = async (body: string, partition?: string) => {
        const headers: Record<string, string> = {
            [VERSION_HEADER]: NEWEST.release,
            "content-length": String(new TextEncoder().encode(body).length),
        };
        if (partition !== undefined) {
            headers[PARTITION_HEADER] = partition;
        }
        const response = await gateway.ingress(
            ids.notes,
            "/rooms/post",
            new Request("http://notes.test/", { method: "POST", headers, body }),
            personAt(space.machine.clock.now()),
        );

        return response.status;
    };

    // resend a call naming no partition, and send one naming the room straight there
    expect([await post("hello"), await post("hi", room), reached]).toEqual([
        200,
        200,
        [
            ["root", "hello"],
            [room, "hello"],
            [room, "hi"],
        ],
    ]);
});

test("serve S3 at the signed host", async () => {
    // record the URL and host each request reaches the space's S3 server at
    const received: (string | null)[][] = [];
    const s3 = {
        fetch: async (request: Request) => {
            received.push([request.url, request.headers.get("host")]);

            return new Response(null, { status: 204 });
        },
        serve: async () => new Response(null, { status: 500 }),
    };
    const space = await TestSpace.open();
    const gateway = openGateway(space, { s3 });

    // send each shape of an S3 request to the gateway of a machine below localhost
    const host = `s3--${ids.space}.destack.space`;
    const statuses = await Promise.all(
        [
            new Request(`http://s3--${ids.space}.localhost:4102/bucket-1/notes.txt`),
            new Request("https://eu-central--platform.destack.computer/bucket-1/notes.txt", {
                headers: { forwarded: `host=${host};proto=https` },
            }),
            new Request(`https://${host}/bucket-1/notes.txt`),
        ].map(async (request) => (await gateway.serve(request)).status),
    );

    expect([statuses, received]).toEqual([
        [204, 204, 204],
        [
            [`http://s3--${ids.space}.localhost:4102/bucket-1/notes.txt`, null],
            [`https://${host}/bucket-1/notes.txt`, host],
            [`https://${host}/bucket-1/notes.txt`, null],
        ],
    ]);
});

/** Open the fixture's space, its resources' entitlements set as a test says. */
async function open() {
    const fixture = await TestSpace.open();

    // record each exceeded resource on the space's row, as its machine's placement does
    const states = new Map<SpaceResource, "within" | "blocked">();
    const entitlement = async (target: SpaceResource, state: "within" | "blocked") => {
        states.set(target, state);
        const exceeded = Object.fromEntries(
            [...states]
                .filter(([, value]) => value === "blocked")
                .map(([name, value]) => [name, `${name} is ${value}`]),
        );
        await fixture.database.transaction(
            async (transaction) =>
                await transaction
                    .update(accountObject.space.table)
                    .set({ exceeded })
                    .where(eq(accountObject.space.table.id, ids.space)),
        );
    };

    return { fixture, entitlement };
}

/** A runtime answering every call its instances serve. */
const runtime: Runtime = {
    name: "bun",
    start: async () => {},
    stop: async () => {},
    isRunning: () => true,
    exited: () => new Promise(() => {}),
    identify: () => undefined,
    fetch: async () => new Response(null, { status: 200 }),
    deliver: () => Promise.reject(new Error("the fixture delivers nothing")),
    call: () => Promise.reject(new Error("the fixture calls no export")),
};

/** Call notes through the fixture space's gateway as a person, as its origin hands calls in. */
async function route(fixture: TestSpace) {
    await deployNotes(fixture, [
        {
            instanceId: schema
                .identifier("instance")
                .parse("instance-01996ab0-0000-7000-8000-0000000000c3"),
            release: "2026.10.0",
            status: "active",
        },
    ]);
    const gateway = openGateway(fixture, { runtimes: [runtime] });
    const now = fixture.machine.clock.now();
    const person: Authentication = {
        caller: Caller.of(principal.user.reference(Scope.universe.id, "user-owner")),
        credential: {
            kind: "session",
            id: "fixture",
            audience: ids.package,
            verifiedAt: now,
            expiresAt: now + 60 * 60_000,
        },
    };

    return () =>
        gateway.ingress(
            ids.notes,
            "/notes/list",
            new Request("http://notes.test/", { headers: { [VERSION_HEADER]: "2026.10.0" } }),
            person,
        );
}

/** Pass a burst of 20 requests, then read the refusal of the next. */
async function exhaust(call: () => Promise<unknown>) {
    for (let request = 0; request < 20; request++) {
        await call();
    }

    return refusal(call());
}

test("limit requests over compute", async () => {
    // block compute and pass a burst of 20 requests
    const { fixture, entitlement } = await open();
    await entitlement("compute", "blocked");
    const call = await route(fixture);
    const refused = await exhaust(call);

    // bring it within the plan and pass more than a burst
    await entitlement("compute", "within");
    for (let request = 0; request < 30; request++) {
        await call();
    }

    expect(refused).toEqual([
        "TOO_MANY_REQUESTS",
        "RATE_EXHAUSTED",
        `space '${ids.space}' exceeds its 'compute' entitlement and is rate-limited`,
    ]);
});

test("limit requests over network", async () => {
    // block the bucket alone and pass more than a burst
    const { fixture, entitlement } = await open();
    await entitlement("bucket", "blocked");
    const call = await route(fixture);
    for (let request = 0; request < 30; request++) {
        await call();
    }

    // block the network and call a burst
    await entitlement("bucket", "within");
    await entitlement("network", "blocked");
    const refused = await exhaust(call);

    expect(refused).toEqual([
        "TOO_MANY_REQUESTS",
        "RATE_EXHAUSTED",
        `space '${ids.space}' exceeds its 'network' entitlement and is rate-limited`,
    ]);
});

/** The external API the workload calls through its connection. */
const github = defineConnection({
    name: "github",
    spec: { resource: "https://api.github.test/v3" },
});

/** The key the connection has, which only the upstream API sees. */
const KEY = "ghp_lent0123456789";

test("lend a connection's key", async () => {
    // create a key connection of a space placed in an account's primary, bound to the notes installation, all in the space's world
    const space = await TestSpace.open();
    const world = space.simulation.environment("test");
    const { environment } = space.machine;
    const primary = await TestConnection.open({ simulation: space.simulation });
    onTestFinished(() => primary.close());
    const spaceId = schema.identifier("space").parse(Identifier.create("space", space.environment));
    const placed = await primary.place(spaceId);
    const connections = await TestConnection.open({
        primary: { ...primary.primary(spaceId), space: spaceId, enclosing: placed },
        simulation: primary.simulation,
    });
    onTestFinished(() => connections.close());

    // follow the primary's replicas up to its head, then create the connection as the owner
    connections.follow();
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const head = await primary.database.log.position();
    await new ReplicaSet(connections.database).wait(primary.scope.id, head, following.signal);
    const created = await connections.objects
        .mutate(connections.context().access(), {
            id: RequestId.create(environment),
            calls: [
                connection.call("create", {
                    scope: connections.scope.id,
                    ...github.provision(),
                    name: github.name,
                    protocol: { kind: "key", header: "authorization", scheme: "token" },
                }),
            ],
        })
        .then(([written]) => written);
    await connections.objects.mutate(connections.context().access(), {
        id: RequestId.create(environment),
        calls: [
            connection.call("rotate", {
                scope: connections.scope.id,
                id: created.id,
                material: { kind: "key", key: KEY },
            }),
        ],
    });
    const notes = principal.installation.reference(spaceId, ids.notes);
    await connections.bind(connections.scope.id, notes, [created.id]);
    await connections.control();

    // run an instance of the space binding the connection, addressed at its identifier
    const boundResource: WorkloadResource = {
        id: ResourceId.parse(created.id),
        scope: spaceId,
        kind: ConnectionKind.name,
        spec: github.spec,
        reference: created.id,
        packageId: ids.package,
        name: github.name,
        provider: EGRESS_PROVIDER,
    };
    // identify the instance by the secret its start mints
    const secrets: string[] = [];
    const spec: InstanceSpec = {
        code: "image",
        settings: {},
        instanceId: schema
            .identifier("instance")
            .parse("instance-01996ab0-0000-7000-8000-0000000000c2"),
        installationId: ids.notes,
        name: "notes",
        scope: spaceId,
        deploymentId: schema
            .identifier("deployment")
            .parse("deployment-01996ab0-0000-7000-8000-0000000000c3"),
        build: await fixtureBuild(ids.package, "2026.9.0", world.crypto),
        image: Digest.parse("d".repeat(64)),
        output: "bun",
        workload: "main",
        kind: "call",
        sandbox: {},
        directories: [],
        served: [],
        installations: [],
        resources: [boundResource],
    };

    // route the egress through the connection's lender to a recording upstream
    const upstream: [string, string | null, string | null][] = [];
    const lender: Runtime = {
        name: "bun",
        identify: (secret) => (secrets.includes(secret) ? spec : undefined),
        isRunning: () => true,
        exited: () => new Promise(() => {}),
        start: () => Promise.reject(new Error("the fixture starts no instance")),
        stop: () => Promise.reject(new Error("the fixture stops no instance")),
        fetch: () => Promise.reject(new Error("the fixture serves no call")),
        deliver: () => Promise.reject(new Error("the fixture delivers nothing")),
        call: () => Promise.reject(new Error("the fixture calls no export")),
    };
    const gateway = openGateway(space, {
        runtimes: [lender],
        tokens: new RecordingTokenExchange(world),
        borrow: (lent, consumer) =>
            connections.as(consumer).connection.lease({ scope: lent.scope, id: lent.id }),
        send: async (request) => {
            upstream.push([
                request.url,
                request.headers.get("authorization"),
                request.headers.get("x-api-key"),
            ]);

            return Response.json({ issues: [] });
        },
    });
    const host = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => gateway.egress(request),
    });
    onTestFinished(() => host.stop(true));

    // bind the resource at start and call it over loopback as the workload
    const start = await InstanceSpec.start(spec, {
        egress: `http://127.0.0.1:${host.url.port}${Egress.path}`,
        url: `http://127.0.0.1:${host.url.port}/installation`,
        universe: "https://destack.test",
        telemetry: { delay: 5000 },
        identity: await testKeys(space.machine.environment),
        random: space.machine.environment.random,
        development: null,
    });
    secrets.push(start.secret);
    const githubBinding = present(start.bindings[github.name], "the resource's binding");
    const connector = present(github.connectors[EGRESS_PROVIDER], "the connection connector");
    const client = await connector.connect(githubBinding, github, testHost());
    const answered = await client.fetch("/repos/example/app/issues?state=open");
    const seen = JSON.stringify([start, await answered.json(), [...answered.headers]]);

    // call it again as the installation's code in its store, through the same egress
    const stored = await gateway.send(
        {
            ...EgressCaller.of(spec),
            runs: {
                kind: "store",
                revisionId: Identifier.create("installation-revision", testHost()),
            },
        },
        new Request(
            `http://egress.localhost${Egress.path}/${boundResource.reference}/repos/example/app/issues`,
        ),
    );

    expect({
        upstream,
        status: [answered.status, stored.status],
        isKeySeen: seen.includes(KEY),
    }).toEqual({
        upstream: [
            [
                "https://api.github.test/v3/repos/example/app/issues?state=open",
                `token ${KEY}`,
                null,
            ],
            ["https://api.github.test/v3/repos/example/app/issues", `token ${KEY}`, null],
        ],
        status: [200, 200],
        isKeySeen: false,
    });
});

/** The package of a universe service. */
const ACCOUNT_PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f1");

/** A space another machine serves. */
const example = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000f3");

/** Another package than the notes installation's. */
const OTHER_PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f2");

/** An installation binding of the calling workload, with an address. */
const binding = (name: string, address: string, packageId: PackageId): WorkloadResource => ({
    id: ResourceId.parse(`installation-01996ab0-0000-7000-8000-0000000000${name}`),
    scope: ids.space,
    kind: "installation",
    spec: { package: packageId },
    reference: address,
    packageId: OTHER_PACKAGE,
    name,
    provider: "http",
});

/** An instance of the notes installation running its release's build. */
async function notesInstance(crypto: Crypto): Promise<InstanceSpec> {
    return {
        code: "image",
        settings: {},
        instanceId: schema
            .identifier("instance")
            .parse("instance-01996ab0-0000-7000-8000-0000000000e1"),
        installationId: ids.notes,
        name: "notes",
        scope: ids.space,
        deploymentId: schema
            .identifier("deployment")
            .parse("deployment-01996ab0-0000-7000-8000-0000000000e3"),
        build: await fixtureBuild(ids.package, "2026.9.0", crypto),
        image: Digest.parse("d".repeat(64)),
        output: "bun",
        workload: "main",
        kind: "call",
        sandbox: {},
        directories: [],
        served: [],
        installations: [],
        resources: [],
    };
}

test("resolve workload addresses", async () => {
    // install the notes package in the space as its owner
    const fixture = await TestSpace.open();
    await fixture.serve();
    const notesBuild = await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto);
    const notes = await fixture.install(notesBuild);

    // create the example space on another machine of the account, which publishes its endpoint
    const exampleMachine = await fixture.universe.enroll(
        fixture.owner,
        ids.account,
        "https://example.machine.test",
    );
    await fixture.owner.client(accountPackage).space.create({
        accountId: ids.account,
        id: example,
        name: "example",
        title: "example",
        machine: exampleMachine.id,
    });
    await fixture.universe.simulation.idle();
    await fixture.simulation.idle();

    // route with a package the space's store serves
    const gateway = openGateway(fixture, { packages: [objectPackage] });
    const peer = "board";
    const unbound = "unbound";
    const run: InstanceSpec = {
        code: "image",
        settings: {},
        instanceId: schema
            .identifier("instance")
            .parse("instance-01996ab0-0000-7000-8000-0000000000e1"),
        installationId: notes,
        name: "notes",
        scope: ids.space,
        deploymentId: schema
            .identifier("deployment")
            .parse("deployment-01996ab0-0000-7000-8000-0000000000e3"),
        image: IMAGE,
        build: await fixtureBuild(ids.package, "2026.9.0", fixture.machine.environment.crypto),
        output: "bun",
        workload: "main",
        kind: "call",
        sandbox: {},
        directories: [],
        served: [],
        installations: [
            {
                packageId: OTHER_PACKAGE,
                name: "board",
                package: OTHER_PACKAGE,
                installation: peer,
                scope: example,
            },
        ],
        resources: [
            binding("a1", "notes", ids.package),
            binding("a3", "notes.work.example", ids.package),
            binding("a4", "@destack/account", ACCOUNT_PACKAGE),
        ],
    };
    const resolve = async (address: string, path = "/notes/list", resources = run.resources) => {
        const resolved = gateway.resolve({ ...EgressCaller.of(run), resources }, address, path);
        const refused = await refusal(resolved);
        if (refused !== "done") {
            return refused.join(": ");
        }

        // compare an in-process route by its fetch's kind
        const local = await resolved;

        return "fetch" in local ? { ...local, fetch: typeof local.fetch } : local;
    };

    // refuse every address the workload is not bound to, other than its own installation's
    const now = fixture.machine.clock.now();
    const exampleAt = new URL((await fixture.machine.directory.locate(example, now)).url).origin;
    const spaceAt = new URL((await fixture.machine.directory.locate(ids.space, now)).url).origin;
    const notesMount = PackageMount.path(ids.package);
    const boardMount = PackageMount.path(OTHER_PACKAGE);
    expect([
        await resolve(`notes--${ids.space}`, `${notesMount}${ObjectStorePath.connect}`, []),
        await resolve(`notes--${ids.space}`, `${notesMount}/notes/list`, []),
        await resolve(`${peer}--${example}`, `${boardMount}/notes/list`),
        await resolve(`${peer}--${example}`, "/notes/list"),
        await resolve(`${unbound}--${example}`, `${boardMount}/notes/list`),
        await resolve(`${unbound}--${example}`, `${boardMount}${ObjectStorePath.connect}`),
        await resolve(`${peer}--${ids.space}`, `${boardMount}${ObjectStorePath.connect}`),
        await resolve("@destack/object"),
        await resolve(example, `/${ACCOUNT_PACKAGE}/accounts/list`),
        await resolve("notes"),
        await resolve("notes.work.example"),
        await resolve("@destack/account"),
        await resolve("tasks"),
        await resolve("notes", "/notes/list", [binding("a5", "notes", OTHER_PACKAGE)]),
    ]).toEqual([
        {
            kind: "installation",
            scope: ids.space,
            installationId: notes,
            audience: ids.package,
            path: `${notesMount}${ObjectStorePath.connect}`,
        },
        {
            kind: "installation",
            scope: ids.space,
            installationId: notes,
            audience: ids.package,
            path: `${notesMount}/notes/list`,
        },
        {
            kind: "remote",
            scope: example,
            url: `${exampleAt}/spaces/${example}/installations/${peer}`,
            audience: installationPackage.id,
        },
        `NOT_FOUND: PACKAGE_MOUNT_NOT_FOUND: package mount '/notes/list' of installation '${peer}' not found`,
        `FORBIDDEN: INSTALLATION_DENIED: installation '${unbound}' is forbidden: unbound`,
        {
            kind: "remote",
            scope: example,
            url: `${exampleAt}/spaces/${example}/installations/${unbound}`,
            audience: installationPackage.id,
        },
        {
            kind: "remote",
            scope: ids.space,
            url: `${spaceAt}/spaces/${ids.space}/installations/${peer}`,
            audience: installationPackage.id,
        },
        { kind: "package", audience: objectPackage.id, fetch: "function" },
        {
            kind: "remote",
            scope: example,
            url: `${exampleAt}/spaces/${example}`,
            audience: installationPackage.id,
        },
        {
            kind: "installation",
            scope: ids.space,
            installationId: notes,
            audience: ids.package,
            path: `${notesMount}/notes/list`,
        },
        `NOT_FOUND: INSTALLATION_NOT_FOUND: installation 'notes.work.example' of '${ids.package}' in '${ids.space}' not found`,
        {
            kind: "universe",
            url: `https://destack.cloud/${ACCOUNT_PACKAGE}`,
            audience: ACCOUNT_PACKAGE,
        },
        "FORBIDDEN: ADDRESS_DENIED: 'tasks' is forbidden: unbound",
        `NOT_FOUND: INSTALLATION_NOT_FOUND: installation 'notes' of '${OTHER_PACKAGE}' in '${ids.space}' not found`,
    ]);
});

test("stamp telemetry by installation", async () => {
    // route with an observer recording what it receives
    const fixture = await TestSpace.open();
    const received: unknown[] = [];
    const gateway = openGateway(fixture, {
        observe: async (...exported) => {
            received.push(exported);
        },
    });

    // relay an export of the instance, then one claiming another installation
    const run = await notesInstance(fixture.machine.environment.crypto);
    const own = { key: "service.name", value: { stringValue: "notes" } };
    const forged = {
        key: "destack.installation.id",
        value: { stringValue: "installation-forged" },
    };
    await gateway.telemetry(run, "logs", {
        resourceLogs: [{ resource: { attributes: [own] }, scopeLogs: [] }],
    });
    const refused = await refusal(
        gateway.telemetry(run, "logs", {
            resourceLogs: [{ resource: { attributes: [forged, own] }, scopeLogs: [] }],
        }),
    );

    // stamp the instance's installation, instance and build, and refuse the claimed emitter
    expect({ received, refused }).toEqual({
        received: [
            [
                "logs",
                {
                    resourceLogs: [
                        {
                            resource: {
                                attributes: [
                                    own,
                                    {
                                        key: "destack.installation.id",
                                        value: { stringValue: ids.notes },
                                    },
                                    {
                                        key: "service.instance.id",
                                        value: { stringValue: run.instanceId },
                                    },
                                    {
                                        key: "destack.build.manifest",
                                        value: { stringValue: await run.build.digest() },
                                    },
                                ],
                            },
                            scopeLogs: [],
                        },
                    ],
                },
            ],
        ],
        refused: [
            "FORBIDDEN",
            "EMITTER_ATTRIBUTE_DENIED",
            "export emitter 'destack.installation.id' is forbidden: only the receiver can record an export's emitter",
        ],
    });
});

/** Bind a connection to an API, addressed at its own identifier. */
function connectionResource(id: string, api: string): WorkloadResource {
    return {
        id: ResourceId.parse(id),
        scope: ids.space,
        kind: ConnectionKind.name,
        spec: { resource: api, scopes: [] },
        reference: id,
        packageId: ids.package,
        name: "api",
        provider: EGRESS_PROVIDER,
    };
}

test("resolve bound connections", async () => {
    // route with a lender recording what it lends
    const fixture = await TestSpace.open();
    const lent: [string, string | undefined][] = [];
    const lending = openGateway(fixture, {
        borrow: async (reference, consumer) => {
            lent.push([reference.id, consumer.id]);
            const material = { kind: "key", key: "key" } as const;
            const protocol = { kind: "key", header: "x-api-key" } as const;

            return { protocol, credential: { material }, resource: "https://unused.test" };
        },
    });

    // bind two connections to two APIs
    const first = connectionResource(
        "connection-01996ab0-0000-7000-8000-0000000000c2",
        "https://api.example.com/v1",
    );
    const second = connectionResource(
        "connection-01996ab0-0000-7000-8000-0000000000c3",
        "https://api.other.com",
    );
    const run = {
        ...(await notesInstance(fixture.machine.environment.crypto)),
        resources: [first, second],
    };
    const lend = async (address: string) => {
        const destination = await lending.resolve(EgressCaller.of(run), address, "/items");
        if (destination.kind !== "external") {
            throw new TypeError("a bound connection resolves to its external API");
        }
        const borrowed = await destination.lend(new Request(`${destination.url}/items`));

        return borrowed.request.url;
    };
    const unbound = "connection-01996ab0-0000-7000-8000-0000000000c4";

    expect({
        resolved: [await lend(first.reference), await lend(second.reference)],
        unbound: await refusal(lending.resolve(EgressCaller.of(run), unbound, "/items")),
        lent,
    }).toEqual({
        resolved: ["https://api.example.com/v1/items", "https://api.other.com/items"],
        unbound: ["FORBIDDEN", "ADDRESS_DENIED", `'${unbound}' is forbidden: unbound`],
        lent: [
            [first.id, run.installationId],
            [second.id, run.installationId],
        ],
    });
});
