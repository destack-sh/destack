import { Caller, CALLER_HEADER, principal, type Authentication } from "@destack/access";
import * as accountObject from "@destack/account/object";
import { installation } from "@destack/installation/object";
import {
    Egress,
    InstallationMount,
    ObjectStorePath,
    PackageMount,
    ScopePath,
    VERSION_HEADER,
} from "@destack/object";
import objectPackage from "@destack/object/package";
import accountPackage from "@destack/account/package";
import { PackageId } from "@destack/package";
import { ConnectionKind } from "@destack/connection/declare";
import connectionPackage from "@destack/connection/client";
import { Exchange } from "@destack/access/token";
import { ResourceId } from "@destack/resource";
import { EgressCaller, type WorkloadResource } from "../runtime/runtime.ts";
import { PARTITION_HEADER, ROUTE_HEADER } from "@destack/object/workload";
import installationPackage from "@destack/installation/package";
import { present, schema } from "@destack/schema";
import { Failure } from "@destack/error";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { eq } from "@destack/db";
import { ids, TestSpace } from "../test/space.ts";
import { TestRuntime } from "../test/runtime.ts";
import { CONNECTION, VAULT } from "../test/home.ts";
import { JOTTER, JOTTER_BINDING, PUSHES, TODO, TestRelease } from "../test/release.ts";

/** Read a gateway's answer: its status and JSON once it succeeds, else its failure. */
async function answerOf(answering: Response | Promise<Response>): Promise<unknown> {
    // read a thrown refusal, a failed answer, or the JSON
    const answered = Promise.resolve(answering);
    const refused = await refusal(answered);
    if (refused !== "done") {
        return refused.join(": ");
    }
    const response = await answered;
    if (!response.ok) {
        const failure = await Failure.read(response);

        return [response.status, [failure.code, failure.reason, failure.message].join(": ")];
    }

    return [response.status, await response.json()];
}

/** A person's verified call toward jotter, as a page's origin hands it. */
function personAt(now: number): Authentication {
    return {
        caller: Caller.of(principal.user.reference(Scope.universe.id, "user-owner")),
        credential: {
            kind: "session",
            id: "fixture",
            audience: JOTTER.id,
            verifiedAt: now,
            expiresAt: now + 60_000,
        },
    };
}

/** Serve jotter at two releases: the first drains for todo, which pins it. */
async function openJotter(serve?: ConstructorParameters<typeof TestRuntime>[0]["serve"]) {
    // run the space's instances on one test runtime
    let recording: TestRuntime | undefined;
    const space = await TestSpace.open({
        runtime: (machine) =>
            (recording ??= new TestRuntime({
                ...machine,
                ...(serve === undefined ? {} : { serve }),
            })),
    });
    const runtime = present(recording, "the space's runtime");
    const gateway = async () => await (await space.space).gateway();

    // install jotter, then todo calling it, then the release serving only callers since itself
    const { crypto } = space.environment;
    const first = await TestRelease.of(JOTTER, crypto);
    const jotter = await space.install(first);
    const requiring = { resources: [JOTTER_BINDING], requires: [JOTTER] };
    const todo = await space.install(await TestRelease.of(TODO, crypto, requiring), {
        builds: [first],
    });
    const second = { ...JOTTER, version: "2026.10.0" };
    await space.update(await TestRelease.of(second, crypto, { since: second.version }));

    return { space, runtime, gateway, jotter, todo };
}

test("serve jotter's ingress", async () => {
    // serve jotter at both releases
    const { space, gateway, runtime, jotter } = await openJotter();
    const earlier = await space.instance(jotter, "2026.9.0");
    const newest = await space.instance(jotter, "2026.10.0");
    const { traffic } = space.machine;
    traffic.take();

    // call jotter as a person speaking a release
    const authentication = personAt(space.machine.clock.now());
    const ingress = async (version?: string) =>
        (await gateway()).ingress(
            jotter,
            "/notes/list",
            new Request("http://notes.test/", {
                headers: version === undefined ? {} : { [VERSION_HEADER]: version },
            }),
            authentication,
        );
    const call = (version?: string) => answerOf(ingress(version));

    // route each caller's version to the deployment serving it, as the person
    const unserved = `SERVICE_UNAVAILABLE: DEPLOYMENT_UNAVAILABLE: deployment of installation '${jotter}' is unavailable: none running serves the call`;
    expect([
        await call("2026.8.0"),
        await call("2026.9.0"),
        await call("2026.10.0"),
        await call("2026.11.0"),
        await call(),
        await call("next"),
        runtime.forwarded.map(([, , caller]) => caller),
    ]).toEqual([
        [200, { instanceId: earlier }],
        [200, { instanceId: earlier }],
        [200, { instanceId: newest }],
        unserved,
        "BAD_REQUEST: VERSION_INVALID: requires Destack-Version",
        "BAD_REQUEST: VERSION_INVALID: invalid Destack-Version: next",
        ["user-owner", "user-owner", "user-owner"],
    ]);

    // count each request, and each response's bytes as its caller reads them
    traffic.take();
    const read = traffic.countEgress(ids.space, jotter, await ingress("2026.9.0"));
    const unread = traffic.countEgress(ids.space, jotter, await ingress("2026.9.0"));
    const body = await read.text();
    const first = traffic.take();
    const rest = await unread.text();
    const second = traffic.take();
    const counted = { scope: ids.space, installation: jotter, cpuMilliseconds: 0, ingress: 0 };
    const bytes = new TextEncoder().encode(body).byteLength;
    expect({ first, second, third: traffic.take(), isSame: rest === body }).toEqual({
        first: [{ ...counted, requests: 2, egress: bytes }],
        second: [{ ...counted, requests: 0, egress: bytes }],
        third: [],
        isSame: true,
    });

    // refuse an origin whose installation name the space has none of
    const origin = new Request("http://nots--space--example.localhost/");
    expect(await answerOf((await gateway()).serve(origin))).toEqual([
        404,
        "NOT_FOUND: INSTALLATION_NOT_FOUND: installation 'nots' served by this machine in this space not found",
    ]);
});

/** The egress the calling instance sends its calls below. */
const EGRESS = "http://127.0.0.1:7470/.destack/workload/egress";

/** Call an address below the egress as an instance, by its secret, with forged identity headers. */
function egress(
    secret: string,
    address: string,
    path: string,
    init: Omit<RequestInit, "headers"> & { readonly headers?: Record<string, string> } = {},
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

test("send todo's egress", async () => {
    // serve jotter at both releases, called by todo
    const { space, gateway, runtime, jotter, todo } = await openJotter();
    const secret = await space.instance(todo, "2026.9.0");
    const call = async (bearer: string, address: string, path: string) => {
        const body = JSON.stringify({ scope: ids.space });
        const request = {
            method: "POST",
            body,
            headers: { "content-length": String(body.length) },
        };

        return await answerOf((await gateway()).egress(egress(bearer, address, path, request)));
    };

    // call the bound jotter, the object package and the space's stack, and refuse an unknown secret
    const stack = `${PackageMount.path(installationPackage.id)}/installation/findMany`;
    const answers = [
        await call(secret, "jotter", "/notes/list"),
        await call(secret, "@destack/object", "/invitation/findMany"),
        await call(secret, ids.space, stack),
        await call("other", "jotter", "/notes/list"),
    ];

    // forward to the newest jotter as todo without the forged headers, and reach each package's router
    const newest = await space.instance(jotter, "2026.10.0");
    const caller = principal.installation.reference(ids.space, todo).id;
    expect({ answers, forwarded: runtime.forwarded }).toEqual({
        answers: [
            [200, { instanceId: newest }],
            [404, "NOT_FOUND: ROUTE_NOT_FOUND: route 'POST' '/invitation/findMany' not found"],
            [404, "NOT_FOUND: ROUTE_NOT_FOUND: route 'POST' '/installation/findMany' not found"],
            "UNAUTHORIZED: INSTANCE_SECRET_UNAUTHENTICATED: authentication required: the instance secret is invalid",
        ],
        forwarded: [[newest, `${PackageMount.path(JOTTER.id)}/notes/list`, caller, null]],
    });
});

test("deliver to the newest deployment", async () => {
    // deliver to jotter's webhook mount below its installation, as a sender posts it
    const { space, gateway, runtime, jotter } = await openJotter();
    const mount = InstallationMount.url("http://127.0.0.1:7470", ids.space, jotter);
    const path = `${PackageMount.path(JOTTER.id)}${PUSHES.path}/notes`;
    const delivery = new Request(`${mount}${path}`, { method: "POST", body: "{}" });
    const accepted = await (await gateway()).serve(delivery);

    // forward it anonymously to the newest deployment
    const newest = await space.instance(jotter, "2026.10.0");
    expect([accepted.status, runtime.forwarded]).toEqual([200, [[newest, path, null, null]]]);
});

test("wait for a deploying installation", async () => {
    // call jotter speaking a release none serves, once deployed and once deploying again
    const { space, gateway, jotter } = await openJotter();
    const mount = InstallationMount.url("http://127.0.0.1:7470", ids.space, jotter);
    const headers = { [VERSION_HEADER]: "2026.11.0" };
    const person = async () => personAt(space.machine.clock.now());
    const call = async () => {
        const request = new Request(`${mount}/notes/list`, { headers });
        const answered = await (await gateway()).serve(request, person);

        return [answered.headers.get("retry-after"), await answerOf(answered)];
    };
    const deployed = await call();
    await space.database.transaction(
        async (transaction) =>
            await transaction
                .update(installation.table)
                .set({ conditions: {} })
                .where(eq(installation.table.id, jotter)),
    );

    // refuse the deployed installation outright, and ask a second's wait of the deploying one
    expect([deployed, await call()]).toEqual([
        [
            null,
            [
                503,
                `SERVICE_UNAVAILABLE: DEPLOYMENT_UNAVAILABLE: deployment of installation '${jotter}' is unavailable: none running serves the call`,
            ],
        ],
        [
            "1",
            [
                503,
                `SERVICE_UNAVAILABLE: DEPLOYMENT_UNAVAILABLE: deployment of installation '${jotter}' is unavailable: starting`,
            ],
        ],
    ]);
});

test("refuse calls to another partition", async () => {
    // record every call reaching the installation's root instance
    const room = "room-01996ab0-0000-7000-8000-0000000000c1";
    const reached: [string, string][] = [];
    const { space, gateway, jotter } = await openJotter(async (_instanceId, request) => {
        reached.push([new URL(request.url).search, await request.text()]);

        return Response.json({ posted: true });
    });
    const post = async (body: string, options: { partition?: string; search?: string } = {}) => {
        const headers: Record<string, string> = {
            [VERSION_HEADER]: "2026.10.0",
            "content-length": String(new TextEncoder().encode(body).length),
            ...(options.partition === undefined ? {} : { [PARTITION_HEADER]: options.partition }),
        };
        const response = await (
            await gateway()
        ).ingress(
            jotter,
            "/rooms/post",
            new Request(`http://notes.test/${options.search ?? ""}`, {
                method: "POST",
                headers,
                body,
            }),
            personAt(space.machine.clock.now()),
        );

        return response.status;
    };

    // accept calls without a header or with the space, whatever the query says, and refuse others
    expect([
        await post("hello"),
        await post("space-call", { partition: space.id }),
        await post("query-call", { search: "?partition=anything" }),
        await refusal(post("wrong-partition", { partition: room })),
        reached,
    ]).toEqual([
        200,
        200,
        200,
        [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            `partition '${room}' is invalid: space '${space.id}' has one partition`,
        ],
        [
            ["", "hello"],
            ["", "space-call"],
            ["?partition=anything", "query-call"],
        ],
    ]);
});

test("serve S3 at the signed host", async () => {
    // send each shape of an S3 request to the gateway of a machine below localhost
    const { gateway } = await openJotter();
    const host = `s3--${ids.space}.destack.space`;
    const answers = await Promise.all(
        [
            new Request(`http://s3--${ids.space}.localhost:4102/bucket-1/notes.txt`),
            new Request("https://eu-central--platform.destack.computer/bucket-1/notes.txt", {
                headers: { forwarded: `host=${host};proto=https` },
            }),
            new Request(`https://${host}/bucket-1/notes.txt`),
        ].map(async (request) => {
            const answered = await (await gateway()).serve(request);
            const body = await answered.text();

            return [answered.status, body.replace(/<RequestId>\w+<\/RequestId>/u, "")];
        }),
    );

    // reach the space's S3 server at each, which refuses the unsigned request
    const denied =
        '<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>request is forbidden: missing signature</Message><Resource>/bucket-1/notes.txt</Resource></Error>';
    expect(answers).toEqual([
        [403, denied],
        [403, denied],
        [403, denied],
    ]);
});

/** Pass a burst of 20 requests, then read the refusal of the next. */
async function exhaust(call: () => Promise<unknown>) {
    for (let request = 0; request < 20; request++) {
        await call();
    }

    return refusal(call());
}

/** Serve jotter to a person, with a verb that sets each space resource within or over its plan. */
async function openLimits() {
    const { space, gateway, jotter } = await openJotter();

    // record each exceeded resource on the space's row, as its machine's placement does
    const states = new Map<accountObject.SpaceResource, "within" | "blocked">();
    const entitle = async (target: accountObject.SpaceResource, state: "within" | "blocked") => {
        states.set(target, state);
        const exceeded = Object.fromEntries(
            [...states]
                .filter(([, value]) => value === "blocked")
                .map(([name, value]) => [name, `${name} is ${value}`]),
        );
        await space.database.transaction(
            async (transaction) =>
                await transaction
                    .update(accountObject.space.table)
                    .set({ exceeded })
                    .where(eq(accountObject.space.table.id, ids.space)),
        );
    };

    // call jotter's newest release as a person, as the origin hands calls in
    const call = async () =>
        (await gateway()).ingress(
            jotter,
            "/notes/list",
            new Request("http://notes.test/", { headers: { [VERSION_HEADER]: "2026.10.0" } }),
            personAt(space.machine.clock.now()),
        );

    return { entitle, call };
}

test("limit requests over compute", async () => {
    // block compute and pass a burst of 20 requests
    const { entitle, call } = await openLimits();
    await entitle("compute", "blocked");
    const refused = await exhaust(call);

    // bring it within the plan and pass more than a burst
    await entitle("compute", "within");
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
    const { entitle, call } = await openLimits();
    await entitle("bucket", "blocked");
    for (let request = 0; request < 30; request++) {
        await call();
    }

    // block the network and call a burst
    await entitle("bucket", "within");
    await entitle("network", "blocked");
    const refused = await exhaust(call);

    expect(refused).toEqual([
        "TOO_MANY_REQUESTS",
        "RATE_EXHAUSTED",
        `space '${ids.space}' exceeds its 'network' entitlement and is rate-limited`,
    ]);
});

/** The package of a universe service. */
const ACCOUNT_PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f1");

/** A space another machine serves. */
const EXAMPLE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000f3");

/** Another package than jotter. */
const OTHER_PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f2");

/** Bind an installation of a package at an address. */
function bindingOf(name: string, address: string, packageId: PackageId): WorkloadResource {
    return {
        id: ResourceId.parse(`installation-01996ab0-0000-7000-8000-0000000000${name}`),
        scope: ids.space,
        kind: "installation",
        spec: { package: packageId },
        reference: address,
        packageId: OTHER_PACKAGE,
        name,
        provider: "http",
    };
}

test("resolve workload addresses", async () => {
    // serve jotter, and create the example space on another machine of the account
    const { space, gateway, runtime, jotter } = await openJotter();
    const exampleMachine = await space.universe.enroll(
        space.owner,
        ids.account,
        "https://example.machine.test",
    );
    await space.owner.client(accountPackage).space.create({
        accountId: ids.account,
        id: EXAMPLE,
        name: "example",
        title: "example",
        machine: exampleMachine.id,
    });
    await space.universe.simulation.idle();
    await space.simulation.idle();

    // resolve as jotter's newest instance, bound to a board of the example space and to the given resources
    const newest = await space.instance(jotter, "2026.10.0");
    const run = present(
        runtime.started.find((each) => each.instanceId === newest),
        "jotter's run",
    );
    const peer = "board";
    const unbound = "unbound";
    const installations = [
        {
            packageId: OTHER_PACKAGE,
            name: peer,
            package: OTHER_PACKAGE,
            installation: peer,
            scope: EXAMPLE,
        },
    ];
    const resources = [
        bindingOf("a1", "jotter", JOTTER.id),
        bindingOf("a3", "jotter.work.example", JOTTER.id),
        bindingOf("a4", "@destack/account", ACCOUNT_PACKAGE),
    ];
    const resolve = async (address: string, path = "/notes/list", bound = resources) => {
        const caller = { ...EgressCaller.of({ ...run, installations }), resources: bound };
        const resolved = (await gateway()).resolve(caller, address, path);
        const refused = await refusal(resolved);
        if (refused !== "done") {
            return refused.join(": ");
        }

        // compare an in-process route by its fetch's kind
        const local = await resolved;

        return "fetch" in local ? { ...local, fetch: typeof local.fetch } : local;
    };

    // refuse every address the workload is not bound to, other than its own installation's
    const now = space.machine.clock.now();
    const exampleAt = new URL((await space.machine.directory.locate(EXAMPLE, now)).url).origin;
    const spaceAt = new URL((await space.machine.directory.locate(ids.space, now)).url).origin;
    const jotterMount = PackageMount.path(JOTTER.id);
    const boardMount = PackageMount.path(OTHER_PACKAGE);
    expect([
        await resolve(`jotter--${ids.space}`, `${jotterMount}${ObjectStorePath.connect}`, []),
        await resolve(`jotter--${ids.space}`, `${jotterMount}/notes/list`, []),
        await resolve(`${peer}--${EXAMPLE}`, `${boardMount}/notes/list`),
        await resolve(`${peer}--${EXAMPLE}`, "/notes/list"),
        await resolve(`${unbound}--${EXAMPLE}`, `${boardMount}/notes/list`),
        await resolve(`${unbound}--${EXAMPLE}`, `${boardMount}${ObjectStorePath.connect}`),
        await resolve(`${peer}--${ids.space}`, `${boardMount}${ObjectStorePath.connect}`),
        await resolve("@destack/object"),
        await resolve(EXAMPLE, `/${ACCOUNT_PACKAGE}/accounts/list`),
        await resolve("jotter"),
        await resolve("jotter.work.example"),
        await resolve("@destack/account"),
        await resolve("todo"),
        await resolve("jotter", "/notes/list", [bindingOf("a5", "jotter", OTHER_PACKAGE)]),
    ]).toEqual([
        {
            kind: "installation",
            scope: ids.space,
            installationId: jotter,
            audience: JOTTER.id,
            path: `${jotterMount}${ObjectStorePath.connect}`,
        },
        {
            kind: "installation",
            scope: ids.space,
            installationId: jotter,
            audience: JOTTER.id,
            path: `${jotterMount}/notes/list`,
        },
        {
            kind: "remote",
            scope: EXAMPLE,
            url: `${exampleAt}/spaces/${EXAMPLE}/installations/${peer}`,
            audience: installationPackage.id,
        },
        `NOT_FOUND: PACKAGE_MOUNT_NOT_FOUND: package mount '/notes/list' of installation '${peer}' not found`,
        `FORBIDDEN: INSTALLATION_DENIED: installation '${unbound}' is forbidden: unbound`,
        {
            kind: "remote",
            scope: EXAMPLE,
            url: `${exampleAt}/spaces/${EXAMPLE}/installations/${unbound}`,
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
            scope: EXAMPLE,
            url: `${exampleAt}/spaces/${EXAMPLE}`,
            audience: installationPackage.id,
        },
        {
            kind: "installation",
            scope: ids.space,
            installationId: jotter,
            audience: JOTTER.id,
            path: `${jotterMount}/notes/list`,
        },
        `NOT_FOUND: INSTALLATION_NOT_FOUND: installation 'jotter.work.example' of '${JOTTER.id}' in '${ids.space}' not found`,
        {
            kind: "universe",
            url: `${space.universe.origin}/${ACCOUNT_PACKAGE}`,
            audience: ACCOUNT_PACKAGE,
        },
        "FORBIDDEN: ADDRESS_DENIED: 'todo' is forbidden: unbound",
        `NOT_FOUND: INSTALLATION_NOT_FOUND: installation 'jotter' of '${OTHER_PACKAGE}' in '${ids.space}' not found`,
    ]);
});

test("forward stack calls at a scope's path to its primary", async () => {
    // read a universe file as todo, for the owner under their grant and then as itself
    const { space, gateway, todo } = await openJotter();
    const secret = await space.instance(todo, "2026.9.0");
    const { owner } = space;
    const granted = await owner.client(objectPackage).grant.create({
        scope: owner.id,
        delegate: principal.installation.reference(ids.space, todo),
        permissions: [{ permission: accountObject.user.permission("open") }],
    });
    const person = { subject: owner.subject, grants: [granted.id] };
    const below = PackageMount.path(accountPackage.id);
    const path = `${ScopePath.of(Scope.universe.id)}${below}${ObjectStorePath.file}/universe/user/${owner.id}/avatar`;
    const call = async (headers: Record<string, string>) =>
        answerOf(
            (await gateway()).egress(egress(secret, installationPackage.name, path, { headers })),
        );

    // reach the universe's store for the owner, and refuse todo calling as itself
    expect([await call({ ...Exchange.write(person) }), await call({})]).toEqual([
        [404, `NOT_FOUND: OBJECT_NOT_FOUND: file 'avatar' of user '${owner.id}' not found`],
        "FORBIDDEN: SUBJECT_DENIED: scope 'universe' is forbidden: an installation cannot call it as itself",
    ]);
});

/** The connection jotter declares to call an external API. */
const GITHUB = {
    ...ConnectionKind.identity,
    provisioned: true as const,
    name: "github",
    description: {
        name: "github",
        spec: {
            resource: "https://api.github.test/v3",
            scopes: [],
            protocol: { kind: "key" as const, header: "authorization", scheme: "token" },
        },
    },
};

/** The key the connection stores, which only the API sees. */
const KEY = "ghp_lent0123456789";

test("lease a connection's key", async () => {
    // serve the API on the world's network, recording each call's URL and credentials
    const upstream: [string, string | null, string | null, string | null][] = [];
    let runtime: TestRuntime | undefined;
    const space = await TestSpace.open({
        runtime: (machine) => (runtime ??= new TestRuntime(machine)),
    });
    space.simulation.network.server("github").http({
        hostname: "api.github.test",
        port: 443,
        fetch: (request) => {
            const { headers } = request;
            upstream.push([
                request.url,
                headers.get("authorization"),
                headers.get(CALLER_HEADER),
                headers.get("cookie"),
            ]);

            return Response.json({ issues: [] });
        },
    });

    // install the vault and connections, and create jotter's key connection as the owner
    await space.install(VAULT.build);
    await space.install(CONNECTION.build);
    const connections = space.as(space.owner.subject).client(connectionPackage).connection;
    const created = await connections.create({
        scope: ids.space,
        definitionPackageId: JOTTER.id,
        definitionVersion: JOTTER.version,
        definitionName: GITHUB.name,
        spec: GITHUB.description.spec,
        name: GITHUB.name,
    });
    await connections.rotate({
        scope: ids.space,
        id: created.id,
        material: { kind: "key", key: KEY },
    });

    // install jotter, its connection bound to the created one
    const build = await TestRelease.of(JOTTER, space.environment.crypto, { resources: [GITHUB] });
    const bindings = {
        [JOTTER.id]: { [GITHUB.name]: { target: { type: "connection", id: created.id } } },
    };
    const installed = await space.install(build, { bindings });
    const instanceId = await space.instance(installed, JOTTER.version);
    const run = present(
        runtime?.started.find((each) => each.instanceId === instanceId),
        "jotter's run",
    );
    const bound = present(
        run.resources.find((resource) => resource.kind === ConnectionKind.name),
        "jotter's connection",
    );

    // call the API through the connection as jotter, then through one it does not bind
    const gateway = await (await space.space).gateway();
    const path = "/repos/example/app/issues?state=open";
    const answered = await gateway.egress(egress(instanceId, bound.reference, path));
    const unbound = "connection-01996ab0-0000-7000-8000-0000000000c4";
    const refused = await refusal(gateway.egress(egress(instanceId, unbound, path)));

    // send the key to the API alone, without the forged headers, and refuse the unbound connection
    expect({
        answered: [answered.status, await answered.json()],
        refused,
        upstream,
    }).toEqual({
        answered: [200, { issues: [] }],
        refused: ["FORBIDDEN", "ADDRESS_DENIED", `'${unbound}' is forbidden: unbound`],
        upstream: [
            [
                "https://api.github.test/v3/repos/example/app/issues?state=open",
                `token ${KEY}`,
                null,
                null,
            ],
        ],
    });
});
