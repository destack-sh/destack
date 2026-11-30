import { principal } from "@destack/access";
import { and, eq } from "@destack/db";
import { connectBunSqlite } from "@destack/db/bun";
import { MemoryKeychain } from "@destack/identity";
import { Bookmark, ObjectRemote } from "@destack/object/client";
import { ObjectClient } from "@destack/object/device";
import { present, schema } from "@destack/schema";
import { ObjectReference, RequestId, Scope, Subject } from "@destack/sync";
import { expect, onTestFinished, refusal, single, test } from "@destack/test";
import { account } from "../object/account.ts";
import { client } from "../object/client.ts";
import accountPackage from "../package.ts";
import { SignUp } from "../better-auth/sign-up.ts";
import { TestAccount, TestBrowser, ISSUER, ORIGIN, type TestPerson } from "../test/index.ts";
import { Issuer } from "../client/issuer.ts";
import { ClientKey } from "./client-key.ts";
import { SessionStore } from "./session.ts";
import { login, Login } from "./login.ts";
import { NativeClient } from "./client.ts";
import { SimulatedClock } from "@destack/environment/simulation";

/** The time the native device's clock reads, in UTC epoch milliseconds: 2026-01-01. */
const NOW = 1_767_225_600_000;

/** The native device the fixtures sign people in on. */
const DEVICE = schema.identifier("device").parse("device-01996ab0-0000-7000-8000-0000000000e1");

/** The native device as the creator of its logins. */
const WRITER = principal.device.reference(Scope.universe.id, DEVICE);

/** The person signed in on the issuer's pages. */
const EMAIL = "ada@example.com";

/** Allow a browser sign-in on the issuer's consent page, returning the loopback redirect. */
async function consent(browser: TestBrowser, url: string): Promise<string> {
    // follow the authorization to the consent view and allow it there
    const view = TestBrowser.location(await browser.fetch(url));

    return browser.consent(view, "approve");
}

/** The login a sign-in writes for a person on the native device. */
function loginRow(signedIn: { id: string; client: ObjectReference }, person: TestPerson) {
    return {
        id: signedIn.id,
        scope: DEVICE,
        issuer: ISSUER,
        subject: principal.user.reference(Scope.universe.id, person.id),
        client: signedIn.client,
        name: EMAIL,
        status: "authenticated",
        labels: {},
        createdAt: NOW,
        createdBy: Subject.object(WRITER),
        updatedAt: NOW,
        updatedBy: Subject.object(WRITER),
        revision: 1,
    };
}

/** Read the clients of a person, oldest first. */
async function nativeClients(accounts: TestAccount, person: TestPerson) {
    const rows = await accounts.database
        .select({ id: client.table.id, revokedAt: client.table.revokedAt })
        .from(client.table)
        .where(and(eq(client.table.scope, person.id), eq(client.table.kind, "native")))
        .orderBy(client.table.createdAt, client.table.id);

    return rows.map((row) => ({ id: row.id, isRevoked: row.revokedAt !== null }));
}

/** Sign people in on a native device against the fixture's issuer. */
async function native(accounts: TestAccount) {
    // store the laptop's logins in a local database on its own clock, in the accounts' world
    const laptop = accounts.simulation.environment("laptop");
    const device = { ...laptop, clock: new SimulatedClock(NOW) };
    const database = await connectBunSqlite(":memory:", [], { environment: device });
    onTestFinished(() => database.close());
    const subject = principal.device.reference(Scope.universe.id, DEVICE);
    const logins = await ObjectClient.open({
        database,
        objects: { login },
        environment: device,
        scope: DEVICE,
        caller: subject,
        device: subject,
        remote: ObjectRemote.local(
            () => new TypeError("calling a server from local objects is not supported"),
        ),
    });
    onTestFinished(() => logins.close());

    // call the laptop's own loopback through its simulated network
    const { network } = laptop;

    // sign people in with the keychain's refresh tokens
    const issuer = new Issuer(ISSUER, (request) => accounts.fetch(request), laptop, new Bookmark());
    const sessions = new SessionStore(new MemoryKeychain());
    const nativeClient = new NativeClient({
        issuer,
        sessions,
        keys: new ClientKey(new MemoryKeychain(), laptop),
        logins,
        environment: laptop,
        client: {
            name: "laptop",
            platform: "macOS",
            architecture: "arm64",
            version: "2026.9.0",
        },
    });

    return { nativeClient, issuer, logins, sessions, network, laptop };
}

test("ask the issuer for a fresh sign-in within the challenged age in a step-up, which takes every factor the person enrolled", async () => {
    await using accounts = await TestAccount.open();
    const { nativeClient } = await native(accounts);

    // open the browser at the issuer and stop the sign-in before it returns
    const opened: URL[] = [];
    const stopping = new AbortController();
    const signedIn = nativeClient.browser(
        async (url) => {
            opened.push(new URL(url));
            stopping.abort();
        },
        { assurance: 2, maxAge: 900_000 },
        stopping.signal,
    );
    const stopped = await signedIn.then(
        () => "signed in",
        (error: unknown) => error,
    );
    expect(stopped).toBe(stopping.signal.reason);

    // ask for a fresh sign-in within fifteen minutes
    const asked = single(opened).searchParams;
    expect([asked.get("prompt"), asked.get("max_age")]).toEqual(["login", "900"]);
});

test("sign a person in through a browser redirect with PKCE as a new client, and forget them and their refresh token", async () => {
    await using accounts = await TestAccount.open();
    const { person: owner, browser: ownerBrowser } = await accounts.signInBrowser(EMAIL);
    const { nativeClient, logins, sessions, network } = await native(accounts);
    const before = await nativeClients(accounts, owner);

    // allow the sign-in on the consent page and return to the loopback redirect
    const callbacks: string[] = [];
    const pages: Response[] = [];
    const signedIn = await nativeClient.browser(async (url) => {
        const callback = await consent(ownerBrowser, url);
        callbacks.push(callback);
        pages.push(await network.fetch(new Request(callback)));
    });
    const callback = single(callbacks);
    const page = single(pages);

    // expect a login of the new client, storing its refresh token in the keychain
    const person = {
        issuer: ISSUER,
        subject: principal.user.reference(Scope.universe.id, owner.id),
    };
    expect({
        isStored: (await sessions.load(person)) !== undefined,
        page: [page.status, await page.text()],
        rows: await logins.query.login.findMany(),
        clients: await nativeClients(accounts, owner),
    }).toEqual({
        isStored: true,
        page: [200, "Signed in. You can close this window."],
        rows: [loginRow(signedIn, owner)],
        clients: [...before, { id: signedIn.client.id, isRevoked: false }],
    });

    // refuse a second use of the redirect, whose listener closed with the sign-in
    const origin = new URL(callback).origin;
    await expect(network.fetch(new Request(callback))).rejects.toThrow(
        `fetch failed: nothing serves ${origin}`,
    );

    // forget the person here, their refresh token and their login
    await nativeClient.forget(signedIn);
    expect({
        rows: await logins.query.login.findMany(),
        session: await sessions.load(person),
    }).toEqual({ rows: [], session: undefined });
});

test("end a login whose refresh grant the issuer refuses", async () => {
    // sign a person in through the browser, then store a refresh token the issuer does not know
    await using accounts = await TestAccount.open();
    const { person: owner, browser: ownerBrowser } = await accounts.signInBrowser(EMAIL);
    const { nativeClient, sessions, network, laptop } = await native(accounts);
    const row = await nativeClient.browser(async (url) => {
        await network.fetch(new Request(await consent(ownerBrowser, url)));
    });
    const signedIn = new Login(
        row,
        nativeClient,
        (request) => accounts.fetch(request),
        laptop,
        new Bookmark(),
    );
    const person = {
        issuer: ISSUER,
        subject: principal.user.reference(Scope.universe.id, owner.id),
    };
    await sessions.replace(person, "unknown-refresh-token");

    // refuse the refresh as signed out, and forget the refresh token
    expect({
        refused: await refusal(nativeClient.issue(signedIn)),
        session: await sessions.load(person),
    }).toEqual({
        refused: [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the login ended, so sign in again",
        ],
        session: undefined,
    });
});

test("end a login whose client was revoked", async () => {
    // sign a person in through the browser, then revoke the login's client as the person
    await using accounts = await TestAccount.open();
    const { person: owner, browser: ownerBrowser } = await accounts.signInBrowser(EMAIL);
    const { nativeClient, sessions, network, laptop } = await native(accounts);
    const row = await nativeClient.browser(async (url) => {
        await network.fetch(new Request(await consent(ownerBrowser, url)));
    });
    const signedIn = new Login(
        row,
        nativeClient,
        (request) => accounts.fetch(request),
        laptop,
        new Bookmark(),
    );
    await owner.client(accountPackage).client.revoke({
        scope: owner.id,
        id: client.identifier(row.client.id),
        requestId: RequestId.create(accounts.store.environment),
    });

    // refuse the refresh as signed out, and forget the refresh token
    const person = {
        issuer: ISSUER,
        subject: principal.user.reference(Scope.universe.id, owner.id),
    };
    expect({
        refused: await refusal(nativeClient.issue(signedIn)),
        session: await sessions.load(person),
    }).toEqual({
        refused: [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the login ended, so sign in again",
        ],
        session: undefined,
    });
});

test("fail a browser sign-in redirected by another issuer", async () => {
    await using accounts = await TestAccount.open();
    const { nativeClient, logins, network } = await native(accounts);

    // answer the redirect with another issuer
    const pages: Response[] = [];
    const failed = await refusal(
        nativeClient.browser(async (url) => {
            const asked = new URL(url).searchParams;
            const callback = new URL(present(asked.get("redirect_uri"), "the redirect"));
            callback.search = new URLSearchParams({
                code: "code-1",
                state: present(asked.get("state"), "the state"),
                iss: "https://mixup.test",
            }).toString();
            pages.push(await network.fetch(new Request(callback)));
        }),
    );

    // fail the sign-in without a login
    const page = single(pages);
    expect({
        page: [page.status, await page.text()],
        failed,
        rows: await logins.query.login.findMany(),
    }).toEqual({
        page: [400, "Sign-in failed. Start it again from Destack."],
        failed: [
            "UNAUTHORIZED",
            "SIGN_IN_UNAUTHENTICATED",
            "authentication required: the sign-in did not complete",
        ],
        rows: [],
    });
});

test("sign a person in with a device code once they approve it, and replace the client an earlier sign-in here registered", async () => {
    await using accounts = await TestAccount.open();
    const { person: owner, browser } = await accounts.signInBrowser(EMAIL);
    const { nativeClient, logins } = await native(accounts);
    const before = await nativeClients(accounts, owner);

    // wait while the person has not decided yet
    const waiting = await nativeClient.startDevice();
    const pending = await waiting.poll();

    // approve each code as the verification view does before its first poll, as the issuer paces polls
    const signInWithCode = () =>
        nativeClient.device(async (started) => {
            await browser.verify(started.userCode, "approve");
        });
    const first = await signInWithCode();
    const second = await signInWithCode();

    // expect one login of the second client, the first client revoked
    const verification = new URL(waiting.url);
    expect({
        page: `${verification.origin}${verification.pathname}`,
        pending,
        rows: await logins.query.login.findMany(),
        clients: await nativeClients(accounts, owner),
    }).toEqual({
        page: `${ORIGIN}/verification`,
        pending: 5000,
        rows: [{ ...loginRow(second, owner), revision: 2, id: first.id }],
        clients: [
            ...before,
            { id: first.client.id, isRevoked: true },
            { id: second.client.id, isRevoked: false },
        ],
    });
});

test("sign a person in with a mailed code as a new client, refusing a wrong code", async () => {
    await using accounts = await TestAccount.open();
    const owner = await accounts.signIn(EMAIL);
    const { nativeClient, logins } = await native(accounts);
    const before = await nativeClients(accounts, owner);

    // mail a code, refuse a wrong one, and sign in with the mailed one
    const started = await nativeClient.startEmail(EMAIL);
    const otp = await accounts.code();
    const wrong = await refusal(started.verify(otp === "000000" ? "111111" : "000000"));
    const signedIn = await started.verify(otp);
    expect({
        wrong,
        rows: await logins.query.login.findMany(),
        clients: await nativeClients(accounts, owner),
    }).toEqual({
        wrong: [
            "BAD_REQUEST",
            "GRANT_INVALID",
            "the token endpoint refused the request: invalid_grant: code is invalid: it is wrong or expired",
        ],
        rows: [loginRow(signedIn, owner)],
        clients: [...before, { id: signedIn.client.id, isRevoked: false }],
    });
});

test("sign a new person up with a mailed code and their handle, refusing a new email without one or with a taken one", async () => {
    await using accounts = await TestAccount.open();
    const { nativeClient, logins } = await native(accounts);
    const email = "bea@example.com";
    const signUp = SignUp.parse({
        name: "Bea",
        handle: "bea",
        regionId: "eu",
        timeZone: "Europe/Zurich",
        locale: "en",
    });

    // refuse a new email's code without a handle, then sign the person up with one
    const refused = await refusal(
        (await nativeClient.startEmail(email)).verify(await accounts.code()),
    );
    await (await nativeClient.startEmail(email, signUp)).verify(await accounts.code());

    // refuse another new email signing up with the same handle
    const taken = await refusal(
        (await nativeClient.startEmail("ben@example.com", signUp)).verify(await accounts.code()),
    );

    // read the login and the personal account the sign-up created together
    const signedIn = await logins.query.login.findFirst();
    const personal = await accounts.database
        .select({ scope: account.table.scope, kind: account.table.kind })
        .from(account.table)
        .where(eq(account.table.handle, "bea"));
    expect({ refused, taken, personal }).toEqual({
        refused: [
            "BAD_REQUEST",
            "GRANT_INVALID",
            `the token endpoint refused the request: invalid_grant: email '${email}' is invalid: nobody signed up with it, so sign up with a handle`,
        ],
        taken: [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            "the token endpoint refused the request: invalid_request: handle 'bea' is invalid: it is taken, so choose another",
        ],
        personal: [{ scope: present(signedIn, "the login").subject.id, kind: "personal" }],
    });
});

test("read a person's account through tokens refreshed after a mailed code signed them in, without a browser session", async () => {
    await using accounts = await TestAccount.open();
    const owner = await accounts.signIn(EMAIL);
    const { nativeClient, laptop } = await native(accounts);

    // sign in with the mailed code and read the person's account through a refreshed token
    const started = await nativeClient.startEmail(EMAIL);
    const signedIn = await started.verify(await accounts.code());
    const signedInLogin = new Login(
        signedIn,
        nativeClient,
        (request) => accounts.fetch(request),
        laptop,
        new Bookmark(),
    );
    const { items } = await signedInLogin.session.accounts().account.list({
        scope: signedInLogin.user.userId,
        where: { kind: "personal" },
    });
    expect(items.map((item) => item.id)).toEqual([owner.account]);
});
