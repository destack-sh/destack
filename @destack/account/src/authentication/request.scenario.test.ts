import { ObjectCollection } from "@destack/object/client";
import { PackageMount } from "@destack/object";
import { HOME_INSTALLATION } from "../object/account.ts";
import { oauthConsent } from "../object/oauth-consent.ts";
import {
    accessGrant,
    type Grant,
    type GrantPermission,
    type Permission,
    principal,
    WILDCARD,
} from "@destack/access";
import { setting } from "@destack/setting/object";
import {
    Digest,
    Identifier,
    present,
    schema,
    type JsonObject,
    type JsonValue,
} from "@destack/schema";
import { PackageId } from "@destack/package";
import { Scope, Subject } from "@destack/sync";
import { and, eq, isNull } from "@destack/db";
import { expect, onTestFinished, single, test, vi } from "@destack/test";
import {
    ConsentRequest,
    HOME_LOCATION_PATH,
    SESSION_PATH,
    SessionUser,
    SIGN_OUT_PATH,
    TokenResponse,
    verification,
} from "./index.ts";
import { AccountError } from "../error/error.ts";
import accountPackage from "../package.ts";
import objectPackage from "@destack/object/package";
import settingPackage from "@destack/setting/package";
import {
    Account,
    DEVICE_CLIENT_NAME,
    HOME_SPACE,
    placement,
    session,
    Session,
    account,
    factor,
    passkey,
    userLogin,
    space,
} from "../object/index.ts";
import { InstallationOrigin } from "../address/index.ts";
import {
    DOMAINS,
    ISSUER,
    ORIGIN,
    TestAccount,
    TestBrowser,
    TestDirectory,
    UNIVERSE,
    authenticatorCode,
    Enrollment,
    PasskeyAuthenticator,
    SIGN_UP,
    requestCode,
    TestJwt,
} from "../test/index.ts";
import { DeviceGrant, Redirect } from "../test/fixture.ts";
import { Failure } from "@destack/error";
import { AuditCaller, type ObjectType, relationship } from "@destack/object";
import { auditedCalls } from "@destack/object/test";
import { user } from "../object/user.ts";
import { Ciphertext } from "@destack/identity";

/** The notes package. */
const NOTES_PACKAGE = PackageId.parse("package-019f7480-0000-7000-8000-00000000e004");

/** The path of the stored authorization requests below the issuer. */
const AUTHORIZATION_REQUESTS = "/oauth2/requests/authorization";

/** The path of the pending device sign-ins below the issuer. */
const DEVICE_REQUESTS = "/oauth2/requests/device";

/** A refusal's reason and message, as the issuer answers a call it refuses. */
const Refusal = schema.object({ reason: schema.string(), message: schema.string() }).loose();

/** Read a refusal by its status, error and description. */
async function refused(response: Response): Promise<readonly [number, string, string]> {
    const { reason, message } = Refusal.parse(await response.json());

    return [response.status, reason, message];
}

/** Post a JSON body from another site, as a forged decision would. */
function forged(browser: TestBrowser, path: string, body: object): Promise<Response> {
    return browser.send(
        new Request(`${ISSUER}${path}`, {
            method: "POST",
            headers: { origin: "https://elsewhere.test", "content-type": "application/json" },
            body: JSON.stringify(body),
        }),
    );
}

test("ask for the requested level", async () => {
    // register a client for ada, signed in by a mailed code alone
    await using fixture = await TestAccount.open();
    const { person: owner, browser: owned } = await fixture.signInBrowser("ada@example.com");
    const redirect = "https://notes.test/callback";
    const client = await owner.client(accountPackage).application.create({
        scope: owner.id,
        name: "Notes",
        redirectUris: [redirect],
        tokenEndpointAuthMethod: "none",
        grantTypes: ["authorization_code", "refresh_token"],
    });
    const authorize = async (acr: string) => {
        const query = new URLSearchParams({
            response_type: "code",
            client_id: client.clientId,
            redirect_uri: redirect,
            scope: "openid",
            state: "state-1",
            code_challenge: "c".repeat(43),
            code_challenge_method: "S256",
            acr_values: acr,
        });
        const location = new URL(
            TestBrowser.location(await owned.fetch(`/oauth2/authorize?${query}`)),
        );

        return [`${location.origin}${location.pathname}`, location.searchParams.get("error")];
    };

    // meet the code's level, refuse a factor's she never enrolled, and refuse an unknown value
    expect([await authorize("aal1"), await authorize("aal2"), await authorize("gold")]).toEqual([
        [`${ORIGIN}/consent`, null],
        [redirect, "unmet_authentication_requirements"],
        [redirect, "invalid_request"],
    ]);
});

test("approve a client at the issuer", async () => {
    await using fixture = await TestAccount.open();
    const { person: owner, browser: owned } = await fixture.signInBrowser("ada@example.com");
    const visitor = fixture.browser();

    // register a client and authorize it, signed out and signed in
    const redirect = "https://notes.test/callback";
    const client = await owner.client(accountPackage).application.create({
        scope: owner.id,
        name: "Notes",
        redirectUris: [redirect],
        tokenEndpointAuthMethod: "none",
        grantTypes: ["authorization_code", "refresh_token"],
    });
    const authorize = `/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: client.clientId,
        redirect_uri: redirect,
        scope: "openid email",
        state: "state-1",
        code_challenge: "c".repeat(43),
        code_challenge_method: "S256",
    })}`;
    const signIn = new URL(TestBrowser.location(await visitor.fetch(authorize)));
    const consent = new URL(TestBrowser.location(await owned.fetch(authorize)));
    const requestUri = present(consent.searchParams.get("request_uri"), "the request's reference");

    // read the stored request, refuse its decision from another site, then approve it
    const read: unknown = await (
        await owned.fetch(
            `${AUTHORIZATION_REQUESTS}?${new URLSearchParams({ request_uri: requestUri })}`,
        )
    ).json();
    const forgery = await forged(owned, AUTHORIZATION_REQUESTS, {
        requestUri,
        decision: "approve",
    });
    const decided = await owned.fetch(AUTHORIZATION_REQUESTS, { requestUri, decision: "approve" });
    const { location } = schema.object({ location: schema.string() }).parse(await decided.json());
    const callback = new URL(location);

    // send the signed-out browser to sign in and the signed-in one to consent, both at the universe's origin
    expect({
        signIn: [`${signIn.origin}${signIn.pathname}`, signIn.searchParams.get("client_id")],
        consent: `${consent.origin}${consent.pathname}`,
        read,
        forgery: await refused(forgery),
        callback: [
            `${callback.origin}${callback.pathname}`,
            callback.searchParams.get("state"),
            callback.searchParams.has("code"),
        ],
    }).toEqual({
        signIn: [`${ORIGIN}/sign-in`, client.clientId],
        consent: `${ORIGIN}/consent`,
        read: {
            client: { id: client.clientId, name: "Notes" },
            scopes: ["openid", "email"],
            isLoginDue: false,
            grant: null,
        },
        forgery: [
            403,
            "ORIGIN_DENIED",
            "request is forbidden: came with origin 'https://elsewhere.test'",
        ],
        callback: [redirect, "state-1", true],
    });
});

test("approve a device", async () => {
    await using fixture = await TestAccount.open();
    const native = fixture.browser();
    const { browser } = await fixture.signInBrowser("ada@example.com");

    // request a device code for the account package as a device's new client
    const deviceClient = Identifier.create("client", fixture.environment);
    const offered = await native.fetch(
        "/oauth2/device_authorization",
        new URLSearchParams({
            client_id: deviceClient,
            scope: "openid offline_access",
            resource: PackageId.resource(accountPackage.id),
        }),
    );
    const grant = DeviceGrant.parse(await offered.json());
    const verificationRequest = new URL(grant.verification_uri_complete);

    // refuse a signed-out read, read it signed in, and approve it
    const query = new URLSearchParams({ user_code: grant.user_code });
    const signedOut = await fixture.browser().fetch(`${DEVICE_REQUESTS}?${query}`);
    const read: unknown = await (await browser.fetch(`${DEVICE_REQUESTS}?${query}`)).json();
    const decided: unknown = await (
        await browser.fetch(DEVICE_REQUESTS, { userCode: grant.user_code, decision: "approve" })
    ).json();

    // redeem the approved code as the device's client once, its tokens naming the client
    const redeem = () =>
        native.fetch(
            "/oauth2/token",
            new URLSearchParams({
                grant_type: "urn:ietf:params:oauth:grant-type:device_code",
                device_code: grant.device_code,
                client_id: deviceClient,
            }),
        );
    const redeemed = await redeem();
    const tokens = TokenResponse.parse(await redeemed.json());
    expect({
        verification: `${verificationRequest.origin}${verificationRequest.pathname}`,
        signedOut: await refused(signedOut),
        read,
        decided,
        redeemed: [redeemed.status, tokens.token_type],
        credential: TestJwt.claims(tokens.access_token).caller.credential.kind,
        reused: await answered(await redeem()),
    }).toEqual({
        verification: `${ORIGIN}/verification`,
        signedOut: [
            401,
            "SIGN_IN_UNAUTHENTICATED",
            "authentication required: the person is not signed in",
        ],
        read: {
            client: { id: deviceClient, name: DEVICE_CLIENT_NAME },
            scopes: ["openid", "offline_access"],
            status: "pending",
        },
        decided: { status: "approved" },
        redeemed: [200, "Bearer"],
        credential: "client",
        reused: [
            400,
            {
                error: "invalid_grant",
                error_description: "device code is invalid: unknown or belongs to another client",
            },
        ],
    });
});

test("show early refusals at sign-in", async () => {
    await using fixture = await TestAccount.open();
    const browser = fixture.browser();

    // authorize a client the issuer does not know
    const unknown = Identifier.create("client", fixture.environment);
    const answeredRequest = await browser.fetch(
        `/oauth2/authorize?${new URLSearchParams({ response_type: "code", client_id: unknown, redirect_uri: "https://notes.test/callback" })}`,
    );
    const location = new URL(TestBrowser.location(answeredRequest));

    // show the refusal on the sign-in view instead of the client's redirect
    expect([
        answeredRequest.status,
        `${location.origin}${location.pathname}`,
        location.searchParams.get("error"),
    ]).toEqual([302, `${ORIGIN}/sign-in`, "invalid_request"]);
});

test("sign in by mailed link", async () => {
    await using fixture = await TestAccount.open();
    await fixture.signInBrowser("ada@example.com");

    // ask for a code in a new browser, then sign in with the code the link carries
    const browser = fixture.browser();
    await browser.fetch("/email-otp/send-verification-otp", {
        email: "ada@example.com",
        type: "sign-in",
    });
    const link = new URL(present((await fixture.links()).at(-1), "the mailed link").url);
    const signedIn = await browser.fetch("/sign-in/email-otp", {
        email: link.searchParams.get("email"),
        otp: link.searchParams.get("code"),
    });

    expect({
        page: `${link.origin}${link.pathname}`,
        query: Object.fromEntries(link.searchParams),
        signedIn: signedIn.status,
        isSignedIn: browser.cookies.has(`better-auth-${new URL(ORIGIN).port}.session_token`),
    }).toEqual({
        page: `${ORIGIN}/sign-in`,
        query: { email: "ada@example.com", code: await fixture.code() },
        signedIn: 200,
        isSignedIn: true,
    });
});

test("check handles and limit wrong codes", async () => {
    await using fixture = await TestAccount.open({
        signIn: { ipAddress: { ipAddressHeaders: ["x-forwarded-for"] } },
    });
    await fixture.signInBrowser("ada@example.com", "ada");

    // check a free, a taken and an invalid handle
    const browser = fixture.browser();
    const check = async (handle: string): Promise<unknown> =>
        await (await browser.fetch(`/sign-up/handle?${new URLSearchParams({ handle })}`)).json();
    const handles = {
        free: await check("bea"),
        taken: await check("ada"),
        invalid: await check("-"),
    };

    // check a handle as it is typed, all from one address
    const read = async (path: string, init: RequestInit = {}): Promise<number> => {
        const headers = { "x-forwarded-for": "192.0.2.1", "content-type": "application/json" };
        const response = await browser.send(new Request(`${ISSUER}${path}`, { ...init, headers }));
        await response.arrayBuffer();

        return response.status;
    };
    const typed = ["a", "ad", "ada", "ada-", "ada-l", "ada-lo", "ada-lov"];
    const checks = [];
    for (const handle of typed) {
        checks.push(await read(`/sign-up/handle?${new URLSearchParams({ handle })}`));
    }

    // try a wrong code four times, a minute after the sign-up
    await fixture.simulation.jump(fixture.clock.now() + 60_000);
    const attempt = {
        method: "POST",
        body: JSON.stringify({ email: "ada@example.com", otp: "000000" }),
    };
    const attempts = [];
    for (let index = 0; index < 4; index += 1) {
        attempts.push(await read("/sign-in/email-otp", attempt));
    }

    expect({ ...handles, checks, attempts }).toEqual({
        free: { handle: "bea", availability: "available" },
        taken: { handle: "ada", availability: "taken" },
        invalid: { handle: "-", availability: "invalid" },
        // answer handle checks freely, and limit wrong codes
        checks: typed.map(() => 200),
        attempts: [401, 401, 401, 429],
    });
});

test("limit codes by email and by network", async () => {
    // take a client's address from its header, as a proxy forwards it
    await using fixture = await TestAccount.open({
        signIn: { ipAddress: { ipAddressHeaders: ["x-forwarded-for"] } },
    });
    const browser = fixture.browser();
    const post = async (path: string, address: string, body: object): Promise<unknown> => {
        const headers = { "x-forwarded-for": address, "content-type": "application/json" };
        const request = new Request(`${ISSUER}${path}`, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
        });
        const response = await browser.send(request);
        const answer = schema.looseObject({ reason: schema.string().exactOptional() });

        return answer.parse(await response.json()).reason ?? response.status;
    };

    const send = (email: string, address: string) =>
        post("/email-otp/send-verification-otp", address, { email, type: "sign-in" });

    // ask for four codes to one email, each from another network
    const inbox = [];
    for (let index = 1; index <= 4; index += 1) {
        inbox.push(await send("ada@example.com", `192.0.2.${index}`));
    }

    // enter four codes for one person, each from another network
    await fixture.signInBrowser("bea@example.com");
    await fixture.simulation.jump(fixture.clock.now() + 60_000);
    const tries = [];
    for (let index = 1; index <= 4; index += 1) {
        const guess = { email: "bea@example.com", otp: "000000" };
        tries.push(await post("/sign-in/email-otp", `192.0.2.${index}`, guess));
    }

    // ask for a code to each of 21 people from one network
    const network = [];
    for (let index = 1; index <= 21; index += 1) {
        network.push(await send(`person-${index}@example.com`, "198.51.100.1"));
    }

    // expect three codes and tries per email and twenty codes per network, each refusal by its own reason
    expect({ inbox, tries, network }).toEqual({
        inbox: [200, 200, 200, "CODE_RATE_EXHAUSTED"],
        tries: [
            "CODE_UNAUTHENTICATED",
            "CODE_UNAUTHENTICATED",
            "CODE_UNAUTHENTICATED",
            "CODE_RATE_EXHAUSTED",
        ],
        network: [...Array.from({ length: 20 }, () => 200), "RATE_EXHAUSTED"],
    });
});

test("refuse malformed reviews", async () => {
    await using fixture = await TestAccount.open();
    const { browser } = await fixture.signInBrowser("ada@example.com");

    // read both requests with no reference, and decide one with no decision
    const authorization = await browser.fetch(AUTHORIZATION_REQUESTS);
    const device = await browser.fetch(DEVICE_REQUESTS);
    const decided = await browser.fetch(AUTHORIZATION_REQUESTS, { requestUri: "urn:request" });

    expect([await refused(authorization), await refused(device), await refused(decided)]).toEqual([
        [400, "QUERY_PARAMETER_REQUIRED", "query parameter 'request_uri' is required"],
        [400, "QUERY_PARAMETER_REQUIRED", "query parameter 'user_code' is required"],
        [400, "BODY_INVALID", "request body is invalid: does not match its schema"],
    ]);
});

test("locate the person's Home", async () => {
    // sign a person up, which places their home at the region's machine, starting
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    const located = async (): Promise<unknown> =>
        await (await browser.fetch(HOME_LOCATION_PATH)).json();
    const placed = await located();
    const startingPage = await browser.navigate(HOME_LOCATION_PATH);

    // report the home serving as its machine does, then withdraw the machine's endpoint
    const home = Account.home(Account.personal(person.id));
    const row = single(
        await fixture.database
            .select()
            .from(placement.table)
            .where(eq(placement.table.spaceId, home)),
    );
    await fixture.database.transaction(
        async (transaction) =>
            await transaction
                .update(placement.table)
                .set({ status: "serving" })
                .where(eq(placement.table.spaceId, home)),
    );
    const serving = await located();
    const servingPage = await browser.navigate(HOME_LOCATION_PATH);
    await TestDirectory.writeMachine(
        fixture.database,
        row.machineId,
        row.scope,
        null,
        fixture.clock,
    );
    const unanswered = await located();
    const signedOut = await fixture.browser().fetch(HOME_LOCATION_PATH);
    const signedOutPage = await fixture.browser().navigate(HOME_LOCATION_PATH);

    expect({
        placed,
        serving,
        unanswered,
        signedOut: [signedOut.status, await signedOut.json()],
        pages: [startingPage, servingPage, signedOutPage].map((page) => [
            page.status,
            TestBrowser.location(page),
        ]),
    }).toEqual({
        placed: { status: "starting" },
        serving: {
            status: "serving",
            url: `${UNIVERSE.url("ada.destack.space")}/`,
        },
        unanswered: { status: "starting" },
        signedOut: [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "SIGN_IN_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: the person is not signed in",
            },
        ],
        pages: [
            [302, UNIVERSE.page("start").href],
            [302, `${UNIVERSE.url("ada.destack.space")}/`],
            [302, UNIVERSE.page("signIn").href],
        ],
    });
});

test("grant signed installation requests", async () => {
    // ask the owner for notes' grant
    await using fixture = await TestAccount.open();
    const { owner, browser, notes, origin, asked, description, unsigned, consent, ask } =
        await askGrant(fixture);
    const requestUri = present(consent.searchParams.get("request_uri"), "the request's reference");

    // review it, then approve it for this sign-in alone
    const read: unknown = await (
        await browser.fetch(
            `${AUTHORIZATION_REQUESTS}?${new URLSearchParams({ request_uri: requestUri })}`,
        )
    ).json();
    const decided = await browser.fetch(AUTHORIZATION_REQUESTS, {
        requestUri,
        decision: "approve-once",
    });
    const { location } = schema.object({ location: schema.string() }).parse(await decided.json());
    const callback = new URL(location);
    const granted = single(
        await fixture.database
            .select()
            .from(accessGrant)
            .where(eq(accessGrant.delegateId, notes.id)),
    );
    const signedIn = single(
        await fixture.database
            .select({ id: session.table.id })
            .from(session.table)
            .where(and(eq(session.table.userId, owner.id), isNull(session.table.clientId))),
    );

    // sign the owner in again in another browser, which is asked again and may allow it once again
    const later = fixture.browser();
    await later.signIn(owner.email, () => fixture.code());
    const again = await ask(later);
    const decidedAgain = await later.fetch(AUTHORIZATION_REQUESTS, {
        requestUri: present(again.searchParams.get("request_uri"), "the second request"),
        decision: "approve-once",
    });

    // refuse the unsigned one on the sign-in view, show the grant to approve, and grant it within the session
    expect({
        unsigned: [
            unsigned.pathname,
            unsigned.searchParams.get("error"),
            unsigned.searchParams.get("error_description"),
        ],
        consent: `${consent.origin}${consent.pathname}`,
        read,
        callback: [
            `${callback.origin}${callback.pathname}`,
            callback.searchParams.get("state"),
            callback.searchParams.has("code"),
        ],
        granted: [granted.permissions, granted.sessionId === signedIn.id],
        again: [`${again.origin}${again.pathname}`, decidedAgain.status],
    }).toEqual({
        unsigned: [
            "/sign-in",
            "invalid_request",
            "request is invalid: push a signed request to the pushed authorization endpoint",
        ],
        consent: `${ORIGIN}/consent`,
        read: {
            client: { id: origin, name: "notes" },
            scopes: ["openid", "profile"],
            isLoginDue: false,
            grant: {
                type: "destack_grant",
                delegate: notes,
                installation: "notes",
                package: "@example/notes",
                packageId: NOTES_PACKAGE,
                space: `@${owner.handle}`,
                permissions: [{ entry: asked, within: "home", description }],
            },
        },
        callback: [`${origin}/.destack/callback`, "state-1", true],
        granted: [[asked], true],
        again: [`${ORIGIN}/consent`, 200],
    });
});

test("grant normal permissions without consent", async () => {
    // ask the owner for a normal permission
    await using fixture = await TestAccount.open();
    const { notes, origin, asked, consent } = await askGrant(fixture, {
        permission: setting.permission("read"),
    });
    const grants = await fixture.database
        .select({ permissions: accessGrant.permissions, sessionId: accessGrant.sessionId })
        .from(accessGrant)
        .where(eq(accessGrant.delegateId, notes.id));

    // return a code and merge the grant
    expect({
        returned: [`${consent.origin}${consent.pathname}`, consent.searchParams.has("code")],
        grants,
    }).toEqual({
        returned: [`${origin}/.destack/callback`, true],
        grants: [{ permissions: [asked], sessionId: null }],
    });
});

test("list and revoke consents", async () => {
    // ask the owner for notes' grant and approve it lastingly
    await using fixture = await TestAccount.open();
    const { owner, browser, notes, origin, consent } = await askGrant(fixture);
    const requestUri = present(consent.searchParams.get("request_uri"), "the request's reference");
    await browser.fetch(AUTHORIZATION_REQUESTS, { requestUri, decision: "approve" });
    const now = fixture.environment.clock.now();

    // list the owner's consents, revoke notes', and list them again
    const consents = browser.objects.oauthConsent;
    const shown = async () =>
        (await consents.findMany({ scope: owner.id, orderBy: { clientId: "asc" } })).map(
            ({ clientId, name, scopes, grantedAt }) => ({ clientId, name, scopes, grantedAt }),
        );
    const listed = await shown();
    const granted = present(
        (await consents.findMany({ scope: owner.id, where: { clientId: origin } }))[0],
        "notes' consent",
    );
    await consents.revoke(oauthConsent.target(granted));
    const after = await shown();
    const grants = await fixture.database
        .select({ delegation: accessGrant.delegation })
        .from(accessGrant)
        .where(eq(accessGrant.delegateId, notes.id));

    // revoke notes' consent, and leave its grant and the browser's consent
    const device = {
        clientId: owner.clientId,
        name: "Destack app",
        scopes: ["openid", "profile", "offline_access"],
        grantedAt: now,
    };
    const lasting = {
        clientId: origin,
        name: "notes",
        scopes: ["openid", "profile"],
        grantedAt: now,
    };
    expect({ listed, after, grants }).toEqual({
        listed: [device, lasting].toSorted((first, second) =>
            first.clientId.localeCompare(second.clientId),
        ),
        after: [device],
        grants: [{ delegation: "self" }],
    });
});

test("revoke sign-in grants at sign-out", async () => {
    // approve notes' grant for this sign-in alone
    await using fixture = await TestAccount.open();
    const notes = await askGrant(fixture);
    const once = present(notes.consent.searchParams.get("request_uri"), "notes' request");
    await notes.browser.fetch(AUTHORIZATION_REQUESTS, {
        requestUri: once,
        decision: "approve-once",
    });
    const granted = async () =>
        (
            await fixture.database
                .select()
                .from(accessGrant)
                .where(eq(accessGrant.delegateId, notes.notes.id))
        ).map((row) => [row.delegateId, row.sessionId === null, row.expiresAt === null]);
    const before = await granted();

    // sign the browser out
    await notes.browser.fetch("/sign-out", {});

    // bind the grant to the sign-in and its expiry, then revoke it with the sign-out
    expect({ before, after: await granted() }).toEqual({
        before: [[notes.notes.id, false, false]],
        after: [],
    });
});

test("refuse a mismatched grant", async () => {
    // sign notes' origin's request for a grant naming tasks
    await using fixture = await TestAccount.open();
    const { browser, push } = await grantAsker(fixture, { named: "tasks" });
    const pushed = await push(browser);

    // refuse the push
    expect([pushed.status, await pushed.json()]).toEqual([
        400,
        {
            error: "invalid_request_object",
            error_description:
                "request object is invalid: the grant names another installation than the origin asking",
        },
    ]);
});

test("ask at Home for another installation's grant", async () => {
    // sign the request of Home's origin for a grant naming tasks
    await using fixture = await TestAccount.open();
    const { consent } = await askGrant(fixture, { at: HOME_INSTALLATION, named: "tasks" });

    // send the owner to consent
    expect([consent.pathname, consent.searchParams.get("error")]).toEqual(["/consent", null]);
});

test("refuse a grant to another delegate", async () => {
    // sign tasks' origin's request for notes' grant
    await using fixture = await TestAccount.open();
    const { browser, push } = await grantAsker(fixture, { asker: "tasks" });
    const pushed = await push(browser);

    // refuse the push
    expect([pushed.status, await pushed.json()]).toEqual([
        400,
        {
            error: "invalid_request_object",
            error_description:
                "request object is invalid: a space signs grants for its own installation",
        },
    ]);
});

test("grant personal permissions in the person's own account alone", async () => {
    // sign a guest in beside the owner of the space with notes
    await using fixture = await TestAccount.open();
    const { owner, notes, push, ask } = await grantAsker(fixture);
    const { person: guest, browser } = await fixture.signInBrowser("gus@example.com");
    const everything = { permission: WILDCARD, scope: guest.id } as const;
    const rows = {
        permission: setting.permission("write"),
        scope: guest.id,
        where: { installation: notes.id },
    };

    const { scope: team } = present(
        await fixture.database
            .snapshot()
            .read(space.table)
            .findFirst({ where: { id: space.identifier(notes.scope) } }),
        "the space with notes",
    );
    const [itself] = ConsentRequest.onSpace({ scope: team, id: notes.scope });

    // ask the guest for everything in their home, for their sessions, for the rows of notes and for its space
    const outcome = async (entry: GrantPermission) => {
        const pushed = schema
            .looseObject({ request_uri: schema.string() })
            .parse(await (await push(browser, entry)).json());
        const query = new URLSearchParams({ request_uri: pushed.request_uri });
        const reviewed = await browser.fetch(`${AUTHORIZATION_REQUESTS}?${query}`);
        const decided = await browser.fetch(AUTHORIZATION_REQUESTS, {
            requestUri: pushed.request_uri,
            decision: "approve",
        });

        return [reviewed.status, decided.status];
    };
    const asked = {
        everything: await outcome(everything),
        sessions: await outcome({ permission: session.permission("read"), scope: guest.id }),
        rows: (await ask(browser, rows)).pathname,
        space: (await ask(browser, itself)).pathname,
    };

    // redeem grants of everything that the guest and the owner gave to notes with their own clients
    const grants = [guest.id, owner.id].map(
        (person): Pick<Grant, "delegator" | "delegate" | "permissions"> => ({
            delegator: principal.user.reference(Scope.universe.id, person),
            delegate: notes,
            permissions: [
                { permission: WILDCARD, scope: person },
                { ...rows, scope: person },
            ],
        }),
    );
    const snapshot = fixture.database.snapshot();
    const own = await Promise.all(grants.map((grant) => ConsentRequest.limit([grant], snapshot)));

    // redeem the guest's grant to an app of their own, which acts through notes
    const { spaceId: home } = await fixture.personalHome(guest);
    const app = principal.installation.reference(
        home,
        Identifier.create("installation", fixture.environment),
    );
    const [given] = grants;
    const everywhere = present(given, "the guest's grant");
    const chain = await ConsentRequest.limit(
        [
            { ...everywhere, delegate: app },
            { ...everywhere, delegator: app },
        ],
        snapshot,
    );

    // expect the guest's grant without everything, and the owner's whole
    expect({
        asked,
        own: own.flat().map(({ permissions }) => permissions),
        chain: chain.map(({ permissions }) => permissions),
    }).toEqual({
        asked: {
            everything: [403, 403],
            sessions: [403, 403],
            rows: "/consent",
            space: "/consent",
        },
        own: [
            [rows],
            [
                { permission: WILDCARD, scope: owner.id },
                { ...rows, scope: owner.id },
            ],
        ],
        chain: [[everything, rows], [rows]],
    });
});

test("leave a person's home and accounts to their own account's installations", () => {
    // ask as an installation of another account for each permission of the types that decide access
    const delegate = principal.installation.reference(
        "space-01996ab0-0000-7000-8000-000000000001",
        "installation-01996ab0-0000-7000-8000-000000000002",
    );
    const team = "account-01996ab0-0000-7000-8000-000000000003";
    const detail = { delegate, account: team };
    const allowed = (within: "home" | "universe" | "space") =>
        new Set(
            [accountPackage, objectPackage, settingPackage]
                .flatMap((handle) => Object.values<ObjectType>(handle.objects))
                .flatMap(({ policy }) => {
                    const { packageId, name: type, permissions } = policy.definition;

                    return Object.keys(permissions).flatMap((name) => {
                        const entry = { permission: { packageId, type, name } };
                        const isPersonal = ConsentRequest.isPersonal(detail, entry, within);

                        return isPersonal ? [] : [`${type}.${name}`];
                    });
                }),
        );
    const write = setting.permission("write");
    const rows = [
        { installation: delegate.id },
        { "package-id": NOTES_PACKAGE },
        { "package-id": accountPackage.id },
    ].map((where) => ConsentRequest.isPersonal(detail, { permission: write, where }, "home"));

    // ask to manage the account of its space, and the guest's own account, space and team
    const manage = account.permission("manage");
    const guest = Account.personal("user-01996ab0-0000-7000-8000-000000000004");
    const accounts = [
        team,
        guest,
        "space-01996ab0-0000-7000-8000-000000000005",
        "account-01996ab0-0000-7000-8000-000000000006",
    ].map((scope) => ConsentRequest.isPersonal(detail, { permission: manage, scope }, "account"));

    // ask for the space itself, as an object of the guest too, then for another space of its account and
    //  for all who have access at the guest's
    const itself = ConsentRequest.onSpace({ scope: team, id: delegate.scope });
    const elsewhere = ConsentRequest.onSpace({ scope: guest, id: delegate.scope });
    const beside = ConsentRequest.onSpace({
        scope: team,
        id: "space-01996ab0-0000-7000-8000-000000000005",
    });
    const access = { permission: relationship.permission("read"), scope: guest };
    const spaces = [...itself, ...elsewhere, ...beside, access].map((entry) =>
        ConsentRequest.isPersonal(detail, entry, "account"),
    );

    // expect what every page gets, whatever a type declares, and the installation's own rows
    expect({
        home: [...allowed("home")].toSorted(),
        universe: [...allowed("universe")].toSorted(),
        space: allowed("space").has("account.manage"),
        rows,
        accounts,
        spaces,
    }).toEqual({
        home: ["setting.read"],
        universe: ["user.read"],
        space: true,
        rows: [false, true, true],
        accounts: [false, true, true, true],
        spaces: [false, false, false, true, true, true, true, false, false, true],
    });
});

/** Start asking the owner for a grant as an origin. */
async function grantAsker(
    fixture: TestAccount,
    options: {
        /** The installation whose space signs the request. */
        readonly asker?: string;
        /** The installation whose origin asks, the signing one's when absent. */
        readonly at?: string;
        /** The installation the grant names. */
        readonly named?: string;
        /** The permission it asks for, sessions' read by default. */
        readonly permission?: Permission;
    } = {},
) {
    const { asker = "notes", named = "notes" } = options;
    const at = options.at ?? asker;
    // sign the owner in, and start an identity for their home, where notes is installed
    const { person: owner, browser } = await fixture.signInBrowser("ada@example.com");
    const { spaceId, machine } = await fixture.personalHome(owner);
    await fixture.startIdentity(spaceId, machine);
    const notes = principal.installation.reference(
        spaceId,
        Identifier.create("installation", fixture.environment),
    );
    const signer =
        asker === "notes"
            ? notes
            : principal.installation.reference(
                  spaceId,
                  Identifier.create("installation", fixture.environment),
              );
    const origin = UNIVERSE.url(
        InstallationOrigin.format(
            { name: at, space: HOME_SPACE, handle: owner.handle },
            DOMAINS.space,
        ),
    );
    const asked = { permission: options.permission ?? session.permission("read"), scope: owner.id };
    const description = {
        package: accountPackage.id,
        id: "permission.session.read",
        source: "See sessions",
        values: {},
    };

    // ask unsigned, then sign the same request with the grant as the home's space
    const parameters = {
        response_type: "code",
        client_id: origin,
        redirect_uri: `${origin}/.destack/callback`,
        scope: "openid profile",
        state: "state-1",
        code_challenge: "c".repeat(43),
        code_challenge_method: "S256",
    };
    const unsigned = new URL(
        TestBrowser.location(
            await browser.fetch(`/oauth2/authorize?${new URLSearchParams(parameters)}`),
        ),
    );
    const push = async (asking: TestBrowser, entry: GrantPermission = asked) => {
        const signed = await fixture.identityOf(signer).request(ISSUER, {
            ...parameters,
            authorization_details: [
                {
                    type: "destack_grant",
                    delegate: notes,
                    installation: named,
                    package: "@example/notes",
                    packageId: NOTES_PACKAGE,
                    space: `@${owner.handle}`,
                    permissions: [{ entry, within: "home", description }],
                },
            ],
        });

        return asking.fetch(
            "/oauth2/par",
            new URLSearchParams({ client_id: origin, request: signed }),
        );
    };
    const ask = async (asking: TestBrowser, entry: GrantPermission = asked) => {
        // push the signed request, then send the browser with its reference
        const pushed = schema
            .object({ request_uri: schema.string(), expires_in: schema.literal(600) })
            .parse(await (await push(asking, entry)).json());
        const query = new URLSearchParams({ client_id: origin, request_uri: pushed.request_uri });

        return new URL(TestBrowser.location(await asking.fetch(`/oauth2/authorize?${query}`)));
    };

    return { owner, browser, notes, origin, asked, description, unsigned, push, ask };
}

/** Ask the owner for a grant as an origin, sending their browser on to consent. */
async function askGrant(fixture: TestAccount, options: Parameters<typeof grantAsker>[1] = {}) {
    const asker = await grantAsker(fixture, options);

    return { ...asker, consent: await asker.ask(asker.browser) };
}

/** The port HTTPS origins listen on. */
const HTTPS_PORT = 443;

/** The email of the person each scenario signs in. */
const EMAIL = "florian@example.com";

/** The session Better Auth reports for a browser's cookie, without its times and tokens. */
const CurrentSession = schema.object({
    /** The session. */
    session: schema
        .object({
            /** The session's identifier. */
            id: schema.string(),
            /** The signed-in user. */
            userId: schema.string(),
        })
        .strip(),
    /** The signed-in user. */
    user: schema
        .object({
            /** The user's identifier. */
            id: schema.string(),
            /** The user's email address. */
            email: schema.string(),
            /** Whether the user proved the email address. */
            emailVerified: schema.boolean(),
        })
        .strip(),
});

/** The options a WebAuthn ceremony starts with. */
const CeremonyOptions = schema.looseObject({
    /** The challenge the authenticator signs. */
    challenge: schema.string(),
});

/** Order rows by their identifiers. */
function byId(left: { readonly id: string }, right: { readonly id: string }): number {
    return left.id.localeCompare(right.id);
}

/** Read a response as its status and JSON body. */
async function answered(response: Response): Promise<readonly [number, JsonValue]> {
    return [response.status, await response.json()];
}

/** Read the session a browser's cookie holds. */
async function current(browser: TestBrowser) {
    return CurrentSession.parse(await (await browser.fetch("/get-session")).json());
}

/** Verify a wrong authenticator code in a browser's sign-in. */
async function verifyWrongCode(browser: TestBrowser) {
    return answered(await browser.fetch("/two-factor/verify-totp", { code: "000000" }));
}

/** Sign a browser in by the person's mailed code, answering whether the second factor is due. */
async function signInByCode(fixture: TestAccount, browser: TestBrowser): Promise<unknown> {
    await requestCode(() => browser.issuer.sendCode(EMAIL), fixture.simulation);
    const signedIn = await browser.fetch("/sign-in/email-otp", {
        email: EMAIL,
        otp: await fixture.code(),
    });

    return await signedIn.json();
}

/** Enroll an authenticator in a browser a mailed code signs in, then sign the browser out. */
async function enroll(fixture: TestAccount, browser: TestBrowser) {
    // sign in with a mailed code
    const person = await fixture.signIn(EMAIL);
    await browser.fetch("/email-otp/send-verification-otp", { email: EMAIL, type: "sign-in" });
    await browser.fetch("/sign-in/email-otp", { email: EMAIL, otp: await fixture.code() });

    // enable an authenticator and verify the code it showed a step ago
    const enrollment = await browser.fetch("/two-factor/enable", { method: "totp" });
    const enrolled = Enrollment.parse(await enrollment.json());
    await browser.fetch("/two-factor/verify-totp", {
        code: await authenticatorCode(enrolled.totpURI, fixture.environment, -1),
    });
    await browser.fetch("/sign-out", {});

    return { ...enrolled, userId: person.id };
}

/** Serve the GitHub and Google endpoints Better Auth calls in callbacks, at the fixture's time. */
function answerProviders(fixture: TestAccount): void {
    // an ID token Google would sign for the configured client
    const now = Math.floor(fixture.clock.now() / 1000);
    const token = TestJwt.encode({
        iss: "https://accounts.google.com",
        aud: "google-client",
        sub: "google-subject",
        email: "ada@example.com",
        email_verified: true,
        name: "Ada",
        zoneinfo: "Europe/London",
        locale: "en-gb",
        iat: now,
        exp: now + 3600,
    });

    // an ID token a Microsoft tenant would sign, its email's domain verified by its owner
    const tenant = "9188040d-6c67-4c5b-b112-36a304b66dad";
    const microsoft = TestJwt.encode({
        iss: `https://login.microsoftonline.com/${tenant}/v2.0`,
        aud: "microsoft-client",
        tid: tenant,
        sub: "microsoft-subject",
        email: "grace@example.com",
        xms_edov: true,
        name: "Grace",
        iat: now,
        exp: now + 3600,
    });

    // answer each provider endpoint by URL
    const answers: JsonObject = {
        "https://github.com/login/oauth/access_token": {
            access_token: "github-access-token",
            token_type: "bearer",
            scope: "read:user,user:email",
        },
        "https://api.github.com/user": { id: 1, login: "octocat", name: null, email: null },
        "https://api.github.com/user/emails": [
            { email: "octo@example.com", primary: true, verified: true },
        ],
        "https://oauth2.googleapis.com/token": {
            access_token: "google-access-token",
            expires_in: 3600,
            id_token: token,
            token_type: "Bearer",
            scope: "openid email profile",
        },
        "https://login.microsoftonline.com/common/oauth2/v2.0/token": {
            access_token: "microsoft-access-token",
            expires_in: 3600,
            id_token: microsoft,
            token_type: "Bearer",
            scope: "openid email profile",
        },
    };

    // serve each provider's host on the network of the fixture's world
    const { simulation } = fixture;
    const hosts = new Set(Object.keys(answers).map((url) => new URL(url).hostname));
    for (const hostname of hosts) {
        simulation.network.server(hostname).http({
            hostname,
            port: HTTPS_PORT,
            fetch: (request) => {
                const url = new URL(request.url);

                return Response.json(answers[`${url.origin}${url.pathname}`]);
            },
        });
    }
}

test("sign up and out by code", async () => {
    await using fixture = await TestAccount.open();
    const { database, authenticator } = fixture;
    const started = (await auditedCalls(database)).length;

    // request a sign-in code through the HTTP route a browser calls
    const post = (path: string, body: object) =>
        fixture.fetch(
            new Request(`${ISSUER}${path}`, {
                method: "POST",
                headers: { "content-type": "application/json", origin: ORIGIN },
                body: JSON.stringify(body),
            }),
        );
    const requested = await post("/email-otp/send-verification-otp", {
        email: EMAIL,
        type: "sign-in",
    });
    const mailed = single(await fixture.links());
    const link = new URL(mailed.url);
    const otp = await fixture.code();

    // mail the code with a link entering it on the sign-up view, as nobody owns the email yet
    expect([
        await answered(requested),
        mailed.email,
        `${link.origin}${link.pathname}`,
        Object.fromEntries(link.searchParams),
    ]).toEqual([[200, { success: true }], EMAIL, `${ORIGIN}/sign-up`, { email: EMAIL, code: otp }]);

    // store the digest of the code beside its attempts alone
    const digest = await Digest.of(otp, fixture.environment.crypto);
    expect(single(await database.select().from(verification)).value).toBe(`${digest}:0`);

    // sign up with the code once, refusing its replay
    const signUp = {
        email: EMAIL,
        otp,
        ...SIGN_UP,
        name: "Florian",
        handle: "florian",
        regionId: "eu",
    };
    const verified = await post("/sign-in/email-otp", signUp);
    const cookies = verified.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0])
        .join("; ");
    const [status] = await answered(verified);
    const replay = await post("/sign-in/email-otp", signUp);
    expect([status, await answered(replay), await database.select().from(verification)]).toEqual([
        200,
        [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "CODE_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: the code is wrong",
            },
        ],
        [],
    ]);

    // store the person and their session, which the cookie signs in
    const person = single(
        await database
            .select({
                id: user.table.id,
                name: user.table.name,
                email: user.table.email,
                emailVerified: user.table.emailVerified,
            })
            .from(user.table)
            .where(eq(user.table.email, EMAIL)),
    );
    const login = single(
        await database
            .select({ id: session.table.id, userId: session.table.userId })
            .from(session.table)
            .where(eq(session.table.userId, person.id)),
    );
    const signedIn = present(
        await authenticator.auth.api.getSession({ headers: new Headers({ cookie: cookies }) }),
        "the cookie's session",
    );
    const { session: active } = await Session.read(login.id, database, fixture.clock.now());
    expect([person, login, signedIn.user.id, active.authenticationMethod]).toEqual([
        { id: person.id, name: "Florian", email: EMAIL, emailVerified: true },
        { id: login.id, userId: person.id },
        person.id,
        "email-otp",
    ]);

    // revoke the browser's session from the person's command line, without waiting for the cookie to expire
    const revoking = (await auditedCalls(database)).length;
    const commandLine = await fixture.signIn(EMAIL);
    await commandLine.client(accountPackage).session.revoke({
        userId: commandLine.id,
        id: login.id,
    });
    const revoked = await fixture.fetch(
        new Request(`${ISSUER}/get-session`, { headers: { cookie: cookies } }),
    );
    expect(await answered(revoked)).toEqual([
        401,
        {
            code: "UNAUTHORIZED",
            reason: "SESSION_UNAUTHENTICATED",
            domain: "@destack/account",
            message: "authentication required: session revoked",
        },
    ]);

    // sign out through the browser protocol, keeping the session revoked and its cookie refused
    const signedOut = await fixture.fetch(
        new Request(`${ISSUER}/sign-out`, {
            method: "POST",
            headers: { cookie: cookies, origin: ORIGIN },
        }),
    );
    const after = await fixture.fetch(
        new Request(`${ISSUER}/get-session`, { headers: { cookie: cookies } }),
    );
    const [ended] = await database
        .select({ revokedAt: session.table.revokedAt })
        .from(session.table)
        .where(eq(session.table.id, login.id));
    expect([await answered(signedOut), await answered(after), ended?.revokedAt !== null]).toEqual([
        [200, { origins: [] }],
        [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "SESSION_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: session revoked",
            },
        ],
        true,
    ]);

    // retain each authentication request and its outcome without credential contents
    const audited = await auditedCalls(database);
    const calls = audited.slice(started);
    const browsing = audited.slice(started, revoking);
    expect(
        calls
            .filter((call) => call.method === "authentication.request")
            .map((call) => ({
                endpoint: call.execution.target.id,
                outcome: call.execution.outcome,
            })),
    ).toEqual([
        { endpoint: "/email-otp/send-verification-otp", outcome: { kind: "success" } },
        { endpoint: "/sign-in/email-otp", outcome: { kind: "success" } },
        {
            endpoint: "/sign-in/email-otp",
            outcome: {
                kind: "failure",
                error: Failure.http("BAD_REQUEST", "authentication rejected"),
            },
        },
        { endpoint: "/email-otp/send-verification-otp", outcome: { kind: "success" } },
        { endpoint: "/oauth2/token", outcome: { kind: "success" } },
        { endpoint: "/oauth2/token", outcome: { kind: "success" } },
        { endpoint: "/sign-out", outcome: { kind: "success" } },
    ]);

    // retain the person's personal account, the home's follow grant, and the session from the browser's sign-in
    const personal = single(
        await database
            .select({ id: account.table.id })
            .from(account.table)
            .where(eq(account.table.scope, person.id)),
    );
    const follow = single(
        await database
            .select({ id: accessGrant.id })
            .from(accessGrant)
            .where(eq(accessGrant.scope, person.id)),
    );
    const subject = principal.user.reference("universe", person.id);
    expect(
        browsing
            .filter(
                (call) =>
                    call.method !== "authentication.request" &&
                    Subject.same(AuditCaller.actor(call.execution.context.caller).subject, subject),
            )
            .map((call) => ({
                method: call.method,
                actor: AuditCaller.actor(call.execution.context.caller),
                target: call.execution.target,
                details: call.execution.details,
                outcome: call.execution.outcome,
            })),
    ).toEqual([
        {
            method: "account.create",
            actor: { subject },
            target: { type: "account", id: personal.id },
            details: {},
            outcome: { kind: "success" },
        },
        {
            method: "grant.create",
            actor: { subject },
            target: { type: "grant", id: follow.id },
            details: {},
            outcome: { kind: "success" },
        },
        {
            method: "session.create",
            actor: { subject },
            target: { type: "session", id: login.id },
            details: { path: "/sign-in/email-otp" },
            outcome: { kind: "success" },
        },
    ]);
});

test("keep a browser signed in when its session does not end", async () => {
    // sign a person in, and fail the end of the session once
    await using fixture = await TestAccount.open();
    const { browser } = await fixture.signInBrowser("ada@example.com");
    const revoke = vi.spyOn(Session, "revoke");
    onTestFinished(() => revoke.mockRestore());
    revoke.mockRejectedValueOnce(
        AccountError.of("CREDENTIAL_BLOCKED", "cannot end the session: the database is busy"),
    );

    // sign out twice, asking after each who is signed in
    const attempt = async () => {
        const { status } = await browser.fetch(SIGN_OUT_PATH, {});
        const found = SessionUser.parse(await (await browser.fetch(SESSION_PATH)).json());

        return [status, found !== null];
    };
    const attempts = [await attempt(), await attempt()];

    // expect the failure as one, and the session until the second
    expect(attempts).toEqual([
        [412, true],
        [200, false],
    ]);
});

test("prove an email by mailed code", async () => {
    // store a person whose email nobody proved yet
    await using fixture = await TestAccount.open();
    const browser = fixture.browser();
    const id = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-0000000000e1");
    const email = "ada@example.com";
    await fixture.database.transaction(
        async (transaction) =>
            await transaction.insert(user.table).values({
                id,
                name: "Ada",
                email,
                ...SIGN_UP,
                homeId: Account.home(Account.personal(id)),
                createdAt: fixture.clock.now(),
                updatedAt: fixture.clock.now(),
            }),
    );

    // send a code and sign in with it
    const sent = await browser.fetch("/email-otp/send-verification-otp", {
        email,
        type: "sign-in",
    });
    const signedIn = await browser.fetch("/sign-in/email-otp", {
        email,
        otp: await fixture.code(),
    });

    // sign the person in with the email proven, spending the code
    expect({
        statuses: [sent.status, signedIn.status],
        person: await fixture.database
            .select({ id: user.table.id, emailVerified: user.table.emailVerified })
            .from(user.table)
            .where(eq(user.table.id, id)),
        session: (await current(browser)).user,
        challenges: await fixture.database.select().from(verification),
    }).toEqual({
        statuses: [200, 200],
        person: [{ id, emailVerified: true }],
        session: { id, email, emailVerified: true },
        challenges: [],
    });
});

test("answer tries the same for new and known emails", async () => {
    // mail a code to a known email and to a new one, a minute after the sign-up
    await using fixture = await TestAccount.open();
    const { person: known } = await fixture.signInBrowser("ada@example.com");
    await fixture.simulation.jump(fixture.clock.now() + 60_000);
    const answers: Record<string, unknown> = {};
    for (const [name, email] of Object.entries({ known: known.email, new: "new@example.com" })) {
        const browser = fixture.browser();
        await browser.fetch("/email-otp/send-verification-otp", { email, type: "sign-in" });
        const right = await fixture.code();
        const enter = async (otp: string) =>
            (await refused(await browser.fetch("/sign-in/email-otp", { email, otp })))[1];

        // try three wrong codes, then the right one at once and a minute later
        const wrong = [await enter("1"), await enter("2"), await enter("3")];
        const atOnce = await enter(right);
        await fixture.simulation.jump(fixture.clock.now() + 60_000);
        answers[name] = [...wrong, atOnce, await enter(right)];
    }

    // expect each try counted, and the code ended
    const expected = [
        "CODE_UNAUTHENTICATED",
        "CODE_UNAUTHENTICATED",
        "CODE_UNAUTHENTICATED",
        "CODE_RATE_EXHAUSTED",
        "CODE_ATTEMPTS_EXHAUSTED",
    ];
    expect(answers).toEqual({ known: expected, new: expected });
});

/** The answer to a wrong code, whoever has the email. */
const WRONG_CODE = [
    401,
    {
        code: "UNAUTHORIZED",
        domain: "@destack/account",
        reason: "CODE_UNAUTHENTICATED",
        message: "authentication required: the code is wrong",
    },
];

test("send unknown emails to sign-up", async () => {
    // mail a code to a new email, and sign in with it as a sign-in, not a sign-up, carries it
    await using fixture = await TestAccount.open();
    const browser = fixture.browser();
    const email = "new@example.com";
    await browser.fetch("/email-otp/send-verification-otp", { email, type: "sign-in" });
    const otp = await fixture.code();
    const refusedAuthentication = await answered(
        await browser.fetch("/sign-in/email-otp", { email, otp }),
    );

    // enter a wrong code for the new email and for a known one, and none was mailed to a third
    const { person: known } = await fixture.signInBrowser("ada@example.com");
    await browser.fetch("/email-otp/send-verification-otp", {
        email: known.email,
        type: "sign-in",
    });
    const wrong = [];
    for (const each of [email, known.email, "nobody@example.com"]) {
        const answer = await browser.fetch("/sign-in/email-otp", { email: each, otp: "wrong" });
        wrong.push(await answered(answer));
    }

    // sign in with the right code again, which no refusal used up
    const again = await browser.fetch("/sign-in/email-otp", { email, otp });

    // expect the sign-in refused toward sign-up, and nobody created with the email
    const created = await fixture.database
        .snapshot()
        .read(user.table)
        .findFirst({ where: { email } });
    expect({
        refused: refusedAuthentication,
        created,
        wrong,
        again: (await refused(again))[1],
    }).toEqual({
        wrong: [WRONG_CODE, WRONG_CODE, WRONG_CODE],
        again: "SIGN_UP_REQUIRED",
        refused: [
            400,
            {
                code: "BAD_REQUEST",
                domain: "@destack/account",
                reason: "SIGN_UP_REQUIRED",
                message: "sign-up is required: nobody signed up with this email",
            },
        ],
        created: undefined,
    });
});

test("accept the latest mailed code", async () => {
    // send a code, leave it unused and send another
    await using fixture = await TestAccount.open();
    const browser = fixture.browser();
    const person = await fixture.signIn("person@example.com");
    const send = () =>
        browser.fetch("/email-otp/send-verification-otp", {
            email: person.email,
            type: "sign-in",
        });
    const first = await answered(await send());
    await fixture.simulation.jump(fixture.clock.now() + 1);
    const sent = [first, await answered(await send())];

    // sign in with the second code
    await browser.fetch("/sign-in/email-otp", { email: person.email, otp: await fixture.code() });
    expect([sent, (await current(browser)).user]).toEqual([
        [
            [200, { success: true }],
            [200, { success: true }],
        ],
        { id: person.id, email: person.email, emailVerified: true },
    ]);
});

test("recover a second factor", async () => {
    // enroll an authenticator, storing its secret sealed and its recovery codes digested
    await using fixture = await TestAccount.open();
    const { backupCodes, userId } = await enroll(fixture, fixture.browser());
    const factorOf = async () =>
        single(
            await fixture.database
                .select()
                .from(factor.table)
                .where(eq(factor.table.userId, userId)),
        );
    const enrolled = await factorOf();

    // stop a mailed code at the second factor
    const browser = fixture.browser();
    const challenge = await signInByCode(fixture, browser);
    const unfinished: unknown = await (await browser.fetch("/get-session")).json();

    // complete the sign-in with a recovery code, spending it
    await browser.fetch("/two-factor/verify-backup-code", { code: backupCodes[0] });
    const consumed = await factorOf();

    // refuse the spent code in another sign-in
    const second = fixture.browser();
    await signInByCode(fixture, second);
    const replay = await second.fetch("/two-factor/verify-backup-code", { code: backupCodes[0] });
    const replaySession: unknown = await (await second.fetch("/get-session")).json();

    expect({
        sealed: Ciphertext.safeParse(enrolled.secret).success,
        codes: [enrolled.recoveryCodes.length, consumed.recoveryCodes.length],
        challenge,
        unfinished,
        session: (await current(browser)).user.email,
        replay: await answered(replay),
        replaySession,
    }).toEqual({
        sealed: true,
        codes: [10, 9],
        challenge: { twoFactorRedirect: true, twoFactorMethods: ["totp"] },
        unfinished: null,
        session: EMAIL,
        replay: [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "CODE_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: the recovery code is wrong or used",
            },
        ],
        replaySession: null,
    });
});

test("lock a factor after wrong codes", async () => {
    // try three wrong codes in one sign-in and two in another
    await using fixture = await TestAccount.open();
    const { totpURI } = await enroll(fixture, fixture.browser());
    const first = fixture.browser();
    await signInByCode(fixture, first);
    const tried = [
        await verifyWrongCode(first),
        await verifyWrongCode(first),
        await verifyWrongCode(first),
    ];
    const second = fixture.browser();
    await signInByCode(fixture, second);
    tried.push(await verifyWrongCode(second), await verifyWrongCode(second));

    // refuse the sixth code and then a right one while locked
    const locked = await verifyWrongCode(second);
    const right = async (browser: TestBrowser) =>
        answered(
            await browser.fetch("/two-factor/verify-totp", {
                code: await authenticatorCode(totpURI, fixture.environment, 0),
            }),
        );
    const refusedAuthentication = await right(second);

    // accept a right code in a new sign-in once the lock lifted
    await fixture.simulation.jump(fixture.clock.now() + 15 * 60_000);
    const third = fixture.browser();
    await signInByCode(fixture, third);
    const [status] = await right(third);
    const wrongCode = [
        401,
        {
            code: "UNAUTHORIZED",
            reason: "CODE_UNAUTHENTICATED",
            domain: "@destack/account",
            message: "authentication required: the code is wrong or expired",
        },
    ];
    const lockedOut = [
        429,
        {
            code: "TOO_MANY_REQUESTS",
            reason: "FACTOR_EXHAUSTED",
            domain: "@destack/account",
            message: "the wrong code count exceeds its limit: try again later",
        },
    ];
    expect({ tried, locked, refused: refusedAuthentication, status }).toEqual({
        tried: Array.from({ length: 5 }, () => wrongCode),
        locked: lockedOut,
        refused: lockedOut,
        status: 200,
    });
});

test("accept one of two concurrent codes", async () => {
    // answer one sign-in's challenge with two right codes at once
    await using fixture = await TestAccount.open();
    const { totpURI, userId } = await enroll(fixture, fixture.browser());
    const sessionsOf = async () =>
        fixture.database
            .select({ id: session.table.id })
            .from(session.table)
            .where(and(eq(session.table.userId, userId), isNull(session.table.revokedAt)));
    const before = await sessionsOf();
    const browser = fixture.browser();
    await signInByCode(fixture, browser);
    const code = await authenticatorCode(totpURI, fixture.environment, 0);
    const answers = await Promise.all(
        [0, 1].map(async () => answered(await browser.fetch("/two-factor/verify-totp", { code }))),
    );

    // sign in through one alone, refusing the other however it interleaves
    const accepted = answers.filter(([status]) => status === 200).length;
    const created = (await sessionsOf()).length - before.length;
    expect([accepted, created]).toEqual([1, 1]);
});

test("disable an authenticator", async () => {
    // sign in through the factor, and refuse enrolling another
    await using fixture = await TestAccount.open();
    const { totpURI, userId } = await enroll(fixture, fixture.browser());
    const browser = fixture.browser();
    await signInByCode(fixture, browser);
    const code = async (offset: number) => authenticatorCode(totpURI, fixture.environment, offset);
    await browser.fetch("/two-factor/verify-totp", { code: await code(0) });
    const second = await answered(await browser.fetch("/two-factor/enable", { method: "totp" }));

    // refuse a wrong code, then disable with the next one
    await fixture.simulation.jump(fixture.clock.now() + 30_000);
    const wrong = await answered(await browser.fetch("/two-factor/disable", { code: "000000" }));
    const disabled = await browser.fetch("/two-factor/disable", { code: await code(0) });
    const left = await fixture.database
        .select({ id: factor.table.id })
        .from(factor.table)
        .where(eq(factor.table.userId, userId));
    expect({ second, wrong, disabled: disabled.status, left }).toEqual({
        second: [
            409,
            {
                code: "CONFLICT",
                reason: "FACTOR_EXISTS",
                domain: "@destack/account",
                message: "the person's authenticator already exists: disable it first",
            },
        ],
        wrong: [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "CODE_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: the code is wrong or expired",
            },
        ],
        disabled: 200,
        left: [],
    });
});

test("refuse a revoked device's refresh", async () => {
    // sign a device's new client in by a device code the person approves
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser(EMAIL);
    const device = fixture.browser();
    const clientId = Identifier.create("client", fixture.environment);
    const offered = await device.fetch(
        "/oauth2/device_authorization",
        new URLSearchParams({
            client_id: clientId,
            scope: "openid offline_access",
            resource: PackageId.resource(accountPackage.id),
        }),
    );
    const grant = DeviceGrant.parse(await offered.json());
    await browser.verify(grant.user_code, "approve");
    const exchanged = await device.fetch(
        "/oauth2/token",
        new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            client_id: clientId,
            device_code: grant.device_code,
        }),
    );
    const tokens = TokenResponse.parse(await exchanged.json());

    // revoke the client, which no longer identifies
    await person.client(accountPackage).client.revoke({
        scope: person.id,
        id: clientId,
    });
    const refreshed = await device.fetch(
        "/oauth2/token",
        new URLSearchParams({
            grant_type: "refresh_token",
            client_id: clientId,
            refresh_token: present(tokens.refresh_token, "the refresh token"),
        }),
    );
    expect(await answered(refreshed)).toEqual([
        401,
        {
            error: "invalid_client",
            error_description: `authentication required: client '${clientId}' was revoked`,
        },
    ]);
});

test("list and revoke sessions", async () => {
    // sign the owner in on two browsers, each beside a native client
    await using fixture = await TestAccount.open();
    const { person: owner, browser: ownerBrowser } = await fixture.signInBrowser(EMAIL);
    const { browser: otherBrowser } = await fixture.signInBrowser(EMAIL);
    const sessions = owner.client(accountPackage).session;

    // list the sessions of both browsers and both clients of the user
    const listed = await sessions.findMany({ scope: owner.id });
    const stored = await fixture.database
        .select({ id: session.table.id })
        .from(session.table)
        .where(eq(session.table.userId, owner.id));
    expect(
        listed
            .map(({ id, user: holder, revokedAt }) => ({ id, user: holder.id, revokedAt }))
            .toSorted(byId),
    ).toEqual(stored.map(({ id }) => ({ id, user: owner.id, revokedAt: null })).toSorted(byId));

    // revoke the other browser's session to sign it out
    const other = (await current(otherBrowser)).session.id;
    const before = present(
        listed.find((item) => item.id === other),
        "the other browser's session",
    );
    const revoked = await sessions.revoke({
        userId: owner.id,
        id: other,
    });
    expect([revoked, await answered(await otherBrowser.fetch("/get-session"))]).toEqual([
        {
            ...before,
            updatedBy: Subject.object(owner.subject),
            revokedAt: fixture.clock.now(),
            updatedAt: fixture.clock.now(),
            revision: before.revision + 1,
        },
        [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "SESSION_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: session revoked",
            },
        ],
    ]);

    // revoke every other session of the user except the calling one
    const { browser: thirdBrowser } = await fixture.signInBrowser(EMAIL);
    const calling = (await current(ownerBrowser)).session.id;
    await sessions.revokeOthers({
        userId: owner.id,
        id: calling,
    });
    expect([
        (await current(ownerBrowser)).session.id,
        await answered(await thirdBrowser.fetch("/get-session")),
    ]).toEqual([
        calling,
        [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "SESSION_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: session revoked",
            },
        ],
    ]);

    // close Better Auth's endpoints the session objects replace
    const closed = await Promise.all([
        ownerBrowser.fetch("/list-sessions"),
        ownerBrowser.fetch("/revoke-sessions", {}),
        ownerBrowser.fetch("/update-user", { name: "Renamed" }),
    ]);
    expect(closed.map((response) => response.status)).toEqual([404, 404, 404]);
});

test("sign in with a passkey", async () => {
    // register the passkey through the browser ceremony
    await using fixture = await TestAccount.open();
    const { person: owner, browser: ownerBrowser } = await fixture.signInBrowser(EMAIL);
    const authenticator = await PasskeyAuthenticator.generate(ORIGIN, fixture.environment);
    const creation = await ownerBrowser.fetch("/passkey/generate-register-options");
    const registered = await ownerBrowser.fetch("/passkey/verify-registration", {
        response: await authenticator.register(CeremonyOptions.parse(await creation.json())),
        name: "laptop",
    });

    // sign in with the passkey in another browser
    const browser = fixture.browser();
    const request = await browser.fetch("/passkey/generate-authenticate-options");
    const signedIn = await browser.fetch("/passkey/verify-authentication", {
        response: await authenticator.authenticate(CeremonyOptions.parse(await request.json())),
    });
    const signed = await current(browser);
    const { session: active } = await Session.read(
        signed.session.id,
        fixture.database,
        fixture.clock.now(),
    );

    // store the passkey, and record it as the session's ceremony
    expect({
        statuses: [registered.status, signedIn.status],
        passkeys: await fixture.database
            .select({ name: passkey.table.name, userId: passkey.table.userId })
            .from(passkey.table),
        user: signed.user,
        method: active.authenticationMethod,
    }).toEqual({
        statuses: [200, 200],
        passkeys: [{ name: "laptop", userId: owner.id }],
        user: { id: owner.id, email: EMAIL, emailVerified: true },
        method: "webauthn",
    });
});

test("sign up with social providers", async () => {
    // complete each provider's authorization code callback in a separate browser
    await using fixture = await TestAccount.open({
        signIn: {
            providers: {
                github: { clientId: "github-client", clientSecret: "github-secret" },
                google: { clientId: "google-client", clientSecret: "google-secret" },
                microsoft: { clientId: "microsoft-client", clientSecret: "microsoft-secret" },
            },
        },
    });
    answerProviders(fixture);
    const signUp = async (provider: "github" | "google" | "microsoft") => {
        // follow the provider's page back to the callback with the sign-in's state
        const browser = fixture.browser();
        const started = await browser.fetch("/sign-in/social", {
            provider,
            callbackURL: "/",
            additionalData: { ...SIGN_UP, name: "Octo", handle: provider, regionId: "eu" },
        });
        const page = new URL(Redirect.parse(await started.json()).url);
        const state = present(page.searchParams.get("state"), "the state");
        await browser.fetch(
            `/callback/${provider}?code=${provider}-code&state=${encodeURIComponent(state)}`,
        );

        // read the person the callback signed up
        const signedUp = await current(browser);

        return fixture.database
            .select({
                name: user.table.name,
                timeZone: user.table.timeZone,
                locale: user.table.locale,
            })
            .from(user.table)
            .where(eq(user.table.id, schema.identifier("user").parse(signedUp.user.id)));
    };

    // list the providers, store each person's sign-up, and each provider identity without its signed ID token
    const listed: unknown = await (await fixture.browser().fetch("/sign-in/providers")).json();
    expect({
        listed,
        github: await signUp("github"),
        google: await signUp("google"),
        microsoft: await signUp("microsoft"),
        logins: await fixture.database
            .select({
                providerId: userLogin.table.providerId,
                providerUserId: userLogin.table.providerUserId,
                idToken: userLogin.table.idToken,
            })
            .from(userLogin.table),
    }).toEqual({
        listed: { providers: ["github", "google", "microsoft"] },
        github: [{ name: "Octo", ...SIGN_UP, locale: "en-CH" }],
        google: [{ name: "Ada", timeZone: "Europe/London", locale: "en-GB" }],
        microsoft: [{ name: "Grace", ...SIGN_UP, locale: "en-CH" }],
        logins: [
            { providerId: "github", providerUserId: "1", idToken: null },
            { providerId: "google", providerUserId: "google-subject", idToken: null },
            { providerId: "microsoft", providerUserId: "microsoft-subject", idToken: null },
        ],
    });
});

test("list regions to a signed-out browser", async () => {
    // read the regions as a browser on the sign-up page, signed in nowhere
    await using fixture = await TestAccount.open();
    const regions = await fixture.browser().objects.region.findMany({ orderBy: { code: "asc" } });

    // show each region's code, name and the countries offered it first
    expect(regions.map(({ code, name, countries }) => ({ code, name, countries }))).toEqual([
        { code: "eu", name: "European Union", countries: ["DE"] },
        { code: "us", name: "United States", countries: ["US"] },
    ]);
});

test("take a session from its own origin only", async () => {
    // send the signed-in browser's cookies with each page's origin headers
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    const from = (sent: Record<string, string>) =>
        ObjectCollection.http(
            accountPackage,
            {
                url: PackageMount.url(new URL(browser.base).origin, accountPackage.id),
                fetch: async (request) => {
                    const headers = new Headers(request.headers);
                    const cookies = [...browser.cookies].map(([name, value]) => `${name}=${value}`);
                    headers.set("cookie", cookies.join("; "));
                    headers.delete("origin");
                    for (const [name, value] of Object.entries(sent)) {
                        headers.set(name, value);
                    }

                    return await browser.send(new Request(request, { headers }));
                },
            },
            fixture.environment,
        )
            .oauthConsent.findMany({ scope: person.id })
            .then(
                (rows) => rows.length,
                (error: unknown) => (error instanceof Error ? error.message : error),
            );

    // allow same-origin reads, and refuse other sites
    expect({
        foreign: await from({ origin: "https://elsewhere.example" }),
        same: await from({ "sec-fetch-site": "same-origin" }),
        crossSite: await from({ "sec-fetch-site": "cross-site" }),
        unknown: await from({}),
    }).toEqual({
        foreign: "request is forbidden: came with origin 'https://elsewhere.example'",
        same: 1,
        crossSite: "request is forbidden: came with fetch site 'cross-site'",
        unknown: "request is forbidden: came with neither an origin nor a fetch site",
    });
});
