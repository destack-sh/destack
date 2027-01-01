import { expect, test } from "@destack/test";
import { Identifier, present, schema } from "@destack/schema";
import {
    CLIENT_SIGN_IN_PATH,
    FACTOR_ENROLLMENT_PATH,
    HOME_LOCATION_PATH,
    REVOCATION_PATH,
    SIGN_OUT_PATH,
    TOKEN_PATH,
} from "../authentication/path.ts";
import { Pkce } from "@destack/access/token";
import { TokenResponse } from "../authentication/token.ts";
import { client, type Phone } from "../object/client.ts";
import accountPackage from "../package.ts";
import { ISSUER, TestAccount, TestBrowser, UNIVERSE } from "../test/index.ts";
import { ACCOUNT_RESOURCE, LOOPBACK } from "../test/oauth.ts";

/** An hour in milliseconds, after which a confirmation no longer counts. */
const HOUR = 60 * 60_000;

/** What a phone tells about itself. */
const PHONE = {
    name: "iPhone",
    platform: "iOS",
    platformVersion: "27.2",
    model: "iPhone18,1",
    version: "2026.11.0",
} as const;

/** A refusal's reason, as the issuer answers a call it refuses. */
const Refusal = schema.looseObject({ reason: schema.string() });

/** Sign a person's new device in at a redirect, returning its client and tokens. */
async function signInDevice(fixture: TestAccount, browser: TestBrowser, redirectUri: string) {
    const clientId = Identifier.create("client", fixture.environment);
    const redeemed = await fixture.authorize(browser, {
        clientId,
        redirectUri,
        scope: "openid profile offline_access",
        state: "state",
        resource: ACCOUNT_RESOURCE,
    });

    return { clientId, tokens: TokenResponse.parse(await redeemed.json()) };
}

/** Sign a phone in through its sheet, a browser of its own, returning the pages it passed. */
async function signInPhone(fixture: TestAccount, email: string, sheet = fixture.browser()) {
    // ask for a fresh sign-in, as the app does
    const clientId = Identifier.create("client", fixture.environment);
    const verifier = Pkce.verifier(fixture.environment.random);
    const redirectUri = UNIVERSE.mobileRedirect;
    const query = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: "openid profile offline_access",
        state: "state",
        prompt: "login",
        resource: ACCOUNT_RESOURCE,
        code_challenge: await Pkce.challenge(verifier, fixture.environment.crypto),
        code_challenge_method: "S256",
    });

    // follow the issuer until it returns to the app
    const pages: string[] = [];
    const callback = await sheet.authorize(
        `${ISSUER}/oauth2/authorize?${query}`,
        { email, code: () => fixture.code() },
        (url) => {
            pages.push(url.pathname);

            return url.href.startsWith(redirectUri);
        },
    );

    // redeem the code
    const code = present(new URL(callback).searchParams.get("code"), "the authorization code");
    const redeem = async () =>
        await fixture.browser().fetch(
            TOKEN_PATH,
            new URLSearchParams({
                grant_type: "authorization_code",
                code,
                redirect_uri: redirectUri,
                client_id: clientId,
                code_verifier: verifier,
            }),
        );
    const redeemed = await redeem();

    return { clientId, pages, redeem, tokens: TokenResponse.parse(await redeemed.json()) };
}

/** Sign a web view in as the app does: ask without cookies, then store the answered ones. */
async function signInView(
    fixture: TestAccount,
    view: TestBrowser,
    token?: string,
    phone: Phone = PHONE,
): Promise<[status: number, body: unknown]> {
    // ask by the token alone
    const headers = {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    };
    const answered = await fixture.fetch(
        new Request(`${ISSUER}${CLIENT_SIGN_IN_PATH}`, {
            method: "POST",
            headers,
            body: JSON.stringify(phone),
        }),
    );

    // store the session in the web view
    for (const cookie of answered.headers.getSetCookie()) {
        const [, name, value] = present(/^([^=]+)=([^;]*)/u.exec(cookie), "a cookie");
        view.cookies.set(present(name, "its name"), present(value, "its value"));
    }

    return [answered.status, await answered.json()];
}

test("sign a phone's web view in and out", async () => {
    // sign a phone in through its sheet
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    const { clientId, pages, tokens } = await signInPhone(fixture, "ada@example.com");
    const read = async () => {
        const found = await person
            .client(accountPackage)
            .client.get(client.reference(person.id, clientId));

        return [found.kind, found.revokedAt === null];
    };
    const registered = await read();

    // sign its web view in, which opens Home
    const view = fixture.browser();
    const signedIn = await signInView(fixture, view, tokens.access_token);
    const opened = await view.navigate(HOME_LOCATION_PATH);

    // sign another client in from the web view, and refuse a sensitive change
    const continued = await signInDevice(fixture, view, LOOPBACK);
    const sensitive = await view.fetch(FACTOR_ENROLLMENT_PATH, { kind: "authenticator" });

    // sign out in the web view, which ends the phone's client
    const signedOut = await view.fetch(SIGN_OUT_PATH, {});
    const ended = await read();
    const refreshed = await fixture.browser().fetch(
        TOKEN_PATH,
        new URLSearchParams({
            grant_type: "refresh_token",
            client_id: clientId,
            refresh_token: present(tokens.refresh_token, "the refresh token"),
        }),
    );

    // expect the other browser signed in still
    const other = await browser.navigate(HOME_LOCATION_PATH);
    expect({
        pages,
        registered,
        signedIn,
        opened: TestBrowser.location(opened),
        continued: continued.tokens.scope,
        sensitive: [sensitive.status, Refusal.parse(await sensitive.json()).reason],
        signedOut: signedOut.status,
        ended,
        refreshed: refreshed.status,
        other: TestBrowser.location(other),
    }).toEqual({
        pages: ["/oauth/oauth2/authorize", "/sign-in", "/oauth/oauth2/authorize", "/callback"],
        registered: ["mobile", true],
        signedIn: [200, { status: true }],
        opened: UNIVERSE.page("start").href,
        continued: "openid profile offline_access",
        sensitive: [401, "ASSURANCE_UNAUTHENTICATED"],
        signedOut: 200,
        ended: ["mobile", false],
        refreshed: 401,
        other: UNIVERSE.page("start").href,
    });
});

test("describe a phone", async () => {
    // sign a phone in
    await using fixture = await TestAccount.open();
    const { person } = await fixture.signInBrowser("ada@example.com", "ada");
    const { clientId, tokens } = await signInPhone(fixture, "ada@example.com");
    const objects = person.client(accountPackage);
    const open = async (phone: Phone) => {
        await signInView(fixture, fixture.browser(), tokens.access_token, phone);
        const found = await objects.client.get(client.reference(person.id, clientId));
        const { name, platform, platformVersion, model, version } = found;

        return { name, platform, platformVersion, model, version };
    };

    // open it, rename it, and open it again on a newer system
    const first = await open(PHONE);
    await objects.client.update({ scope: person.id, id: clientId, name: "Ada's phone" });
    const newer = { ...PHONE, platformVersion: "27.3" };

    // expect the new system and the person's name
    expect([first, await open(newer)]).toEqual([PHONE, { ...newer, name: "Ada's phone" }]);
});

test("sign a phone out by revoking its session", async () => {
    // sign a phone and its web view in
    await using fixture = await TestAccount.open();
    const { person } = await fixture.signInBrowser("ada@example.com", "ada");
    const { clientId, tokens } = await signInPhone(fixture, "ada@example.com");
    await signInView(fixture, fixture.browser(), tokens.access_token);

    // revoke the session from another device, as the security settings do
    const objects = person.client(accountPackage);
    const where = { client: { id: clientId }, revokedAt: { isNull: true } } as const;
    const opened = await objects.session.findMany({ scope: person.id, where });
    for (const { id } of opened) {
        await objects.session.revoke({ userId: person.id, id });
    }

    // expect the phone revoked with it
    const ended = await objects.client.get(client.reference(person.id, clientId));
    expect([opened.length, ended.revokedAt]).toEqual([1, fixture.clock.now()]);
});

test("end the session of a mobile sign-in", async () => {
    // sign a phone in through its sheet, beside a browser
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    const objects = person.client(accountPackage);
    const sessions = async () =>
        await objects.session.findMany({
            scope: person.id,
            where: { revokedAt: { isNull: true } },
        });
    const devices = async () => {
        const clients = await objects.client.findMany({
            scope: person.id,
            where: { revokedAt: { isNull: true } },
        });

        return [...(await sessions()), ...clients].map(({ id }) => id).toSorted();
    };
    const before = await devices();
    const signedInAt = fixture.clock.now();
    const sheet = fixture.browser();
    const { clientId, redeem, tokens } = await signInPhone(fixture, "ada@example.com", sheet);

    // read the person's devices, and ask whom the sheet signs in
    const after = await devices();
    const asked = await sheet.navigate(HOME_LOCATION_PATH);

    // renew the phone later, and open its web view
    await fixture.simulation.jump(signedInAt + HOUR);
    const renewed = await fixture.browser().fetch(
        TOKEN_PATH,
        new URLSearchParams({
            grant_type: "refresh_token",
            client_id: clientId,
            refresh_token: present(tokens.refresh_token, "the refresh token"),
        }),
    );
    const { access_token: token } = TokenResponse.parse(await renewed.json());
    const view = fixture.browser();
    const opened = await signInView(fixture, view, token);

    // refuse a sensitive change, confirm the person, and change it
    const refused = await view.fetch(FACTOR_ENROLLMENT_PATH, { kind: "authenticator" });
    await view.issuer.sendCode("ada@example.com");
    await view.issuer.verify({ kind: "email", code: await fixture.code() });
    const changed = await view.fetch(FACTOR_ENROLLMENT_PATH, { kind: "authenticator" });

    // redeem the code again
    const linked = (await sessions()).filter(({ id }) => !after.includes(id));
    const repeated = await redeem();

    // expect the browser and the phone alone
    const other = await browser.navigate(HOME_LOCATION_PATH);
    expect({
        after,
        asked: TestBrowser.location(asked),
        opened,
        refused: [refused.status, Refusal.parse(await refused.json()).reason],
        changed: changed.status,
        linked: linked.map((row) => row.client?.id),
        repeated: [repeated.status, await repeated.json()],
        other: TestBrowser.location(other),
    }).toEqual({
        after: [...before, clientId].toSorted(),
        asked: UNIVERSE.page("signIn").href,
        opened: [200, { status: true }],
        refused: [401, "ASSURANCE_UNAUTHENTICATED"],
        changed: 200,
        linked: [clientId],
        repeated: [
            400,
            {
                error: "invalid_grant",
                error_description: "code is invalid: unknown or belongs to another client",
            },
        ],
        other: UNIVERSE.page("start").href,
    });
});

test("keep the session a browser had before a mobile sign-in", async () => {
    // sign a phone in through the browser the person is signed in on
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    const sessions = async () =>
        await person
            .client(accountPackage)
            .session.findMany({ scope: person.id, where: { revokedAt: { isNull: true } } });
    const before = await sessions();
    await fixture.simulation.jump(fixture.clock.now() + 1000);
    await signInPhone(fixture, "ada@example.com", browser);

    // expect the earlier session alone, which the sign-in left open
    const after = await sessions();
    expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
});

test("end the session of another person at a mobile sign-in", async () => {
    // sign a phone in through a browser another person is signed in on
    await using fixture = await TestAccount.open();
    const { person: grace, browser } = await fixture.signInBrowser("grace@example.com", "grace");
    const { person: ada } = await fixture.signInBrowser("ada@example.com", "ada");
    const sessions = async (person: typeof ada) => {
        const where = { revokedAt: { isNull: true } } as const;
        const rows = await person
            .client(accountPackage)
            .session.findMany({ scope: person.id, where });

        return rows.map(({ id }) => id);
    };
    const [adas, graces] = [await sessions(ada), await sessions(grace)];
    await fixture.simulation.jump(fixture.clock.now() + 1000);
    const { tokens } = await signInPhone(fixture, "ada@example.com", browser);

    // expect the phone signed in, and the browser signed out of its one session
    const view = await signInView(fixture, fixture.browser(), tokens.access_token);
    const asked = await browser.navigate(HOME_LOCATION_PATH);
    expect({
        view,
        asked: TestBrowser.location(asked),
        grace: [graces.length, (await sessions(grace)).length],
        ada: (await sessions(ada)).filter((id) => adas.includes(id)),
    }).toEqual({
        view: [200, { status: true }],
        asked: UNIVERSE.page("signIn").href,
        grace: [2, 1],
        ada: adas,
    });
});

test("keep a computer signed in after its browser changes", async () => {
    // sign a computer in through a browser, as the command line does
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    await fixture.signInBrowser("grace@example.com", "grace");
    const { clientId, tokens } = await signInDevice(fixture, browser, LOOPBACK);
    const renew = async (token: string | undefined) => {
        const renewed = await fixture.browser().fetch(
            TOKEN_PATH,
            new URLSearchParams({
                grant_type: "refresh_token",
                client_id: clientId,
                refresh_token: present(token, "the refresh token"),
            }),
        );

        return [renewed.status, schema.looseObject({}).parse(await renewed.json())] as const;
    };

    // sign the same person in again, then another
    const statuses: number[] = [];
    let token = tokens.refresh_token;
    for (const email of ["ada@example.com", "grace@example.com"]) {
        await browser.signIn(email, () => fixture.code());
        const [status, body] = await renew(token);
        statuses.push(status);
        token = TokenResponse.partial().parse(body).refresh_token ?? token;
    }

    // expect the computer signed in after both
    const found = await person
        .client(accountPackage)
        .client.get(client.reference(person.id, clientId));
    expect([statuses, found.revokedAt]).toEqual([[200, 200], null]);
});

test("sign a phone out by revoking its token", async () => {
    // sign a phone and its web view in
    await using fixture = await TestAccount.open();
    const { person } = await fixture.signInBrowser("ada@example.com", "ada");
    const { clientId, tokens } = await signInPhone(fixture, "ada@example.com");
    await signInView(fixture, fixture.browser(), tokens.access_token);

    // revoke the token as the app does once the web view signed out, then once more
    const revoke = async () =>
        await fixture.browser().fetch(
            REVOCATION_PATH,
            new URLSearchParams({
                client_id: clientId,
                token: present(tokens.refresh_token, "the refresh token"),
            }),
        );
    const revoked = [(await revoke()).status, (await revoke()).status];

    // expect the phone and its session revoked
    const objects = person.client(accountPackage);
    const ended = await objects.client.get(client.reference(person.id, clientId));
    const sessions = await objects.session.findMany({
        scope: person.id,
        where: { client: { id: clientId } },
    });
    const now = fixture.clock.now();
    expect({
        revoked,
        client: ended.revokedAt,
        sessions: sessions.map(({ revokedAt }) => revokedAt),
    }).toEqual({ revoked: [200, 401], client: now, sessions: [now] });
});

test("refuse a web view of any other client", async () => {
    // sign a computer in, and revoke a phone
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    const computer = await signInDevice(fixture, browser, LOOPBACK);
    const phone = await signInPhone(fixture, "ada@example.com");
    await person.client(accountPackage).client.revoke({ scope: person.id, id: phone.clientId });

    // sign in without a token, as the computer and as the revoked phone
    const tokens = [undefined, computer.tokens.access_token, phone.tokens.access_token];
    const refused = [];
    for (const token of tokens) {
        const view = fixture.browser();
        const [status, body] = await signInView(fixture, view, token);
        refused.push([status, Refusal.parse(body).reason, view.cookies.size]);
    }
    expect(refused).toEqual([
        [401, "SIGN_IN_UNAUTHENTICATED", 0],
        [401, "SIGN_IN_UNAUTHENTICATED", 0],
        [401, "SIGN_IN_UNAUTHENTICATED", 0],
    ]);
});

test("refuse a phone without a fresh sign-in", async () => {
    // send a signed-in browser to the sign-in of the app
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    const clientId = Identifier.create("client", fixture.environment);
    const verifier = Pkce.verifier(fixture.environment.random);
    const query = {
        response_type: "code",
        client_id: clientId,
        redirect_uri: UNIVERSE.mobileRedirect,
        scope: "openid profile offline_access",
        code_challenge: await Pkce.challenge(verifier, fixture.environment.crypto),
        code_challenge_method: "S256",
    };
    await fixture.simulation.jump(fixture.clock.now() + 1000);

    // expect a refusal without a login prompt, a sign-in with one, and no phone
    const answers = [];
    for (const prompt of [{}, { prompt: "consent" }, { prompt: "login" }]) {
        const asked = new URLSearchParams({ ...query, ...prompt });
        const answered = await browser.fetch(`/oauth2/authorize?${asked}`);
        const location = TestBrowser.location(answered);
        const description = new URL(location).searchParams.get("error_description");
        answers.push([location.split("?")[0], description]);
    }
    const phones = await person
        .client(accountPackage)
        .client.findMany({ scope: person.id, where: { id: clientId } });
    const refusal = "prompt is invalid: a phone must ask for login";
    expect([answers, phones]).toEqual([
        [
            [UNIVERSE.mobileRedirect, refusal],
            [UNIVERSE.mobileRedirect, refusal],
            [UNIVERSE.page("signIn").href, null],
        ],
        [],
    ]);
});
