import accountPackage from "@destack/account/package";
import * as accountObject from "@destack/account/object";
import {
    type ConsentRequest,
    GRANT_DETAIL,
    OAuthError,
    TokenResponse,
} from "@destack/account/authentication";
import { Issuer } from "@destack/account/client";
import { ACCESS_TOKEN_TYPE } from "@destack/account/oauth";
import { TestBrowser } from "@destack/account/test";
import { TEST_UNIVERSE } from "@destack/universe/test";
import { accessGrant, type GrantPermission, principal } from "@destack/access";
import { type PartitionId, Pkce } from "@destack/access/token";
import { Failure } from "@destack/error";
import { PackageMount, Bookmark } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import { eq } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { OriginPath } from "@destack/package";
import { Identifier, present, schema } from "@destack/schema";
import { MCP_PROTECTED_RESOURCE_PATH } from "@destack/mcp/http";
import { setting } from "@destack/setting/object";
import objectPackage from "@destack/object/package";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { OWNER_EMAIL } from "../computer/test/index.ts";
import {
    MEMBER_EMAIL,
    notesBuild,
    notesPackage,
    openHome,
    openWork,
    TestVisit,
    spaceOriginOf,
    DOCUMENT,
    openShared,
    install,
    header,
    firstCookie,
    viewOf,
    TestHome,
} from "./test/origin.ts";

/** The token of a code a machine redeemed. */
const Redeemed = schema.looseObject({
    tokens: schema.looseObject({ accessToken: schema.string() }),
});

test("ask for consent at Home", async () => {
    // install notes in the owner's work space, and sign the person they shared it with in at its Home
    const opened = await openShared(await openHome());
    const { computer } = opened;
    const { universe } = computer.world;
    const listener = computer.computer;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const member = await universe.signIn(MEMBER_EMAIL);
    const home = await TestHome.signIn(opened, member);

    // open notes in its frame without consent
    await home.exchange("notes");
    const frame = await home.frame("notes", "/home");
    const follow = async (from: Response, cookie: string) => {
        const approved = await universe.approve(header(from, "location"), member);

        return listener.fetch(new Request(approved, { headers: { cookie } }));
    };

    // ask for the optional settings grant
    const optional = new URLSearchParams({
        package: setting.package.id,
        type: setting.name,
        name: "write",
        return: "/editor",
    });
    const asked = await listener.fetch(
        new Request(`${frame.origin}${OriginPath.request}?${optional.toString()}`, {
            headers: { cookie: frame.cookie },
        }),
    );
    const authorizing = await listener.fetch(
        new Request(header(asked, "location"), { headers: { cookie: home.cookie } }),
    );

    // read the request's grant before the issuer spends it: writing alone
    const merged = await pushedGrant(
        universe.storage.database,
        new URL(header(authorizing, "location")),
    );

    // consent at the issuer, authorize at Home again, and return the code to notes
    const merging = await follow(authorizing, firstCookie(authorizing));
    const reauthorized = await listener.fetch(
        new Request(new URL(header(merging, "location"), home.origin).href, {
            headers: { cookie: home.cookie },
        }),
    );
    const returned = await listener.fetch(
        new Request(header(reauthorized, "location"), { headers: { cookie: firstCookie(asked) } }),
    );

    // read the app package of the grant to notes
    const consented = await universe.storage.database
        .select({ app: accessGrant.packageId })
        .from(accessGrant)
        .where(eq(accessGrant.delegateId, merged.delegate.id));

    // expect the frame and the merged grant
    expect({
        frame: [frame.document.status, await viewOf(frame.document)],
        asked: [asked.status, new URL(header(asked, "location")).pathname],
        authorizing: [authorizing.status, new URL(header(authorizing, "location")).pathname],
        permissions: merged.permissions.map(({ entry }) =>
            entry.permission === "*" || entry.permission === "present"
                ? entry.permission
                : entry.permission.name,
        ),
        returned: new URL(header(returned, "location"), frame.origin).pathname,
        tile: [merged.icon, merged.color],
        consented,
    }).toEqual({
        frame: [200, "home"],
        asked: [302, OriginPath.authorize],
        authorizing: [302, "/oauth/oauth2/authorize"],
        permissions: ["write", "write"],
        returned: "/editor",
        tile: [notesPackage.icon, notesPackage.color],
        consented: [{ app: merged.packageId }],
    });
});

test("return to the page with its confirmation", async () => {
    // open a space in its owner's browser
    const opened = await openWork(await openHome());
    const visit = await TestVisit.open(opened, OWNER_EMAIL);
    await visit.enroll();

    // request a recent sign-in for a page's call, and one without
    const confirmation = "3f0c5a52-7f0e-4c53-9d0e-6f1f0f6f3a11";
    const query = { assurance: "2", "max-age": "900000", return: "/home/history?filter=backups" };
    const request = async (asked: Record<string, string>) => {
        const search = new URLSearchParams(asked).toString();
        const last = await visit.navigate(`${visit.origin}${OriginPath.request}?${search}`);
        const { pathname, searchParams } = new URL(last);

        return [pathname, Object.fromEntries(searchParams)] as const;
    };
    const [path, returned] = await request({ ...query, confirmation });
    const plain = await request(query);

    expect({ path, returned, plain }).toEqual({
        path: "/home/history",
        returned: { filter: "backups", confirmation },
        plain: ["/home/history", { filter: "backups" }],
    });
});

test("clear a space's data in a browser once its person signed out", async () => {
    // serve a space, and sign in a browser of its owner
    const opened = await openWork(await openHome());
    const { world } = opened.computer;
    const { universe } = world;
    const environment = world.simulation.environment("browser");
    const send = (request: Request) => environment.network.fetch(request);
    const { issuer: address } = TEST_UNIVERSE;
    const browser = new TestBrowser(address, send, "en", environment, world.simulation);
    await browser.signIn(
        OWNER_EMAIL,
        async () => present((await universe.mail.codes()).at(-1), "the mailed code").otp,
    );

    // open its Home, which signs the browser in there
    const origin = await spaceOriginOf(opened);
    const listener = opened.computer.computer;
    const started = await listener.fetch(new Request(`${origin}/`, { headers: DOCUMENT }));
    const granted = await browser.navigate(header(started, "location"));
    const landed = await listener.fetch(
        new Request(header(granted, "location"), {
            headers: { cookie: firstCookie(started), ...DOCUMENT },
        }),
    );
    const cookie = firstCookie(landed);

    // send the browser to the space's end while signed in, then after signing out
    const end = async () => {
        const answer = await listener.fetch(
            new Request(`${origin}${OriginPath.end}`, { headers: { cookie, ...DOCUMENT } }),
        );

        return {
            status: answer.status,
            next: answer.headers.get("location") ?? answer.headers.get("refresh"),
            cleared: answer.headers.get("clear-site-data"),
        };
    };
    const signedIn = await end();
    const origins = await browser.issuer.signOut();
    const signedOut = await end();

    // ask whether the space is there as the universe's page does, and sign out again
    const asked = await listener.fetch(new Request(`${origin}${OriginPath.end}`));
    const again = await browser.issuer.signOut();

    const signOutPage = TEST_UNIVERSE.page("signOut").href;

    expect({
        origins,
        signedIn,
        signedOut,
        asked: [asked.status, asked.headers.get("clear-site-data")],
        again,
    }).toEqual({
        origins: [origin],
        signedIn: { status: 302, next: signOutPage, cleared: null },
        signedOut: {
            status: 200,
            next: `0; url=${signOutPage}`,
            cleared: '"cache", "storage"',
        },
        asked: [204, null],
        again: [],
    });
});

test("give a foreign Home a token of its own space alone", async () => {
    // serve a space, and sign in a browser of a person who has nothing to do with it
    const opened = await openWork(await openHome());
    const { world } = opened.computer;
    const { universe } = world;
    const stranger = await universe.signIn("stranger@example.test");
    const environment = world.simulation.environment("browser");
    const send = (request: Request) => environment.network.fetch(request);
    const { issuer: address, origin: universeOrigin } = TEST_UNIVERSE;
    const browser = new TestBrowser(address, send, "en", environment, world.simulation);
    await browser.signIn(
        "stranger@example.test",
        async () => present((await universe.mail.codes()).at(-1), "the mailed code").otp,
    );

    // open its Home, noting the token its machine redeems
    const redeemed = vi.spyOn(Issuer.prototype, "redeem");
    onTestFinished(() => redeemed.mockRestore());
    const origin = await spaceOriginOf(opened);
    const listener = opened.computer.computer;
    const first = await listener.fetch(new Request(`${origin}/`, { headers: DOCUMENT }));
    const back = await browser.navigate(header(first, "location"));
    const cookie = firstCookie(first);
    await listener.fetch(new Request(header(back, "location"), { headers: { cookie } }));
    const [result] = redeemed.mock.results;
    const { tokens } = Redeemed.parse(await result?.value);
    const token = tokens.accessToken;

    // call as the stranger with it, and exchange it for each space
    const accounts = ObjectCollection.http(
        accountPackage,
        {
            url: PackageMount.url(universeOrigin, accountPackage.id),
            headers: { authorization: `Bearer ${token}` },
            fetch: send,
        },
        environment,
    );
    const issuer = new Issuer(address, send, environment, new Bookmark());
    const exchange = (partition: Identifier<"space">) =>
        issuer.exchange({ token, type: ACCESS_TOKEN_TYPE }, objectPackage.id, { partition });
    const attempts = {
        accounts: () => accounts.account.findMany({ scope: stranger.id }),
        rename: () => accounts.user.update({ id: stranger.id, name: "Taken" }),
        clients: () => accounts.client.findMany({ scope: stranger.id }),
        spaces: () => accounts.space.findMany({ scope: stranger.account }),
        unbound: () => issuer.exchange({ token, type: ACCESS_TOKEN_TYPE }, objectPackage.id, {}),
        home: () => exchange(stranger.home),
        own: () => exchange(opened.spaceId),
    };
    const outcomes: Record<string, unknown> = {};
    for (const [name, attempt] of Object.entries(attempts)) {
        const outcome = await refusal(Promise.resolve(attempt()));
        outcomes[name] = outcome === "done" ? outcome : outcome[1];
    }

    // expect the machine to reach its own space alone
    expect(outcomes).toEqual({
        accounts: "TOKEN_UNAUTHENTICATED",
        rename: "TOKEN_UNAUTHENTICATED",
        clients: "TOKEN_UNAUTHENTICATED",
        spaces: "TOKEN_UNAUTHENTICATED",
        unbound: "CLIENT_INVALID",
        home: "CLIENT_INVALID",
        own: "done",
    });
});

/** The address a space's MCP endpoint takes tokens for (RFC 9728). */
const ProtectedResource = schema.looseObject({ resource: schema.url() });

test("take a token toward a space's MCP endpoint in that space alone", async () => {
    // serve two spaces of the owner, and register a program as their client
    const home = await openHome();
    const opened = await openWork(home);
    const { world } = opened.computer;
    const { universe, owner } = world;
    const environment = world.simulation.environment("browser");
    const send = (request: Request) => environment.network.fetch(request);
    const described = await opened.computer.computer.fetch(
        new Request(`${await spaceOriginOf(opened)}${MCP_PROTECTED_RESOURCE_PATH}`),
    );
    const { resource } = ProtectedResource.parse(await described.json());
    const clientId = Identifier.create("client", environment);
    const redirectUri = "http://127.0.0.1:53682/callback";

    // authorize it toward the space's endpoint as the owner
    const { issuer: address } = TEST_UNIVERSE;
    const verifier = Pkce.verifier(environment.random);
    const query = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: "offline_access",
        resource,
        code_challenge: await Pkce.challenge(verifier, environment.crypto),
        code_challenge_method: "S256",
    });
    const callback = await universe.approve(
        `${address}/oauth2/authorize?${query.toString()}`,
        owner,
    );
    const code = present(new URL(callback).searchParams.get("code"), "the code");
    const token = async (form: Record<string, string>) => {
        const body = new URLSearchParams({ client_id: clientId, resource, ...form });
        const answer = await send(new Request(`${address}/oauth2/token`, { method: "POST", body }));

        return TokenResponse.parse(await answer.json());
    };
    const redeemed = await token({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
    });
    const renewed = await token({
        grant_type: "refresh_token",
        refresh_token: present(redeemed.refresh_token, "the refresh token"),
    });

    // list the tools of the space with each token, and those of the owner's home
    const list = async (endpoint: string, bearer: string) => {
        const { computer } = endpoint === resource ? opened : home;
        const answer = await computer.computer.fetch(
            new Request(endpoint, {
                method: "POST",
                headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
            }),
        );
        await answer.body?.cancel();

        return answer.status;
    };
    const other = `${await spaceOriginOf(home)}/mcp`;

    // expect the space alone to take them
    expect({
        redeemed: await list(resource, redeemed.access_token),
        renewed: await list(resource, renewed.access_token),
        other: await list(other, redeemed.access_token),
    }).toEqual({ redeemed: 200, renewed: 200, other: 401 });
});

test("refuse what a space's server asks for beside the space", async () => {
    // sign a guest in on their own client, beside the owner's home
    const home = await openHome();
    const guest = await home.computer.signIn("guest@example.test");
    const session = await home.computer.device.session(guest.id);
    const person = guest.subject.id;
    const own = accountObject.Account.home(accountObject.Account.personal(person));

    // answer as the server of the home, for its space and for the guest's
    const decide = vi.fn(async () => await Promise.resolve("approve" as const));
    const answer = async (
        spaceId: string,
        entry: GrantPermission,
        asker: PartitionId = home.spaceId,
    ) => {
        const access = { title: "Ask", actions: [], asks: [], limits: [] };
        const request: ConsentRequest = {
            type: GRANT_DETAIL,
            delegate: principal.space.reference(Scope.universe.id, spaceId),
            package: "@example/notes",
            packageId: accountPackage.id,
            space: "@example",
            permissions: [{ entry, within: "home", access }],
        };
        const refused = OAuthError.of("CONSENT_REQUIRED", "consent is required", {
            data: { authorization_details: [request] },
        });
        const outcome = await refusal(session.answer(Failure.of(refused), { decide }, asker));

        return typeof outcome === "string" ? outcome : outcome[1];
    };
    const everything = { permission: "*", scope: person } as const;
    const { account: shared } = home.computer.world.owner;
    const publish = { permission: accountObject.account.permission("publish"), objectId: shared };
    const { id: machineId } = home.computer.computer.machine;

    // expect the guest to decide on the space's account alone, for the space and its account's home
    expect({
        everything: await answer(home.spaceId, everything),
        other: await answer(own, everything),
        machine: await answer(home.spaceId, publish, machineId),
        space: await answer(home.spaceId, publish),
        account: await answer(home.spaceId, publish, shared),
        decided: decide.mock.calls.length,
        granted: (await session.granted(principal.space.reference(Scope.universe.id, home.spaceId)))
            ?.permissions,
    }).toEqual({
        everything: "PERSONAL_PERMISSION_DENIED",
        other: "DELEGATE_DENIED",
        machine: "DELEGATE_DENIED",
        space: "done",
        account: "done",
        decided: 2,
        granted: [publish],
    });
});

/** Read the grant a pushed request asks for at the issuer. */
async function pushedGrant(database: TestDatabase["database"], location: URL) {
    // read the request its reference points to
    const reference = present(
        location.searchParams.get("request_uri"),
        `the pushed request at '${location.href}'`,
    );
    const id = schema.identifier("authorization-request").parse(reference.split(":").at(-1));
    const { table } = accountObject.authorizationRequest;
    const [stored] = await database.select().from(table).where(eq(table.id, id));

    return present(present(stored, "the pushed request").grant, "the pushed request's grant");
}
