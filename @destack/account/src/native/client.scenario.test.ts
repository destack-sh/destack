import { PermissionReference, principal } from "@destack/access";
import { and, eq } from "@destack/db";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { Jwt, MemoryKeychain } from "@destack/identity";
import { Bookmark, ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { present, schema } from "@destack/schema";
import { ObjectReference, Scope, Subject } from "@destack/sync";
import { expect, onTestFinished, refusal, single, test } from "@destack/test";
import { AUTHORIZATION_REQUEST_PATH } from "../authentication/path.ts";
import { AuthorizationRequestReview, type ConsentDecision } from "../authentication/request.ts";
import type { MachineKey } from "../client/machine-key.ts";
import { account } from "../object/account.ts";
import { space } from "../object/space.ts";
import { user } from "../object/user.ts";
import { client } from "../object/client.ts";
import accountPackage from "../package.ts";
import { SignUp } from "../authentication/sign-up.ts";
import { TestAccount, TestBrowser, ISSUER, type TestPerson } from "../test/index.ts";
import { Issuer } from "../client/issuer.ts";
import { ClientKey } from "./client-key.ts";
import { login, Login } from "./login.ts";
import { NativeClient, type NativeClientOptions } from "./client.ts";
import type { Fetch } from "@destack/object";
import { SimulatedClock } from "@destack/environment/simulation";
import { worldTelemetry } from "@destack/object/test";

/** The time the native device's clock reads, in UTC epoch milliseconds: 2026-01-01. */
const NOW = 1_767_225_600_000;

/** The native device the fixtures sign people in on. */
const DEVICE = schema.identifier("device").parse("device-01996ab0-0000-7000-8000-0000000000e1");

/** The machine of the native device. */
const MACHINE = schema.identifier("machine").parse("machine-01996ab0-0000-7000-8000-0000000000e2");

/** The native device as the creator of its logins. */
const WRITER = principal.device.reference(Scope.universe.id, DEVICE);

/** The person signed in on the issuer's pages. */
const EMAIL = "ada@example.com";

/** The permission of the call a person confirms. */
const ROTATE = PermissionReference.parse(space.permission("rotate"));

/** A second in milliseconds. */
const SECOND = 1000;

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

/** Confirm the rotation of a home on a computer, answering what the page reads and decides. */
async function confirm(
    accounts: TestAccount,
    options: {
        /** The person who confirms. */
        readonly person: TestPerson;
        /** The person's browser. */
        readonly browser: TestBrowser;
        /** The machine of the computer, absent before the machine enrolled. */
        readonly machine?: MachineKey;
        /** Whether the person signed in on the computer before, true by default. */
        readonly isKnown?: boolean;
        /** Whose home the call rotates, the person's by default. */
        readonly acted?: TestPerson;
        /** Whether a refused call asks for the sign-in, true by default. */
        readonly isRefused?: boolean;
    },
    decisions: readonly ConsentDecision[],
) {
    // sign in on the computer
    const { person, browser, machine, isKnown = true, acted = person, isRefused = true } = options;
    const { nativeClient, redirect, network } = await native(accounts, undefined, machine);
    if (isKnown) {
        await redirect(browser);
    }
    const { spaceId } = await accounts.personalHome(acted);
    const row = present(
        await accounts.database
            .snapshot()
            .read(space.table)
            .findFirst({ where: { id: spaceId } }),
        "the home",
    );
    await accounts.simulation.jump(accounts.clock.now() + SECOND);

    // review the request on the page the browser opens, then decide it
    const denial = { permission: ROTATE, scope: row.scope, objectId: spaceId };
    const decided: (readonly [number, string | null])[] = [];
    const reviews: unknown[] = [];
    const stopping = new AbortController();
    const signedIn = nativeClient.browser(
        async (url) => {
            const asked = new URL(url);
            if (machine === undefined) {
                asked.searchParams.set("denial", JSON.stringify(denial));
            }
            const page = new URL(TestBrowser.location(await browser.fetch(asked.href)));
            const requestUri = present(page.searchParams.get("request_uri"), "the request");
            const query = new URLSearchParams({ request_uri: requestUri });
            const answer = await browser.fetch(`${AUTHORIZATION_REQUEST_PATH}?${query}`);
            const {
                client: _client,
                scopes: _scopes,
                grant: _grant,
                ...review
            } = AuthorizationRequestReview.parse(await answer.json());
            reviews.push({ page: page.pathname, ...review });
            for (const decision of decisions) {
                const body = { requestUri, decision };
                const response = await browser.fetch(AUTHORIZATION_REQUEST_PATH, body);
                const { location, reason } = Decided.parse(await response.json());
                decided.push([response.status, reason ?? null]);
                if (location !== undefined) {
                    await network.fetch(new Request(location));
                }
            }
            if (!decisions.includes("deny")) {
                stopping.abort(new Error("stopped"));
            }
        },
        { ...(isRefused ? denial : {}), assurance: 1, maxAge: 1 },
        stopping.signal,
    );
    const ended = await signedIn.then(
        () => "signed in",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    return { home: row.title, review: single(reviews), decided, ended };
}

/** The answer of a decision. */
const Decided = schema.looseObject({
    /** Where the browser goes. */
    location: schema.string().exactOptional(),
    /** Why the issuer refused the decision. */
    reason: schema.string().exactOptional(),
});

/** Read the client an access token goes to. */
function clientOf(token: string): unknown {
    return Jwt.claims(token)["client_id"];
}

/** Sign people in on a native device, running a step before each call of the issuer. */
async function native(
    accounts: TestAccount,
    step: () => Promise<void> = async () => {},
    identity?: MachineKey,
) {
    // store the laptop's logins in a local database on its own clock, in the accounts' world
    const laptop = accounts.simulation.environment("laptop");
    const device = { ...laptop, clock: new SimulatedClock(NOW) };
    const database = await connectBunSqlite(":memory:", [], { environment: device });
    onTestFinished(() => database.close());
    const subject = principal.device.reference(Scope.universe.id, DEVICE);
    await DeviceReplica.migrate(database, DEVICE, { login });
    const logins = await DeviceReplica.open({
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
    onTestFinished(() => logins.$close());

    // call the laptop's own loopback through its simulated network
    const { network } = laptop;

    // sign people in with the keychain's refresh tokens
    const fetch = async (request: Request) => {
        await step();

        return await accounts.fetch(request);
    };
    const issuer = new Issuer(ISSUER, fetch, laptop, new Bookmark());
    const sessions = new MemoryKeychain();
    const options: NativeClientOptions = {
        issuer,
        sessions,
        keys: new ClientKey(new MemoryKeychain(), laptop),
        logins,
        environment: laptop,
        machine: async () => identity?.machineId ?? MACHINE,
        identity: async () => identity,
        client: {
            name: "laptop",
            platform: "macOS",
            architecture: "arm64",
            version: "2026.9.0",
        },
    };
    const nativeClient = new NativeClient(options);

    return {
        nativeClient,
        options,
        issuer,
        logins,
        sessions,
        network,
        laptop,
        /** Sign the browser's person in through its redirect. */
        redirect: async (browser: TestBrowser) =>
            nativeClient.browser(async (url) => {
                await network.fetch(new Request(await consent(browser, url)));
            }),
        /** Sign the browser's person in by a device code they approve. */
        approve: async (browser: TestBrowser) =>
            nativeClient.device(async (started) => {
                await browser.verify(started.userCode, "approve");
            }),
        /** Open a login by its row. */
        open: (row: ConstructorParameters<typeof Login>[0]) =>
            new Login(
                row,
                nativeClient,
                (request) => accounts.fetch(request),
                laptop,
                new Bookmark(),
            ),
    };
}

test("step up with every enrolled factor", async () => {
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

test("refuse an approval without a fresh sign-in", async () => {
    await using accounts = await TestAccount.open();
    const { person, browser } = await accounts.signInBrowser(EMAIL);
    const machine = await accounts.enroll(person.account, person, { name: "studio" });
    const { decided, ended } = await confirm(accounts, { person, browser, machine }, ["approve"]);

    expect([decided, ended]).toEqual([[[401, "SIGN_IN_UNAUTHENTICATED"]], "stopped"]);
});

test("confirm a refused call of a computer", async () => {
    // sign in on a computer, then confirm a call there and deny it
    await using accounts = await TestAccount.open();
    const { person, browser } = await accounts.signInBrowser(EMAIL);
    const machine = await accounts.enroll(person.account, person, { name: "studio" });
    const { home, review, decided, ended } = await confirm(accounts, { person, browser, machine }, [
        "deny",
    ]);

    // show the computer, the permission and the space, and end the sign-in
    expect({ review, decided, ended }).toEqual({
        review: {
            page: "/confirm",
            isLoginDue: true,
            packageId: ROTATE.packageId,
            space: home,
            requester: { kind: "computer", name: "studio", platform: "macOS" },
            permission: ROTATE,
        },
        decided: [[200, null]],
        ended: "sign-in is forbidden: the person denied it in the browser",
    });
});

test("confirm a step-up without a refused call", async () => {
    // step up on a computer, then deny
    await using accounts = await TestAccount.open();
    const { person, browser } = await accounts.signInBrowser(EMAIL);
    const machine = await accounts.enroll(person.account, person, { name: "studio" });
    const { review } = await confirm(accounts, { person, browser, machine, isRefused: false }, [
        "deny",
    ]);

    // show the computer alone
    expect(review).toEqual({
        page: "/confirm",
        isLoginDue: true,
        packageId: null,
        space: null,
        requester: { kind: "computer", name: "studio", platform: "macOS" },
        permission: null,
    });
});

test("leave another person's computer and space unknown", async () => {
    // confirm a call in the space of a person on that person's computer
    await using accounts = await TestAccount.open();
    const { browser, person } = await accounts.signInBrowser(EMAIL);
    const other = await accounts.signIn("ben@example.com");
    const machine = await accounts.enroll(other.account, other, { name: "studio" });
    const { review } = await confirm(
        accounts,
        { person, browser, machine, isKnown: false, acted: other },
        ["deny"],
    );

    expect(review).toEqual({
        page: "/confirm",
        isLoginDue: true,
        packageId: ROTATE.packageId,
        space: null,
        requester: { kind: "unknown" },
        permission: ROTATE,
    });
});

test("ignore an unsigned refused call", async () => {
    await using accounts = await TestAccount.open();
    const { person, browser } = await accounts.signInBrowser(EMAIL);
    const { review } = await confirm(accounts, { person, browser }, ["deny"]);

    expect(review).toEqual({
        page: "/confirm",
        isLoginDue: true,
        packageId: null,
        space: null,
        requester: { kind: "unknown" },
        permission: null,
    });
});

test("sign in by browser redirect", async () => {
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
    expect({
        isStored: (await sessions.load(signedIn.client.id)) !== undefined,
        page: [page.status, await page.text()],
        rows: await logins.login.findMany(),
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
        rows: await logins.login.findMany(),
        session: await sessions.load(signedIn.client.id),
    }).toEqual({ rows: [], session: undefined });
});

test.for([{ cause: "an unknown refresh token" }, { cause: "a revoked client" }] as const)(
    "end a login with $cause",
    async ({ cause }) => {
        // sign a person in through the browser
        await using accounts = await TestAccount.open();
        const { person: owner, browser: ownerBrowser } = await accounts.signInBrowser(EMAIL);
        const { nativeClient, logins, sessions, redirect, open } = await native(accounts);
        const row = await redirect(ownerBrowser);
        const signedIn = open(row);

        // revoke the client as the person
        if (cause === "a revoked client") {
            await owner.client(accountPackage).client.revoke({
                scope: owner.id,
                id: client.identifier(row.client.id),
            });
        }
        // store a refresh token the issuer does not know
        else {
            await sessions.save(row.client.id, "unknown-refresh-token");
        }

        // refuse the refresh as signed out, forget the refresh token, and end the login with its proofs
        const ended = [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the login ended",
        ];
        expect({
            refused: await refusal(nativeClient.issue(signedIn)),
            session: await sessions.load(row.client.id),
            status: (await logins.login.findFirst({ where: { id: row.id } }))?.status,
            proof: await refusal(nativeClient.prove(signedIn)),
        }).toEqual({
            refused: ended,
            session: undefined,
            status: "reauthentication",
            proof: ended,
        });
    },
);

test("read the revocation of an ended login after a restart", async () => {
    // sign a person in, revoke the login's client as the person, and refresh the logins
    await using accounts = await TestAccount.open();
    const { person: owner, browser: ownerBrowser } = await accounts.signInBrowser(EMAIL);
    const { nativeClient, options, redirect } = await native(accounts);
    const row = await redirect(ownerBrowser);
    const clientId = client.identifier(row.client.id);
    const before = (await nativeClient.revocation(clientId))?.aborted;
    await owner.client(accountPackage).client.revoke({ scope: owner.id, id: clientId });
    await nativeClient.refresh();

    // start another native client on the same logins, and ask for a client elsewhere too
    const restarted = new NativeClient(options);
    const elsewhere = schema
        .identifier("client")
        .parse("client-01996ab0-0000-7000-8000-0000000000e3");
    expect({
        before,
        after: (await nativeClient.revocation(clientId))?.aborted,
        restarted: (await restarted.revocation(clientId))?.aborted,
        elsewhere: await restarted.revocation(elsewhere),
    }).toEqual({ before: false, after: true, restarted: true, elsewhere: undefined });
});

test("refuse another issuer's redirect", async () => {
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
        rows: await logins.login.findMany(),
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

test("refresh a login while its person signs in again", async () => {
    // sign a person in, and refresh their token at each request a later sign-in sends
    await using accounts = await TestAccount.open();
    const { person: owner, browser } = await accounts.signInBrowser(EMAIL);
    const reading: { read?: () => Promise<void> } = {};
    const { nativeClient, logins, sessions, approve, open } = await native(accounts, async () => {
        const { read } = reading;
        delete reading.read;
        await read?.();
        if (read !== undefined) {
            reading.read = read;
        }
    });
    const before = await nativeClients(accounts, owner);
    const signIn = () => approve(browser);
    const first = await signIn();
    const running = open(first);
    const earlier = clientOf(await running.user.accountToken());

    // sign the person in again, and read the token through the login read before
    const refreshed = new Set<unknown>();
    reading.read = async () => {
        refreshed.add(clientOf(await nativeClient.issue(running)));
    };
    const second = await signIn();
    delete reading.read;
    const acting = clientOf(await running.user.accountToken());

    // expect each refresh through the client the login had then, and the second client alone now
    expect({
        earlier,
        refreshed: [...refreshed],
        acting,
        clients: (await nativeClients(accounts, owner)).slice(before.length),
        sessions: [...sessions.secrets.keys()],
    }).toEqual({
        earlier: first.client.id,
        refreshed: [first.client.id, second.client.id],
        acting: second.client.id,
        clients: [
            { id: first.client.id, isRevoked: true },
            { id: second.client.id, isRevoked: false },
        ],
        sessions: [second.client.id],
    });

    // expect a sign-out read before the second sign-in to leave it
    await nativeClient.forget(first);
    expect(await logins.login.findMany()).toEqual([second]);
});

test("renew a client once at a time", async () => {
    // sign a person in, then refresh their token twice at once
    await using accounts = await TestAccount.open();
    const { browser } = await accounts.signInBrowser(EMAIL);
    const { nativeClient, approve, open } = await native(accounts);
    const row = await approve(browser);
    const running = open(row);
    const tokens = await Promise.all([nativeClient.issue(running), nativeClient.issue(running)]);

    // expect both to succeed, and the login to go on
    const later = await nativeClient.issue(running);
    expect([...tokens, later].map(clientOf)).toEqual([row.client.id, row.client.id, row.client.id]);
});

test.for([{ stored: "alone" }, { stored: "with its successor" }] as const)(
    "renew after a lost answer and a restart, the token stored $stored",
    async ({ stored }) => {
        // sign a person in on a computer
        await using accounts = await TestAccount.open();
        const { browser } = await accounts.signInBrowser(EMAIL);
        const { nativeClient, options, logins, sessions, laptop, approve } = await native(accounts);
        const row = await approve(browser);
        if (stored === "alone") {
            const secret = schema
                .object({ token: schema.string() })
                .parse(JSON.parse(present(await sessions.load(row.client.id), "the secret")));
            await sessions.save(row.client.id, secret.token);
        }
        const loginOf = (signingIn: NativeClient, send: Fetch) =>
            new Login(row, signingIn, send, laptop, new Bookmark());

        // lose an answer, then renew twice on the computer started again
        const losing: Fetch = async (request) => {
            const answer = await accounts.fetch(request);
            await answer.arrayBuffer();
            throw new TypeError("the answer was lost");
        };
        const lost = await nativeClient.issue(loginOf(nativeClient, losing)).then(
            () => "renewed",
            (error: unknown) => String(error),
        );
        const restarted = new NativeClient(options);
        const running = loginOf(restarted, (request) => accounts.fetch(request));
        const renewed = [await restarted.issue(running), await restarted.issue(running)];
        expect({
            lost,
            clients: renewed.map(clientOf),
            status: (await logins.login.findFirst({ where: { id: row.id } }))?.status,
        }).toEqual({
            lost: "TypeError: the answer was lost",
            clients: [row.client.id, row.client.id],
            status: "authenticated",
        });
    },
);

test("sign in when withdrawing the earlier client fails", async () => {
    // sign a person in, then again while the issuer refuses calls once the login has the new client
    await using accounts = await TestAccount.open();
    const { browser } = await accounts.signInBrowser(EMAIL);
    const taken: { from?: string } = {};
    const { logins, sessions, approve } = await native(accounts, async () => {
        const [row] = await logins.login.findMany();
        if (taken.from !== undefined && row?.client.id !== taken.from) {
            throw new TypeError("the network is down");
        }
    });
    const signIn = () => approve(browser);
    const first = await signIn();
    taken.from = first.client.id;
    const second = await signIn();

    // expect the second client's login and token alone, and the failure reported
    const captured = worldTelemetry(accounts.environment).take();
    expect({
        rows: await logins.login.findMany(),
        sessions: [...sessions.secrets.keys()],
        reported: captured.map(({ message }) => message),
    }).toEqual({
        rows: [second],
        sessions: [second.client.id],
        reported: ["the network is down"],
    });
});

test("sign a person in twice at once", async () => {
    // approve two codes of one person at once
    await using accounts = await TestAccount.open();
    const { person: owner, browser } = await accounts.signInBrowser(EMAIL);
    const { logins, sessions, approve } = await native(accounts);
    const before = await nativeClients(accounts, owner);
    const signIn = () => approve(browser);
    await Promise.all([signIn(), signIn()]);

    // expect one login of the one client left, with its refresh token
    const { client: acting } = single(await logins.login.findMany());
    const clients = (await nativeClients(accounts, owner)).slice(before.length);
    expect({
        live: clients.filter((each) => !each.isRevoked),
        revoked: clients.filter((each) => each.isRevoked).length,
        sessions: [...sessions.secrets.keys()],
    }).toEqual({
        live: [{ id: acting.id, isRevoked: false }],
        revoked: 1,
        sessions: [acting.id],
    });
});

test("sign up by mailed code", async () => {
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
    const signedIn = await logins.login.findFirst();
    const personal = await accounts.database
        .select({ scope: account.table.scope, kind: account.table.kind })
        .from(account.table)
        .where(eq(account.table.handle, "bea"));
    const person = await accounts.database
        .select({ locale: user.table.locale })
        .from(user.table)
        .where(eq(user.table.id, present(signedIn, "the login").subject.id));
    expect({ refused, taken, personal, person }).toEqual({
        refused: [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            `email '${email}' is invalid: unknown, so sign up with a handle`,
        ],
        taken: [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            "handle 'bea' is invalid: taken, so choose another",
        ],
        personal: [{ scope: present(signedIn, "the login").subject.id, kind: "personal" }],
        // store the time zone's region with a bare locale
        person: [{ locale: "en-CH" }],
    });
});
