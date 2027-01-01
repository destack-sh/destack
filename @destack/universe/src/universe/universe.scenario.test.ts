import { ObjectPermalink, UniverseOrigin } from "@destack/account/address";
import { accessInvitation, INVITATION_LIFETIME_MILLISECONDS } from "@destack/access";
import { Identifier, schema, present } from "@destack/schema";
import { AccessContext, Caller, Contact, principal } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { bucket } from "@destack/db";
import { RequestId, Scope } from "@destack/sync";
import { testSimulation } from "@destack/object/test";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { TestUniverse, type TestUniverseOptions, UNIVERSE_NODE } from "../test/index.ts";
import { Universe } from "./index.ts";
import { BasicCredential } from "@destack/environment";
import { PackageId } from "@destack/package";
import { Claim, PackageMount } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import { repository } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import { NPM_PREFIX_HEADER } from "@destack/registry/npm";
import { MCP_PATH } from "@destack/mcp/http";
import {
    Account,
    ADDRESSEE,
    COLLABORATOR,
    Placement,
    space,
    suppression,
} from "@destack/account/object";
import { Failure } from "@destack/error";
import { FailurePage } from "@destack/view/static/failure";
import { ViewError } from "@destack/view/error";
import accountPackage from "@destack/account/package";
import { TestBrowser, type TestPerson } from "@destack/account/test";
import { TEST_UNIVERSE } from "../test/universe.ts";

test("start a universe", async () => {
    // start the universe with a managed machine serving its region
    await using started = await TestUniverse.open();
    const { universe, origin } = started;

    // read the issuer's discovery at its path
    const issuer = UniverseOrigin.issuer(origin);
    const discovery = await universe.fetch(
        new Request(`${issuer}/.well-known/openid-configuration`),
    );
    const { issuer: discovered } = schema
        .looseObject({ issuer: schema.string() })
        .parse(await discovery.json());

    // refuse the root and any other path, which the routes of the universe's hostname serve
    const outside = await universe.fetch(new Request(`${origin}/home/sign-in`));
    const root = await universe.fetch(new Request(`${origin}/`));
    await started.simulation.idle();
    expect([discovery.status, discovered, outside.status, root.status]).toEqual([
        200,
        issuer,
        404,
        404,
    ]);
});

test("apply a definition once per release", async () => {
    // store the universe's database across starts in one world
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const environment = simulation.environment(UNIVERSE_NODE);
    const storage = await TestDatabase.create(Universe.database, {
        environment,
        isMigrated: true,
        scope: Scope.universe.id,
    });
    onTestFinished(() => storage.close());
    const counts = async () => ({
        applies: simulation.telemetry.spans.filter((span) => span.name === "destack.platform.apply")
            .length,
        invitations: (await storage.database.snapshot().read(accessInvitation).findMany()).length,
    });
    const start = async (options: Pick<TestUniverseOptions, "regions" | "builtins"> = {}) =>
        (await TestUniverse.open({ simulation, storage, world, ...options }))[
            Symbol.asyncDispose
        ]();

    // start again, then once the operator's invitation lapsed, then as another release, whose code
    //  may change the roles, then over a changed definition
    const first = await TestUniverse.open({ simulation, storage });
    const world = await first.world();
    await first[Symbol.asyncDispose]();
    await start();
    const again = await counts();
    await simulation.jump(simulation.clock.now() + INVITATION_LIFETIME_MILLISECONDS);
    await start();
    const later = await counts();
    await start({ builtins: { sideEffects: [] } });
    const released = await counts();
    await start({
        regions: [
            {
                code: "eu",
                name: "Europe",
                relay: "https://relay-eu.machine.test",
                countries: ["DE"],
            },
            {
                code: "us",
                name: "United States",
                relay: "https://relay-us.machine.test",
                countries: ["US"],
            },
        ],
    });
    expect({ again, later, released, changed: await counts() }).toEqual({
        again: { applies: 1, invitations: 1 },
        later: { applies: 2, invitations: 2 },
        released: { applies: 3, invitations: 2 },
        changed: { applies: 4, invitations: 2 },
    });
});

test("place a person's home", async () => {
    // sign ada up and follow the directory as the region's machine
    await using started = await TestUniverse.open();
    const ada = await started.signIn("ada@example.test");
    const machine = await started.machine();
    await started.simulation.idle();

    // read the placement of her home in the replica
    const home = Account.home(ada.account);
    const [placed] = await Placement.find(machine.directory.snapshot, [home]);
    expect(placed).toEqual({ space: home, scope: ada.account, machine: machine.id, epoch: 1 });
});

/** Sign a person in at the universe's pages like a browser, with the session cookie it sets. */
async function browserSignIn(started: TestUniverse, email: string) {
    // post to the issuer from the universe's origin
    const { issuer, origin } = TEST_UNIVERSE;
    const post = (path: string, body: object) =>
        started.universe.fetch(
            new Request(`${issuer}${path}`, {
                method: "POST",
                headers: { "content-type": "application/json", origin },
                body: JSON.stringify(body),
            }),
        );

    // send a code, then sign in with it
    const mailed = (await started.mail.codes()).length;
    const sent = await post("/email-otp/send-verification-otp", { email, type: "sign-in" });
    await sent.body?.cancel();
    const { otp } = present((await started.mail.codes())[mailed], "the browser's code");
    const signedIn = await post("/sign-in/email-otp", { email, otp });
    await signedIn.body?.cancel();

    // keep the session's cookies as a browser sends them
    const cookie = signedIn.headers
        .getSetCookie()
        .map((each) => each.split(";")[0])
        .join("; ");

    return { sent, signedIn, cookie };
}

/** Read rows' identifiers in order. */
function ids(rows: readonly { readonly id: string }[]): string[] {
    return rows.map((row) => row.id).toSorted();
}

test("revoke a grant from a universe page", async () => {
    // sign ada up and in at the universe's pages
    await using started = await TestUniverse.open();
    const ada = await started.signIn("ada@example.test");
    await started.machine();
    await started.simulation.idle();
    const { origin, pages } = TEST_UNIVERSE;
    const { sent, signedIn, cookie } = await browserSignIn(started, ada.email);

    // call the object package with the page cookie, once the preflight allows the method
    const fetch = async (request: Request) => {
        const preflight = await started.universe.fetch(
            new Request(request.url, {
                method: "OPTIONS",
                headers: { origin: pages, "access-control-request-method": request.method },
            }),
        );
        const allowed = preflight.headers.get("access-control-allow-methods")?.split(", ");
        if (allowed?.includes(request.method) !== true) {
            throw new TypeError(
                `method '${request.method}' is forbidden: '${allowed?.join(", ")}'`,
            );
        }
        const headers = new Headers(request.headers);
        headers.set("cookie", cookie);
        headers.set("origin", pages);

        return await started.universe.fetch(new Request(request, { headers }));
    };
    const objects = ObjectCollection.http(
        objectPackage,
        { url: PackageMount.url(origin, objectPackage.id), fetch },
        started.environment,
    );

    // grant an app access as ada, then revoke it
    const app = principal.installation.reference(
        "space-01996ab0-0000-7000-8000-0000000000aa",
        "installation-01996ab0-0000-7000-8000-0000000000ab",
    );
    const scope = ada.subject.id;
    const before = await objects.grant.findMany({ scope });
    const given = await objects.grant.create({ scope, delegate: app, permissions: [] });
    const listed = await objects.grant.findMany({ scope });
    await objects.grant.revoke({ scope, id: given.id });
    const revoked = await objects.grant.findMany({ scope });

    // expect the grant created and revoked as ada
    expect([sent.status, signedIn.status, ids(listed), ids(revoked)]).toEqual([
        200,
        200,
        [...ids(before), given.id].toSorted(),
        ids(before),
    ]);
});
test("forward Git requests", async () => {
    // sign ada up, place her home, and answer as its machine, recording what arrives
    await using started = await TestUniverse.open();
    const ada = await started.signIn("ada@example.test");
    const machine = await started.machine();
    await started.simulation.idle();
    const home = Account.home(ada.account);
    const url = new URL(await machine.directory.answering(machine.id, started.clock.now()));
    const received: { readonly url: string; readonly authorization: string | null }[] = [];
    const listener = started.simulation.network.server("registry-machine").http({
        hostname: url.hostname,
        port: Number(url.port || "443"),
        fetch: (request) => {
            received.push({
                url: request.url,
                authorization: request.headers.get("authorization"),
            });

            // refuse a private repository's anonymous caller, as the registry does
            const isRefused =
                request.url.includes("/private.git/") && !request.headers.has("authorization");

            return isRefused ? new Response("sign in", { status: 401 }) : new Response("refs");
        },
    });
    onTestFinished(() => listener.stop(true));

    // ask as git does: anonymously, with ada's account token as a bearer and as a Basic password, with a token the issuer refuses, for a private repository, and for an unknown handle
    const ask = async (path: string, authorization?: string) => {
        const response = await started.universe.fetch(
            new Request(`${TEST_UNIVERSE.origin}${path}`, {
                headers: authorization === undefined ? {} : { authorization },
            }),
        );

        return [response.status, await response.text(), response.headers.get("www-authenticate")];
    };
    const references = `/@${ada.handle}/site.git/info/refs?service=git-upload-pack`;
    const account = (await ada.token()).token;
    const answers = [
        await ask(references),
        await ask(references, `Bearer ${account}`),
        await ask(references, BasicCredential.write("x-access-token", account)),
        await ask(references, "Bearer not-a-token"),
        await ask(`/@${ada.handle}/private.git/info/refs?service=git-upload-pack`),
        await ask("/@nobody/site.git/info/refs?service=git-upload-pack"),
    ];
    const claims = (index: number) => {
        // read a forwarded token's audience, binding and subject
        const token = received[index]?.authorization?.split(" ")[1]?.split(".")[1];
        const payload = schema
            .looseObject({ aud: schema.string(), partition: schema.string(), sub: schema.string() })
            .parse(
                JSON.parse(
                    atob(
                        present(token, "the forwarded token")
                            .replaceAll("-", "+")
                            .replaceAll("_", "/"),
                    ),
                ),
            );

        return { aud: payload.aud, partition: payload.partition, sub: payload.sub };
    };

    // answer through the registry of her home: anonymous as anonymous, her token exchanged for the registry's there in either form, each refusal with the challenge git answers
    const registry = `${url.origin}/spaces/${home}/${registryPackage.id}/git/@${ada.handle}/site.git/info/refs?service=git-upload-pack`;
    const exchanged = { aud: PackageId.resource(registryPackage.id), partition: home, sub: ada.id };
    const challenge = 'Basic realm="destack"';
    expect({
        answers,
        urls: received.map((each) => each.url),
        anonymous: received[0]?.authorization,
        claims: [claims(1), claims(2)],
    }).toEqual({
        answers: [
            [200, "refs", null],
            [200, "refs", null],
            [200, "refs", null],
            [401, "invalid access token", challenge],
            [401, "sign in", challenge],
            [404, "", null],
        ],
        urls: [registry, registry, registry, registry.replace("/site.git/", "/private.git/")],
        anonymous: null,
        claims: [exchanged, exchanged],
    });
});

test("forward Git requests to a repository's space", async () => {
    // create ada's second space on a machine
    await using started = await TestUniverse.open();
    const ada = await started.signIn("ada@example.test");
    const stranger = await started.signIn("stranger@example.test");
    const machine = await started.machine();
    await started.simulation.idle();
    const work = Identifier.create("space", started.environment);
    await ada.client(accountPackage).space.create({
        accountId: ada.account,
        id: work,
        name: "work",
        title: "Work",
        machine: machine.id,
    });

    // claim a repository's name there
    const { database } = started.storage;
    const objectId = Identifier.create("repository", started.environment);
    const object = { objectId, objectScope: work, owner: ada.account };
    const claimant = {
        ...object,
        indexes: [Claim.index(repository, "name")],
        claims: [
            {
                ...object,
                ...Claim.key(repository, "name", [ada.account, "site"]),
                packageId: registryPackage.id,
            },
        ],
        state: "active" as const,
        formerIndexes: [],
        isRemoved: false,
    };
    await database.transaction((transaction) =>
        Claim.replace(transaction, claimant, started.environment),
    );

    // answer as the registry of each space
    const url = new URL(await machine.directory.answering(machine.id, started.clock.now()));
    const received: (string | null)[][] = [];
    let isServing = true;
    const listener = started.simulation.network.server("registry-machine").http({
        hostname: url.hostname,
        port: Number(url.port || "443"),
        fetch: async (request) => {
            const isWork = request.url.includes(`/spaces/${work}/`);
            const text = await request.text();
            received.push([
                isWork ? "work" : "home",
                request.method,
                text,
                request.headers.get("content-type"),
            ]);

            return !isWork
                ? new Response("repository not found", { status: 404 })
                : isServing
                  ? new Response("pushed")
                  : new Response("unavailable", { status: 503 });
        },
    });
    onTestFinished(() => listener.stop(true));

    // push as a person to a repository of ada's
    const push = async (person: TestPerson, name = "site") => {
        const { token } = await person.token();
        const response = await started.universe.fetch(
            new Request(`${TEST_UNIVERSE.origin}/@${ada.handle}/${name}.git/git-receive-pack`, {
                method: "POST",
                headers: {
                    authorization: `Bearer ${token}`,
                    "content-type": "application/x-git-receive-pack-request",
                },
                body: "commits",
            }),
        );

        return [response.status, await response.text()];
    };

    // push while the space answers, then while it fails
    const served = await push(ada);
    isServing = false;
    expect({
        served,
        failed: await push(ada),
        stranger: await push(stranger),
        unknown: await push(stranger, "unknown"),
        received,
    }).toEqual({
        served: [200, "pushed"],
        failed: [503, "unavailable"],
        stranger: [404, "repository not found"],
        unknown: [404, "repository not found"],
        received: [
            ["work", "POST", "commits", "application/x-git-receive-pack-request"],
            ["work", "POST", "commits", "application/x-git-receive-pack-request"],
            ["work", "POST", "commits", "application/x-git-receive-pack-request"],
            ["home", "GET", "", null],
            ["home", "POST", "commits", "application/x-git-receive-pack-request"],
        ],
    });
});

test("exchange listed headers with a home", async () => {
    // place ada's home on a machine that answers with a page, a cookie, a redirect and a worker
    await using started = await TestUniverse.open();
    const ada = await started.signIn("ada@example.test");
    const machine = await started.machine();
    await started.simulation.idle();
    const url = new URL(await machine.directory.answering(machine.id, started.clock.now()));
    const received: Record<string, string>[] = [];
    const listener = started.simulation.network.server("registry-machine").http({
        hostname: url.hostname,
        port: Number(url.port || "443"),
        fetch: (request) => {
            received.push(Object.fromEntries(request.headers));

            return new Response("<script>run()</script>", {
                status: 302,
                headers: {
                    location: "https://attacker.test/",
                    refresh: "0; url=https://attacker.test/",
                    "service-worker-allowed": "/",
                    etag: '"1"',
                    "content-type": "text/html",
                    "set-cookie": "better-auth.session_token=fixed",
                    "clear-site-data": '"cookies"',
                },
            });
        },
    });
    onTestFinished(() => listener.stop(true));

    // open links below ada's handle in a browser signed in as bob
    await started.signIn("bob@example.test");
    const browser = new TestBrowser(
        TEST_UNIVERSE.issuer,
        (request) => started.universe.fetch(request),
        "en",
        started.simulation.environment(UNIVERSE_NODE),
        started.simulation,
    );
    await browser.signIn(
        "bob@example.test",
        async () => present((await started.mail.codes()).at(-1), "the mailed code").otp,
    );
    const isSignedIn = browser.cookies.size > 0;
    const npm = UniverseOrigin.npm(TEST_UNIVERSE.origin, started.universe.id);
    const account = (await ada.token()).token;
    const answers = [];
    for (const link of [
        `${TEST_UNIVERSE.origin}/@${ada.handle}/site.git/info/refs`,
        `${npm}/@${ada.handle}%2fnotes`,
    ]) {
        const { status, headers } = await browser.request(
            new Request(link, {
                headers: {
                    accept: "text/html",
                    authorization: `Bearer ${account}`,
                    forwarded: "for=203.0.113.9",
                    "git-protocol": "version=2",
                    "destack-space": "space-1",
                },
            }),
        );
        answers.push([status, Object.fromEntries(headers)]);
    }

    // expect the listed headers alone each way, and a token of the home in place of the account's
    const sent = received.map(({ authorization, traceparent: _traceparent, ...others }) => [
        Object.keys(others).toSorted(),
        authorization?.startsWith("Bearer ") === true && !authorization.includes(account),
    ]);
    const inert = {
        "content-disposition": "attachment",
        "content-security-policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
        "content-type": "text/html",
        etag: '"1"',
        vary: "Origin",
        "x-content-type-options": "nosniff",
    };
    expect({ isSignedIn, sent, answers }).toEqual({
        isSignedIn: true,
        sent: [
            [["accept", "git-protocol"], true],
            [["accept", "git-protocol", NPM_PREFIX_HEADER], true],
        ],
        answers: [
            [302, inert],
            [302, inert],
        ],
    });
});

test("forward npm requests by handle", async () => {
    // sign ada up, place her home, and answer as its machine, recording what arrives
    await using started = await TestUniverse.open();
    const ada = await started.signIn("ada@example.test");
    const machine = await started.machine();
    await started.simulation.idle();
    const home = Account.home(ada.account);
    const url = new URL(await machine.directory.answering(machine.id, started.clock.now()));
    const received: {
        readonly url: string;
        readonly prefix: string | null;
        readonly cookie: string | null;
    }[] = [];
    const listener = started.simulation.network.server("registry-machine").http({
        hostname: url.hostname,
        port: Number(url.port || "443"),
        fetch: (request) => {
            received.push({
                url: request.url,
                prefix: request.headers.get(NPM_PREFIX_HEADER),
                cookie: request.headers.get("cookie"),
            });

            return new Response("listing");
        },
    });

    // ask as npm clients do: a listing with a cookie, a tarball, a write, an unknown handle, another universe and a public package
    const npm = UniverseOrigin.npm(TEST_UNIVERSE.origin, started.universe.id);
    const ask = async (address: string, init: RequestInit = {}) => {
        const response = await started.universe.fetch(new Request(address, init));

        return [response.status, await response.text()];
    };
    const answers = [
        await ask(`${npm}/@${ada.handle}%2fnotes`, { headers: { cookie: "session=1" } }),
        await ask(`${npm}/@${ada.handle}/notes/-/notes-2026.10.0.tgz`),
        await ask(`${npm}/@${ada.handle}%2fnotes`, { method: "PUT" }),
        await ask(`${npm}/@nobody%2fnotes`),
        await ask(
            `${TEST_UNIVERSE.origin}/.npm/universe-01996ab0-0000-7000-8000-0000000000ff/@${ada.handle}%2fnotes`,
        ),
        await ask(`${npm}/npmjs/zod`),
    ];

    // refuse as a gateway once the home's machine stops answering
    await listener.stop(true);
    const unreachable = await ask(`${npm}/@${ada.handle}%2fnotes`);

    // forward each read to the npm mount of her home's registry, with the address's prefix and without the cookie
    const registry = `${url.origin}/spaces/${home}/${registryPackage.id}${registryPackage.mounts.npm.path}/@${ada.handle}`;
    const prefix = new URL(npm).pathname;
    const mount = `${url.origin}/spaces/${home}/${registryPackage.id}`;
    expect({ answers, received, unreachable }).toEqual({
        answers: [
            [200, "listing"],
            [200, "listing"],
            [405, ""],
            [404, ""],
            [404, ""],
            [404, ""],
        ],
        received: [
            { url: `${registry}%2fnotes`, prefix, cookie: null },
            { url: `${registry}/notes/-/notes-2026.10.0.tgz`, prefix, cookie: null },
        ],
        unreachable: [
            502,
            JSON.stringify({
                defined: false,
                code: "BAD_GATEWAY",
                status: 502,
                message: `could not reach the registry at '${mount}'`,
                reason: "REGISTRY_UNREACHABLE",
                domain: "@destack/universe",
            }),
        ],
    });
});

test("forward several MCP calls to a space", async () => {
    // sign ada up, and answer as her home's machine, recording what arrives
    await using started = await TestUniverse.open();
    const ada = await started.signIn("ada@example.test");
    const machine = await started.machine();
    await started.simulation.idle();
    const url = new URL(await machine.directory.answering(machine.id, started.clock.now()));
    const answer = { request: "request-1", results: [{ id: "task-1" }, null] };
    const received: { readonly path: string; readonly body: unknown }[] = [];
    started.simulation.network.server("space-machine").http({
        hostname: url.hostname,
        port: Number(url.port || "443"),
        fetch: async (request) => {
            received.push({ path: new URL(request.url).pathname, body: await request.json() });
            const content = [{ type: "text", text: JSON.stringify(answer) }];

            return Response.json({ jsonrpc: "2.0", id: 1, result: { content } });
        },
    });

    // create a task and complete it by its name in the change, in her home
    const parameters = {
        name: "call",
        arguments: {
            calls: [
                { object: "task", method: "create", input: { title: "Launch" }, as: "launch" },
                { object: "task", method: "complete", id: "$launch" },
            ],
        },
    };
    const { token } = await ada.token();
    const response = await started.universe.fetch(
        new Request(`${TEST_UNIVERSE.origin}${MCP_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 7,
                method: "tools/call",
                params: {
                    ...parameters,
                    arguments: { ...parameters.arguments, space: `@${ada.handle}` },
                },
            }),
        }),
    );
    const { result } = schema
        .looseObject({
            result: schema.looseObject({
                content: schema.tuple([schema.looseObject({ text: schema.string() })]),
            }),
        })
        .parse(await response.json());

    // forward the calls unchanged, and answer an older computer's results without messages
    expect([received, result.content[0].text]).toEqual([
        [
            {
                path: `/spaces/${ada.home}${MCP_PATH}`,
                body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: parameters },
            },
        ],
        JSON.stringify({ ...answer, messages: [] }),
    ]);
});

test("enroll a person's machine", async () => {
    // enroll ada's machine in her personal account behind a relay, and follow the directory as it
    await using started = await TestUniverse.open();
    const ada = await started.signIn("ada@example.test");
    const machine = await started.enroll(ada, ada.account, "https://relay-eu.machine.test");
    await started.simulation.idle();

    // locate the machine at its origin
    expect(await machine.directory.answering(machine.id, started.clock.now())).toBe(
        TEST_UNIVERSE.machine(machine.id),
    );
});

test("redirect app links", async () => {
    // sign ada up
    await using started = await TestUniverse.open();
    const ada = await started.signIn("ada@example.test");
    const open = async (path: string) => {
        const response = await started.universe.fetch(
            new Request(`${TEST_UNIVERSE.origin}${path}`),
        );

        return [response.status, response.headers.get("location"), await response.text()];
    };

    // open her app, Home in her home and in another space, and her bare handle, which names no link
    const object = "/object/package-01996ab0-0000-7000-8000-0000000000aa/page/space-01/page-01";
    const below = TEST_UNIVERSE.domains.space;
    expect([
        await open(`/@${ada.handle}/home/notes`),
        await open(`/@${ada.handle}/home/home`),
        await open(`/@${ada.handle}/trip/home${object}?at=1`),
        await open(`/@${ada.handle}`),
    ]).toEqual([
        [303, `https://notes--home--${ada.handle}.${below}/`, ""],
        [303, `https://${ada.handle}.${below}/home`, ""],
        [303, `https://trip--${ada.handle}.${below}/home${object}?at=1`, ""],
        [404, null, ""],
    ]);
});

test("redirect an object permalink for a person who may list its space", async () => {
    // create florian's space on a machine, with ada as its guest
    await using started = await TestUniverse.open();
    const florian = await started.signIn("florian@example.test");
    const ada = await started.signIn("ada@example.test");
    await started.signIn("stranger@example.test");
    const machine = await started.machine();
    await started.simulation.idle();
    const spaceId = Identifier.create("space", started.environment);
    await florian.client(accountPackage).space.create({
        accountId: florian.account,
        id: spaceId,
        name: "work",
        title: "Work",
        machine: machine.id,
    });
    await florian.client(objectPackage).relationship.create({
        object: space.reference(florian.account, spaceId),
        relation: "guest",
        subject: ada.subject,
    });

    // share something in it with a visitor, and with the address of another person
    const visitor = await started.signIn("visitor@example.test");
    await started.signIn("invited@example.test");
    const access = new TestAccess(started.universe.store.database, started.environment);
    const work = space.reference(florian.account, spaceId);
    const invited = Contact.subject(Contact.email("invited@example.test"));
    await access.replicateRelationship(work, COLLABORATOR, visitor.subject);
    await access.replicateRelationship(work, ADDRESSEE, invited);

    // write the permalinks of a page in the space and in an unknown space
    const { origin } = TEST_UNIVERSE;
    const page = {
        packageId: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000aa"),
        type: "page",
    };
    const unknownId = Identifier.create("space", started.environment);
    const permalink = `${origin}${ObjectPermalink.of({ ...page, scope: spaceId, id: "page-01" })}`;
    const unknown = `${origin}${ObjectPermalink.of({ ...page, scope: unknownId, id: "page-01" })}`;
    const itself = `${origin}${ObjectPermalink.of(space.reference(florian.account, spaceId))}`;

    // sign ada, florian and a stranger in at the universe's pages
    const guest = await browserSignIn(started, ada.email);
    const owner = await browserSignIn(started, florian.email);
    const stranger = await browserSignIn(started, "stranger@example.test");
    const visiting = await browserSignIn(started, visitor.email);
    const addressed = await browserSignIn(started, "invited@example.test");

    // open a permalink as a page load, signed out without a session's cookie
    const open = async (url: string, cookie?: string, destination = "document") => {
        const headers = new Headers({
            "sec-fetch-mode": "navigate",
            "sec-fetch-dest": destination,
        });
        if (cookie !== undefined) {
            headers.set("cookie", cookie);
        }
        const response = await started.universe.fetch(new Request(url, { headers }));
        const text = await response.text();

        return {
            status: response.status,
            headers: Object.fromEntries(response.headers),
            ...(text === "" ? {} : { text }),
        };
    };

    // send the signed-out person to sign in, those who may list the space into it, and hide the rest
    const signIn = new URL("/sign-in", TEST_UNIVERSE.pages);
    signIn.searchParams.set("return", permalink);
    const path = `/home/object/${page.packageId}/page/${spaceId}/page-01`;
    const hidden = {
        "cache-control": "no-store",
        "content-security-policy": "frame-ancestors 'none'",
        vary: "Origin",
    };
    const home = {
        status: 302,
        headers: { ...hidden, location: `${origin}/@${florian.handle}/work/home` },
    };
    const missing = {
        status: 404,
        headers: { ...hidden, "content-type": "text/html; charset=utf-8" },
        text: FailurePage.document(
            Failure.of(ViewError.of("OBJECT_NOT_FOUND", "object not found")),
            new Request(unknown),
        ),
    };
    expect({
        signedOut: await open(permalink),
        guest: await open(permalink, guest.cookie),
        space: await open(itself, guest.cookie),
        owner: await open(itself, owner.cookie),
        visitor: await open(itself, visiting.cookie),
        invited: await open(itself, addressed.cookie),
        stranger: await open(permalink, stranger.cookie),
        unknown: await open(unknown, guest.cookie),
        framed: await refusal(open(permalink, guest.cookie, "iframe")),
    }).toEqual({
        signedOut: { status: 303, headers: { ...hidden, location: signIn.href } },
        guest: {
            status: 302,
            headers: { ...hidden, location: `${origin}/@${florian.handle}/work${path}` },
        },
        space: home,
        owner: home,
        visitor: home,
        invited: home,
        stranger: missing,
        unknown: missing,
        framed: ["FORBIDDEN", "ORIGIN_DENIED", "request is forbidden: it is not a page load"],
    });
});

test("stop the emails of a space", async () => {
    // sign two people up, whose homes email the same address
    await using started = await TestUniverse.open();
    const { universe, origin, simulation } = started;
    const ada = await started.signIn("ada@example.test");
    const grace = await started.signIn("grace@example.test");
    const [home, other] = [Account.home(ada.account), Account.home(grace.account)];

    // count an email as a space
    const allow = async (caller: Identifier<"space">, address: string, sender = caller) => {
        const now = simulation.clock.now();
        const reference = principal.space.reference(Scope.universe.id, caller);
        const row = await universe.store.database
            .snapshot()
            .read(space.table)
            .findFirst({ where: { id: sender } });
        const { scope } = present(row, "the space");
        const [links] = await universe.store.mutate(AccessContext.of(Caller.of(reference), now), {
            id: RequestId.create(universe.store.environment),
            calls: [space.call("allowEmail", { ...space.target({ scope, id: sender }), address })],
        });

        return links;
    };
    const links = await allow(home, "Guest@Example.test");

    // write the same token into the page and the endpoint, without the address
    const { page, post } = links;
    const token = present(new URL(page).searchParams.get("token"), "the token");
    expect([page, post, page.includes("example")]).toEqual([
        `${TEST_UNIVERSE.pages}/stop?token=${token}`,
        `${origin}/oauth/email/stop?token=${token}`,
        false,
    ]);

    // refuse another space's allowance, and a fourth email to the address in a day
    await allow(home, "guest@example.test");
    await allow(home, "guest@example.test");
    expect([
        await refusal(allow(other, "guest@example.test", home)),
        await refusal(allow(home, "guest@example.test")),
    ]).toEqual([
        ["NOT_FOUND", "OBJECT_NOT_FOUND", `space '${home}' not found`],
        [
            "TOO_MANY_REQUESTS",
            "EMAIL_EXHAUSTED",
            "email exceeds the limit of 3 a day per 'address'",
        ],
    ]);

    // count without the address
    const stored = async () => {
        const { address, spaceId } = suppression.table;

        return await universe.store.database.select({ address, spaceId }).from(suppression.table);
    };
    const counted = await universe.store.database.select().from(bucket);
    expect([JSON.stringify(counted).includes("guest"), await stored()]).toEqual([false, []]);

    // leave the emails on for a GET, as mail scanners open links, then stop them twice
    const ask = async (url: string, method: string) => {
        const answer = await universe.fetch(new Request(url, { method }));

        return [answer.status, schema.json().parse(await answer.json())];
    };
    const { title } = present(
        await universe.store.database
            .snapshot()
            .read(space.table)
            .findFirst({ where: { id: home } }),
        "the home",
    );
    expect([
        await ask(post, "GET"),
        ...(await Promise.all([ask(post, "POST"), ask(post, "POST")])),
        await ask(post, "GET"),
    ]).toEqual([
        [200, { title, isStopped: false }],
        [200, { title, isStopped: true }],
        [200, { title, isStopped: true }],
        [200, { title, isStopped: true }],
    ]);
    expect(await stored()).toEqual([{ address: "guest@example.test", spaceId: home }]);

    // refuse the space for years, leave other spaces alone, and refuse a changed token
    await simulation.jump(simulation.clock.now() + 3 * 365 * 24 * 60 * 60_000);
    expect([
        await refusal(allow(home, "guest@example.test")),
        new URL((await allow(other, "guest@example.test")).page).pathname,
        await ask(post, "GET"),
        await ask(`${origin}/oauth/email/stop`, "POST"),
        await ask(post.slice(0, -4), "POST"),
    ]).toEqual([
        [
            "PRECONDITION_FAILED",
            "ADDRESS_BLOCKED",
            "cannot email the address: it stopped the emails",
        ],
        "/stop",
        [200, { title, isStopped: true }],
        invalid("not a ciphertext"),
        invalid("changed"),
    ]);
});

test("answer liveness and readiness probes", async () => {
    // open a universe and probe /livez and /readyz before and during shutdown
    await using started = await TestUniverse.open();
    const { origin } = TEST_UNIVERSE;
    const live = await started.universe.fetch(new Request(`${origin}/livez`));
    const ready = await started.universe.fetch(new Request(`${origin}/readyz`));

    // serve the universe over HTTP on an ephemeral port and verify drain on shutdown
    const { serveProcess } = await import("@destack/object/workload");
    const { testHost } = await import("@destack/test/host");
    const host = testHost();
    const stopping = new AbortController();
    const listening = Promise.withResolvers<URL>();
    const draining = Promise.withResolvers<void>();
    const releaseDrain = Promise.withResolvers<void>();
    let readyDuringDrain = 0;

    const running = serveProcess({
        endpoints: [
            {
                hostname: "127.0.0.1",
                port: 0,
                fetch: (request) => started.universe.fetch(request),
            },
        ],
        environment: host,
        signal: stopping.signal,
        shutdown: () => stopping.abort(),
        ready: async ([address]) => {
            if (address !== undefined) {
                listening.resolve(address);
            }
        },
        close: async () => {
            started.universe.health.set("draining", "it drains its packages");
            draining.resolve();
            await releaseDrain.promise;
        },
    });

    const address = await listening.promise;
    const httpLive = await host.network.fetch(new Request(new URL("/livez", address).href));
    const httpReady = await host.network.fetch(new Request(new URL("/readyz", address).href));

    // trigger shutdown, probe /readyz while draining, then let drain finish
    stopping.abort();
    await draining.promise;
    readyDuringDrain = (await host.network.fetch(new Request(new URL("/readyz", address).href)))
        .status;
    releaseDrain.resolve();
    await running;

    expect({
        direct: [live.status, ready.status],
        http: [httpLive.status, httpReady.status],
        readyDuringDrain,
    }).toEqual({
        direct: [200, 200],
        http: [200, 200],
        readyDuringDrain: 503,
    });
});

test("limit requests per client address over HTTP and ignore forged headers", async () => {
    // serve the universe behind a simulated edge proxy over HTTP
    await using started = await TestUniverse.open();
    const { serveProcess } = await import("@destack/object/workload");
    const { testHost } = await import("@destack/test/host");
    const host = testHost();
    const stopping = new AbortController();
    const listening = Promise.withResolvers<URL>();
    const running = serveProcess({
        endpoints: [
            {
                hostname: "127.0.0.1",
                port: 0,
                fetch: (request) => started.universe.fetch(request),
            },
        ],
        environment: host,
        signal: stopping.signal,
        shutdown: () => stopping.abort(),
        ready: async ([address]) => {
            if (address !== undefined) {
                listening.resolve(address);
            }
        },
        close: async () => {},
    });

    // send 20 code requests from one address, then verify the 21st is limited
    try {
        const address = await listening.promise;
        const endpoint = new URL("/oauth/email-otp/send-verification-otp", address).href;
        const send = async (visitor: string, index: number, extra: Record<string, string> = {}) => {
            const response = await host.network.fetch(
                new Request(endpoint, {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        forwarded: `for=${visitor}`,
                        ...extra,
                    },
                    body: JSON.stringify({
                        email: `person-${index}@example.test`,
                        type: "sign-in",
                    }),
                }),
            );

            return response.status;
        };

        const initial: number[] = [];
        for (let index = 0; index < 20; index += 1) {
            initial.push(await send("198.51.100.1", index));
        }
        const limited = await send("198.51.100.1", 20);
        const other = await send("198.51.100.2", 21);
        const forged = await send("198.51.100.1", 22, {
            "cf-connecting-ip": "198.51.100.99",
            "x-forwarded-for": "198.51.100.99",
            "x-destack-client-ip": "198.51.100.99",
        });

        expect({
            anyInitialLimited: initial.includes(429),
            limited,
            otherNotLimited: other !== 429,
            forged,
        }).toEqual({
            anyInitialLimited: false,
            limited: 429,
            otherNotLimited: true,
            forged: 429,
        });
    } finally {
        stopping.abort();
        await running;
    }
});

test("allow MCP preflight from other origins", async () => {
    // open a universe with a distinct Home pages origin
    await using started = await TestUniverse.open();
    const { universe, origin } = started;

    // MCP answers its own preflight for any origin, while unmounted paths still refuse with 403
    const mcp = await universe.fetch(
        new Request(`${origin}${MCP_PATH}`, {
            method: "OPTIONS",
            headers: {
                origin: "https://client.example",
                "access-control-request-method": "POST",
            },
        }),
    );
    const other = await universe.fetch(
        new Request(`${origin}/`, {
            method: "OPTIONS",
            headers: {
                origin: "https://client.example",
                "access-control-request-method": "POST",
            },
        }),
    );

    expect({
        mcpStatus: mcp.status,
        mcpOrigin: mcp.headers.get("access-control-allow-origin"),
        otherStatus: other.status,
    }).toEqual({
        mcpStatus: 204,
        mcpOrigin: "https://client.example",
        otherStatus: 403,
    });
});

/** The answer to a stop with an invalid token. */
function invalid(reason: string) {
    return [
        400,
        {
            code: "BAD_REQUEST",
            defined: false,
            domain: "@destack/account",
            message: `stop token is invalid: ${reason}`,
            reason: "STOP_TOKEN_INVALID",
            status: 400,
        },
    ];
}
