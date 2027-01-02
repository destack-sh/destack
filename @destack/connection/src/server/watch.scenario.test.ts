import { principal, Role } from "@destack/access";
import { Account, space } from "@destack/account/object";
import { Jwk, Jwt } from "@destack/identity";
import { CONNECTION, JOTTER, TestRelease, TestSpace } from "@destack/machine/test";
import objectPackage from "@destack/object/package";
import { auditedCalls } from "@destack/object/test";
import { present, schema } from "@destack/schema";
import type { Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { connection, loan, receiver, watch } from "../object/index.ts";
import connectionPackage from "../package.ts";

/** The provider, which signs people in, answers who they are and signs its reports. */
const PROVIDER = "https://provider.test";

/** The redirect URI of the integration. */
const REDIRECT = "https://app.test/connect";

/** The seconds for which a token of the provider is valid. */
const LIFETIME = 120;

/** The audience of the reports. */
const AUDIENCE = "reports";

/** The webhook of the integration, as a provider with one topic for everybody has it. */
const WEBHOOK = {
    signature: {
        name: "jwt",
        options: {
            issuer: PROVIDER,
            keys: `${PROVIDER}/keys`,
            algorithms: ["ES256"],
            audience: AUDIENCE,
            claims: { email: "push@provider.test" },
        },
    },
    account: { pointer: "/message/data", inside: "/emailAddress" },
    identity: { url: `${PROVIDER}/profile`, pointer: "/emailAddress" },
    target: "projects/example/topics/mail",
};

/** Serve a provider whose reports reach the home of a publisher, and lend ada's account there. */
async function open() {
    // serve the provider, with a key for its reports
    const company = await TestSpace.open();
    const { environment, simulation } = company;
    const { crypto } = environment;
    const pair = await crypto.generateKeyPair({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
    ]);
    const published = { ...(await Jwk.export(pair.publicKey, crypto)), kid: "key-1" };
    const account = { address: "ada@provider.test", tokens: 0, status: 200, isRefused: false };
    simulation.network.server("provider").http({
        hostname: "provider.test",
        port: 443,
        fetch: (request) => {
            const { pathname } = new URL(request.url);
            if (pathname === "/token" && account.isRefused) {
                return Response.json({ error: "invalid_grant" }, { status: 400 });
            } else if (pathname === "/token") {
                account.tokens += 1;

                return Response.json({
                    access_token: `access-${account.tokens}`,
                    refresh_token: `refresh-${account.tokens}`,
                    token_type: "Bearer",
                    expires_in: LIFETIME,
                });
            } else if (pathname === "/profile") {
                const isKnown = request.headers.get("authorization")?.startsWith("Bearer access-");

                return isKnown === true
                    ? Response.json({ emailAddress: account.address }, { status: account.status })
                    : new Response(null, { status: 401 });
            }

            return pathname === "/keys"
                ? Response.json({ keys: [published] })
                : new Response(null, { status: 200 });
        },
    });

    // take reports at two borrowers
    const reports: string[] = [];
    const statuses = new Map([
        ["one.test", 202],
        ["two.test", 202],
    ]);
    for (const hostname of statuses.keys()) {
        simulation.network.server(hostname).http({
            hostname,
            port: 443,
            fetch: async (request) => {
                const token = request.headers.get("connection-report-token") ?? "";
                reports.push(`${hostname} ${token} '${await request.text()}'`);

                return new Response(null, { status: statuses.get(hostname) ?? 404 });
            },
        });
    }

    // register the integration at the home of the publisher
    const publisher = schema.identifier("account").parse(company.accountReference.id);
    const office = await company.home(publisher, company.owner);
    await office.install(CONNECTION.build);
    const owned = office.person(company.owner).client(connectionPackage);
    const registered = await owned.integration.create({
        scope: office.scope,
        title: "Example",
        issuer: { kind: "server", url: PROVIDER },
        endpoints: {
            authorization: `${PROVIDER}/authorize`,
            token: `${PROVIDER}/token`,
            isIssuerReturned: false,
        },
        clientId: "client-1",
        authentication: "none",
        redirectUris: [REDIRECT],
        resources: [PROVIDER],
        webhook: WEBHOOK,
        isPublic: true,
    });

    // let ada sign in from their own home
    const ada = await company.universe.signIn("ada@example.org");
    const personal = Account.personal(ada.id);
    const scope = Account.home(personal);
    const home = await company.home(personal, ada);
    await home.install(CONNECTION.build);
    const own = home.person(ada).client(connectionPackage);
    const started = await own.connection.connect({
        scope,
        spec: {
            resource: PROVIDER,
            scopes: ["mail"],
            protocol: { kind: "authorization-code" },
        },
        provider: { handle: "example", issuer: PROVIDER },
        redirectUri: REDIRECT,
    });
    const state = new URL(present(started.url, "the page")).searchParams.get("state");
    const parameters = { code: "code-1", state: present(state, "the state") };
    await own.connection.complete({ scope, id: started.id, parameters });
    await home.settle();

    // lend the account to an app of the company, and to one of ada's home
    const release = await TestRelease.of(JOTTER, crypto);
    const first = principal.installation.reference(company.scope, await company.install(release));
    const second = principal.installation.reference(home.scope, await home.install(release));
    await company.owner.client(objectPackage).relationship.create({
        object: space.reference(company.accountReference.id, company.scope),
        role: Role.VIEWER,
        subject: ada.subject,
    });
    const as = async (from: TestSpace, caller: Subject) => {
        const served = await from.space;
        const url = served.machine.directory;

        return served
            .session(served.identityOf(caller))
            .client(connectionPackage, { partition: scope, url });
    };
    const lend = async (from: TestSpace, borrower: typeof first, host: string) => {
        const lent = await own.loan.create({
            scope,
            parent: connection.reference(scope, started.id),
            borrower,
            installation: borrower,
            object: borrower,
            scopes: [],
        });
        const client = await as(from, borrower);
        const id = loan.identifier(lent.id);
        const token = `secret of ${host}`;
        const request = { scope, id, receiver: `https://${host}/reports`, token };

        return { id, scope, watch: async () => await client.loan.watch(request) };
    };

    // send a report of the provider to the home of the publisher
    const report = async (address: string, claims: { readonly email?: string } = {}) => {
        const now = Math.floor(environment.clock.now() / 1000);
        const token = await Jwt.sign(
            { iss: PROVIDER, aud: AUDIENCE, exp: now + 60, email: "push@provider.test", ...claims },
            { alg: "ES256", kid: "key-1" },
            pair.privateKey,
            crypto,
        );
        const data = new TextEncoder().encode(JSON.stringify({ emailAddress: address }));
        const response = await office.server(connectionPackage).fetch(
            new Request(`https://office.test/webhooks/${registered.id}`, {
                method: "POST",
                headers: { authorization: `Bearer ${token}` },
                body: JSON.stringify({ message: { data: data.toBase64() } }),
            }),
        );

        await response.body?.cancel();

        return response.status;
    };
    const settle = async () => {
        await simulation.idle();
        await office.settle();
        await home.settle();
    };
    const watches = async () =>
        (await office.database.select().from(watch.table)).map((row) => [
            row.connection.id === started.id,
            row.account.includes("ada"),
            row.reportedAt,
        ]);

    return {
        company,
        office,
        home,
        own,
        scope,
        first,
        second,
        registered,
        started,
        account,
        reports,
        statuses,
        lend,
        report,
        settle,
        watches,
        as,
    };
}

test("report a change to each borrower of the account", async () => {
    const { company, home, first, second, own, scope, reports, ...world } = await open();
    const { lend, report, settle, watches } = world;
    const one = await lend(company, first, "one.test");
    const two = await lend(home, second, "two.test");
    const targets = [await one.watch(), await two.watch()];
    await settle();

    // report a change of ada's account, then one of another account
    const statuses = [await report("ada@provider.test")];
    await settle();
    const both = reports.splice(0).toSorted();
    statuses.push(await report("bea@provider.test"));
    await settle();
    const other = reports.splice(0);

    // end one loan, and report again
    await own.loan.delete({ scope, id: one.id });
    await report("ada@provider.test");
    await settle();
    const left = reports.splice(0);
    const during = await watches();

    // end the last loan, and report twice
    await own.loan.delete({ scope, id: two.id });
    statuses.push(await report("ada@provider.test"));
    await settle();
    const after = await watches();
    statuses.push(await report("ada@provider.test"));
    await settle();

    expect({ targets, statuses, both, other, left, during, after, none: reports }).toEqual({
        targets: [{ target: WEBHOOK.target }, { target: WEBHOOK.target }],
        statuses: [202, 202, 202, 202],
        both: ["one.test secret of one.test ''", "two.test secret of two.test ''"],
        other: [],
        left: ["two.test secret of two.test ''"],
        during: [[true, false, null]],
        after: [],
        none: [],
    });
});

test("send a report again until the borrower answers", async () => {
    const { company, home, first, lend, report, reports, statuses, settle, ...world } =
        await open();
    const { watch: start } = await lend(company, first, "one.test");
    await start();

    // answer with an error once, then with success
    statuses.set("one.test", 503);
    await report("ada@provider.test");
    await settle();
    const [failed] = await home.database.select().from(receiver.table);
    statuses.set("one.test", 202);
    await company.simulation.run(company.environment.clock.now() + 60_000);
    await settle();
    const [answered] = await home.database.select().from(receiver.table);
    const sent = reports.splice(0);

    // forget a borrower that no longer takes reports
    statuses.set("one.test", 404);
    await report("ada@provider.test");
    await settle();
    const receivers = await home.database.select().from(receiver.table);
    await report("ada@provider.test");
    await settle();
    expect({
        sent: [...new Set(sent)],
        isRepeated: sent.length > 1,
        waiting: [failed?.reportedAt, answered?.reportedAt].map((at) => typeof at === "number"),
        gone: reports,
        receivers,
        watches: await world.watches(),
    }).toEqual({
        sent: ["one.test secret of one.test ''"],
        isRepeated: true,
        waiting: [true, false],
        gone: ["one.test secret of one.test ''"],
        receivers: [],
        watches: [],
    });
});

test("refuse a watch while the provider does not answer", async () => {
    const { company, first, lend, account } = await open();
    const one = await lend(company, first, "one.test");
    account.status = 503;
    expect(await refusal(one.watch())).toEqual([
        "BAD_GATEWAY",
        "SERVER_UNREACHABLE",
        "could not read the account at 'provider.test': answered 503",
    ]);
});

test("renew a watch", async () => {
    const { company, office, first, lend } = await open();
    const { watch: start } = await lend(company, first, "one.test");
    const renewals = async () =>
        (await office.database.select().from(watch.table)).map((row) => row.renewedAt);

    // watch twice, a minute apart
    await start();
    const [before, ...others] = await renewals();
    await company.simulation.sleep(60_000);
    await start();
    const after = await renewals();
    expect({ others, count: after.length }).toEqual({ others: [], count: 1 });
    expect(after[0]).toBeGreaterThan(present(before, "the first watch"));

    // record each call without the token
    const calls = (await auditedCalls(office.database)).filter(
        ({ method }) => method === "integration.watch",
    );
    expect(calls.map(({ input }) => input)).toEqual([{}, {}]);
});

test("refuse a report of another sender", async () => {
    const { company, first, lend, report, reports, settle } = await open();
    const one = await lend(company, first, "one.test");
    await one.watch();
    const status = await report("ada@provider.test", { email: "eve@provider.test" });
    await settle();
    expect({ status, reports }).toEqual({ status: 401, reports: [] });
});

test("refuse to report or watch as an app or a person", async () => {
    const { company, home, office, second, scope, started, registered, as } = await open();

    // report as an app, and watch as a person
    const app = await as(home, second);
    const target = { scope, connection: connection.identifier(started.id) };
    const reported = await refusal(app.connection.report(target));
    const person = office.person(company.owner).client(connectionPackage);
    const watched = await refusal(
        person.integration.watch({
            scope: office.scope,
            id: registered.id,
            token: "access-1",
            connection: connection.reference(scope, started.id),
        }),
    );
    expect({ reported, watched }).toEqual({
        reported: ["NOT_FOUND", "CONNECTION_NOT_FOUND", `connection '${started.id}' not found`],
        watched: ["FORBIDDEN", "PRIMARY_DENIED", "watch is forbidden: must be an installation"],
    });
});

test("watch through an integration without a webhook", async () => {
    const { company, office, home, first, registered, lend } = await open();
    const one = await lend(company, first, "one.test");
    const receivers = async () =>
        (await home.database.select().from(receiver.table)).map(({ url, token }) => [url, token]);
    await one.watch();
    const before = await receivers();

    // remove the webhook, and watch again
    const publisher = office.person(company.owner).client(connectionPackage);
    await publisher.integration.update({ scope: office.scope, id: registered.id, webhook: null });
    const answer = await one.watch();
    expect({ before, answer, after: await receivers() }).toEqual({
        before: [["https://one.test/reports", "secret of one.test"]],
        answer: { target: null },
        after: [["https://one.test/reports", "secret of one.test"]],
    });
});

test("report a sign-in that works again", async () => {
    // end the grant of an account, then take its reports without a provider's
    const { company, home, first, own, scope, started, account, reports, lend, settle } =
        await open();
    const { simulation } = company;
    const one = await lend(company, first, "one.test");
    const reasons: unknown[] = [];
    const pass = async () => {
        await settle();
        const row = await own.connection.get({ scope, id: started.id });
        reasons.push(row.conditions["authorized"]?.reason);

        return reports.splice(0).length;
    };
    account.isRefused = true;
    await simulation.sleep(LIFETIME * 1000);
    const ended = await pass();
    const answer = await one.watch();
    const waiting = await pass();

    // sign in again
    account.isRefused = false;
    const page = await own.connection.authorize({ scope, id: started.id, redirectUri: REDIRECT });
    const state = new URL(present(page.url, "the page")).searchParams.get("state");
    const parameters = { code: "code-2", state: present(state, "the state") };
    await own.connection.complete({ scope, id: started.id, parameters });
    const signed = await pass();

    // refresh the token without another report
    await simulation.sleep(LIFETIME * 1000);
    const refreshed = await pass();
    const [left] = await home.database.select().from(receiver.table);
    expect({ ended, answer, waiting, signed, refreshed, reasons, left: left?.reportedAt }).toEqual({
        ended: 0,
        answer: { target: null },
        waiting: 0,
        signed: 1,
        refreshed: 0,
        reasons: ["Expired", "Expired", "Synced", "Synced"],
        left: null,
    });
});
