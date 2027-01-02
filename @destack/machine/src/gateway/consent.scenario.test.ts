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
import { TestBrowser, type TestPerson } from "@destack/account/test";
import { TEST_UNIVERSE } from "@destack/universe/test";
import {
    accessGrant,
    ANONYMOUS,
    anyone,
    type GrantPermission,
    principal,
    Role,
} from "@destack/access";
import { type PartitionId, Pkce, TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import { Failure } from "@destack/error";
import {
    PackageMount,
    PART_BYTES,
    ObjectFile,
    EDITION_HEADER,
    VERSION_HEADER,
    Bookmark,
    ScopePath,
    comment,
    draft,
    EVERY_SCOPE,
    AccessPresentation,
    type ObjectType,
    ShareLink,
    relationship,
} from "@destack/object";
import { ObjectCollection, ObjectFileClient } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { eq } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { OriginPath, PackageId } from "@destack/package";
import { Digest, Identifier, type JsonObject, nth, present, schema } from "@destack/schema";
import { MCP_PROTECTED_RESOURCE_PATH } from "@destack/mcp/http";
import { setting } from "@destack/setting/object";
import * as stackObject from "@destack/installation/object";
import objectPackage from "@destack/object/package";
import { Scope } from "@destack/sync";
import installationPackage from "@destack/installation/package";
import { TaskGroup } from "@destack/environment";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { MOUNT_ELEMENT, ViewAddress } from "@destack/view/declare";
import { OWNER_EMAIL } from "../computer/test/index.ts";
import { OriginCookie } from "./cookie.ts";
import { LINK_COOKIE } from "./origin.ts";
import {
    MEMBER_EMAIL,
    task,
    misplacedTasksPackage,
    configuredTasksPackage,
    Identified,
    Titled,
    notesBuild,
    notesPackage,
    tasksBuild,
    articles,
    article,
    articlesBuild,
    openHome,
    openWork,
    TestVisit,
    spaceOriginOf,
    DOCUMENT,
    openShared,
    install,
    installTasks,
    openPage,
    answered,
    summary,
    header,
    firstCookie,
    viewOf,
    TestHome,
    launch,
} from "./test/origin.ts";

/** A list of objects. */
const List = schema.looseObject({ items: schema.array(schema.unknown()) });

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
            typeof entry.permission === "object" && "name" in entry.permission
                ? entry.permission.name
                : entry.permission,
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
    const post = async (site: string) => {
        const headers = { cookie, "sec-fetch-site": site };
        const request = new Request(`${origin}${OriginPath.end}`, { method: "POST", headers });
        const answer = await listener.fetch(request);

        return [answer.status, answer.headers.get("clear-site-data")];
    };
    const posted = [await post("same-origin"), await post("cross-site")];
    const again = await browser.issuer.signOut();

    const signOutPage = TEST_UNIVERSE.page("signOut").href;

    expect({
        origins,
        signedIn,
        signedOut,
        asked: [asked.status, asked.headers.get("clear-site-data")],
        posted,
        again,
    }).toEqual({
        origins: [origin],
        signedIn: { status: 302, next: signOutPage, cleared: null },
        signedOut: {
            status: 200,
            next: `5; url=${signOutPage}`,
            cleared: '"storage"',
        },
        asked: [204, null],
        posted: [
            [204, '"cache"'],
            [204, null],
        ],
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

/** Open a space's Home as a person in their browser, up to a page of it or of the universe. */
async function visitHome(
    opened: Awaited<ReturnType<typeof openHome>>,
    person: TestPerson,
    path = "/",
) {
    // sign the person in at the universe
    const { world, computer: listener } = opened.computer;
    const { universe } = world;
    const environment = world.simulation.environment("browser");
    const browser = new TestBrowser(
        TEST_UNIVERSE.issuer,
        (request) => environment.network.fetch(request),
        "en",
        environment,
        world.simulation,
    );
    await browser.signIn(
        person.email,
        async () => present((await universe.mail.codes()).at(-1), "the mailed code").otp,
    );

    // follow Home's sign-in until it answers a page of its own, or the universe asks
    const origin = await spaceOriginOf(opened);
    let response = await listener.fetch(new Request(`${origin}${path}`, { headers: DOCUMENT }));
    let location = header(response, "location");
    while (URL.canParse(location)) {
        const cookie = firstCookie(response);
        const next = header(await browser.navigate(location), "location");
        if (new URL(next).origin !== origin) {
            return { browser, asked: new URL(next) };
        }
        response = await listener.fetch(new Request(next, { headers: { cookie } }));
        location = header(response, "location");
    }

    return { browser, asked: undefined };
}

test("open a space's Home without a question", async () => {
    // open the owner's home and a space on their own computer, and the home as a guest
    const home = await openHome();
    const work = await openWork(home);
    const { owner, universe } = home.computer.world;
    const guest = await universe.signIn("guest@example.test");
    const visits = [
        await visitHome(home, owner),
        await visitHome(work, owner),
        await visitHome(home, guest),
    ];

    // request a permission that everything in the home gives
    const { packageId, type, name } = setting.permission("write");
    const query = new URLSearchParams({ package: packageId, type, name, return: "/" });
    visits.push(await visitHome(home, owner, `/.destack/request?${query.toString()}`));

    // read what each person gave Home
    const grants = await universe.storage.database
        .select({ person: accessGrant.scope, permissions: accessGrant.permissions })
        .from(accessGrant);
    const given = (person: { readonly id: string; readonly home: string }) =>
        grants
            .filter((each) => each.person === person.id)
            .flatMap(({ permissions }) => permissions)
            .filter(({ permission }) => permission === "*")
            .map(({ scope, objectId }) => {
                const isHome = scope === person.id || scope === person.home;

                return isHome ? "home" : objectId === undefined ? "space" : "space itself";
            });

    // expect everything in a home from its owner alone
    expect({
        asked: visits.map((each) => each.asked),
        owner: [...new Set(given(owner))].toSorted(),
        guest: given(guest),
    }).toEqual({
        asked: [undefined, undefined, undefined, undefined],
        owner: ["home", "space"],
        guest: ["space", "space itself"],
    });
});

test("manage an organization's space from its Home", async () => {
    // found an organization, and invite a person into each role
    const home = await openHome();
    const { universe, owner } = home.computer.world;
    const founded = await owner.client(accountPackage).organization.create({
        name: "Acme",
        handle: "acme",
        regionId: "eu",
    });
    const accountId = founded.payer;
    const spaceId = accountObject.Account.home(accountId);
    const opened = { ...home, spaceId, address: "@acme" };
    const address = { space: "@acme", installation: accountObject.HOME_INSTALLATION, path: "/" };
    const itself = accountObject.space.reference(accountId, spaceId);
    const friend = await universe.signIn("friend@example.test");
    const join = async (relation: "admin" | "member" | "guest") => {
        const login = await home.computer.signIn(`${relation}@example.test`);
        const person = await universe.signIn(`${relation}@example.test`);
        const invitation = await owner.client(objectPackage).invitation.create({
            object: accountObject.organization.reference(Scope.universe.id, founded.id),
            relation,
            subject: person.subject,
        });
        await person.client(objectPackage).invitation.accept({
            scope: Scope.universe.id,
            id: invitation.id,
        });

        return { login: login.id, person };
    };
    const people = {
        owner: { login: home.login, person: owner },
        admin: await join("admin"),
        member: await join("member"),
        guest: await join("guest"),
    };
    await universe.simulation.idle();

    // read, rename, share and delete the space from its Home as each of them
    const manage = async ({ login, person }: (typeof people)["owner"]) => {
        const { asked } = await visitHome(opened, person);
        const page = await openPage({ ...opened, login }, ViewAddress.of(address));
        const remote = page.connect(accountId);
        const act = async (type: ObjectType, name: string, input: JsonObject) => {
            const refused = await refusal(remote.run(type, name, input));

            return typeof refused === "string" ? refused : refused[1];
        };
        const list = async (type: ObjectType) =>
            List.parse(await remote.run(type, "list", {})).items.length;
        const everywhere = accountObject.space.callFrom(
            "list",
            { where: { id: spaceId } },
            EVERY_SCOPE,
            home.computer.environment,
        );
        if (everywhere.kind !== "query") {
            throw new TypeError("the space's list reads");
        }
        const universal = page.connect(Scope.universe.id);
        const target = { accountId, id: spaceId };

        return {
            asked: asked?.pathname,
            rows: await list(accountObject.space),
            railed: List.parse(await universal.call(EVERY_SCOPE, everywhere.call)).items.length,
            rename: await act(accountObject.space, "update", { ...target, title: "Acme" }),
            share: await act(relationship, "touch", {
                object: itself,
                role: Role.VIEWER,
                subject: friend.subject,
            }),
            edit: await act(relationship, "touch", {
                object: itself,
                role: Role.EDITOR,
                subject: friend.subject,
            }),
            isSeeingAccess: (await list(relationship)) > 0,
            delete: await act(accountObject.space, "delete", target),
            account: await act(accountObject.account, "update", {
                scope: founded.id,
                id: accountId,
                name: "Taken",
            }),
        };
    };
    const managed = {
        owner: await manage(people.owner),
        admin: await manage(people.admin),
        member: await manage(people.member),
        guest: await manage(people.guest),
    };

    // expect the owner and the admin to manage it, a fresh sign-in before its deletion, and nothing
    //  of its account
    const seen = { asked: undefined, rows: 1, railed: 1, isSeeingAccess: true };
    const outside = { account: "SCOPE_OUTSIDE_REQUEST_NOT_FOUND" };
    const manager = {
        ...seen,
        ...outside,
        rename: "done",
        share: "done",
        edit: "done",
        delete: "ASSURANCE_UNAUTHENTICATED",
    };
    const reader = {
        ...seen,
        ...outside,
        share: "PERMISSION_DENIED",
        edit: "PERMISSION_DENIED",
    };
    expect(managed).toEqual({
        owner: manager,
        admin: manager,
        member: { ...reader, rename: "PERMISSION_DENIED", delete: "PERMISSION_DENIED" },
        guest: { ...reader, rename: "OBJECT_NOT_FOUND", delete: "OBJECT_NOT_FOUND" },
    });
});

test("open Home at an app that its guest has not consented to", async () => {
    // install a trusted app that asks each person to change its settings in a shared space
    const opened = await openShared(await openHome());
    const { computer, spaceId } = opened;
    const build = await tasksBuild(computer.environment.crypto, configuredTasksPackage);
    const { id } = await install(opened, build, "tasks");
    const { installation } = await computer.installations(opened.login, spaceId);
    await installation.update({ scope: spaceId, id, trust: "trusted" });

    // open the app at the space's address as the guest
    const guest = await computer.world.universe.signIn(MEMBER_EMAIL);
    const home = await TestHome.signIn(opened, guest);
    const document = await home.fetch("/tasks/board", { headers: DOCUMENT });
    const page = await document.text();

    // expect Home's page without the app in it, which the app's frame asks for
    expect({
        status: document.status,
        mounts: page.split(`id="${MOUNT_ELEMENT}">`).length - 1,
        exchange: await refusal(home.exchange("tasks", "/board")),
    }).toEqual({
        status: 200,
        mounts: 0,
        exchange: [
            "FORBIDDEN",
            "VIEW_GRANT_DENIED",
            "view of 'tasks' is forbidden: its person has not granted it",
        ],
    });
});

test("ask a guest for what an installation requests, whatever it says of itself", async () => {
    // open a space's Home as a guest, and act as the space with the identifier
    //  of an installation of the guest
    const opened = await openHome();
    const { universe } = opened.computer.world;
    const person = await universe.signIn("guest@example.test");
    await visitHome(opened, person);
    const space = await opened.computer.computer.machine.space(opened.spaceId);
    const own = Identifier.create("installation", opened.computer.environment);
    const delegate = principal.installation.reference(opened.spaceId, own);
    const sessions = await universe.storage.database
        .select({ id: accountObject.session.table.id })
        .from(accountObject.session.table)
        .where(eq(accountObject.session.table.userId, person.id));

    // request a permission in the guest's home, their account and everywhere
    const { user } = accountObject;
    const permission = user.permission("write");
    const access = AccessPresentation.of({ permission }, () => user);
    const entries = {
        everywhere: { permission },
        home: { permission, scope: person.home },
        package: {
            permission: setting.permission("write"),
            scope: person.home,
            where: { "package-id": setting.package.id },
        },
        installation: {
            permission: draft.permission("read"),
            scope: person.id,
            where: { installation: own },
        },
        wildcard: { permission: "*" as const, scope: person.id },
    };
    const outcomes = [];
    for (const [name, entry] of Object.entries(entries)) {
        for (const within of ["space", "home", "universe"] as const) {
            for (const installation of [accountObject.HOME_INSTALLATION, "notes"]) {
                const request = space.identityOf(delegate).exchange(accountPackage.id, {
                    subject: person.subject,
                    credential: present(sessions.at(-1), "the guest's session").id,
                    requested: {
                        type: GRANT_DETAIL,
                        delegate,
                        installation,
                        package: setting.package.name,
                        packageId: setting.package.id,
                        space: opened.address,
                        permissions: [{ entry, within, access }],
                    },
                });
                outcomes.push([name, within, installation, (await refusal(request))[1]]);
            }
        }
    }

    // expect the universe to ask each time, and to refuse what is the guest's own alone
    const reasons = Object.groupBy(outcomes, ([name]) => String(name));
    expect(
        Object.entries(reasons).map(([name, each = []]) => [
            name,
            each.length,
            [...new Set(each.map(([, , , reason]) => reason))],
        ]),
    ).toEqual([
        ["everywhere", 6, ["CLIENT_INVALID"]],
        ["home", 6, ["CLIENT_INVALID"]],
        ["package", 6, ["CLIENT_INVALID"]],
        ["installation", 6, ["CONSENT_REQUIRED"]],
        ["wildcard", 6, ["CLIENT_INVALID"]],
    ]);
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

test("comment on an article under the articles grant", async () => {
    // create an article as the owner
    const home = await openHome();
    await install(home, await articlesBuild(home.computer.environment.crypto), "articles");
    const address = ViewAddress.of({
        space: home.address,
        installation: "articles",
        path: "/reader",
    });
    const page = await openPage(home, address);
    const owner = page.connect(home.spaceId);
    const created = Identified.parse(await owner.run(article, "create", { title: "Roadmap" }));

    // list and create its comments
    const parent = { packageId: articles.id, type: article.name, id: created.id };
    const before = await refusal(owner.list(comment));
    const commented = await refusal(
        owner.run(comment, "create", { parent, body: [{ text: "Ship it" }] }),
    );

    expect({ before, commented }).toEqual({ before: "done", commented: "done" });
});

test("follow a space as a visitor, leaving out what they may not read", async () => {
    // create a public and a private article
    const home = await openHome();
    await install(home, await articlesBuild(home.computer.environment.crypto), "articles");
    const address = ViewAddress.of({
        space: home.address,
        installation: "articles",
        path: "/reader",
    });
    const page = await openPage(home, address);
    const owner = page.connect(home.spaceId);
    const shared = Identified.parse(await owner.run(article, "create", { title: "Roadmap" }));
    await owner.run(article, "create", { title: "Salaries" });
    await owner.run(relationship, "create", {
        object: article.reference(home.spaceId, shared.id),
        role: Role.VIEWER,
        subject: anyone.reference("*", "*"),
    });

    // open a visitor's device in the space
    const { environment } = home.computer;
    const objects = { article, relationship };
    const local = await TestDatabase.create(DeviceReplica.tables(objects), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, home.spaceId, objects);
    const visitor = await DeviceReplica.open({
        environment,
        database: local.database,
        objects,
        scope: home.spaceId,
        caller: ANONYMOUS,
        remote: page.connect(home.spaceId, {
            send: (request) => {
                const headers = new Headers(request.headers);
                headers.set("origin", page.origin);

                return home.computer.computer.fetch(new Request(request, { headers }));
            },
        }),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => visitor.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await visitor.$close();
    });

    // follow every article of the space
    const followed = visitor.article.findMany({}).subscribe();
    await followed.ready;
    const { table } = article;

    // expect the shared article alone
    expect({
        followed: (await followed.read()).map((row) => row.title),
        stored: (await local.database.select().from(table)).map((row) => row.title),
    }).toEqual({ followed: ["Roadmap"], stored: ["Roadmap"] });
});

test("share articles by link and with anyone", async () => {
    // open the articles reader as the owner and create a article
    const home = await openHome();
    await install(home, await articlesBuild(home.computer.environment.crypto), "articles");
    const address = ViewAddress.of({
        space: home.address,
        installation: "articles",
        path: "/reader",
    });
    const page = await openPage(home, address);
    const client = (send: (request: Request) => Promise<Response>) =>
        page.connect(home.spaceId, { send, bookmark: new Bookmark() });
    const owner = client(page.fetch);
    const created = Identified.parse(await owner.run(article, "create", { title: "Roadmap" }));

    // share it by link
    const granted = schema.looseObject({ id: schema.string() }).parse(
        await owner.run(relationship, "create", {
            object: article.reference(home.spaceId, created.id),
            role: Role.VIEWER,
            subject: anyone.reference("*", "*"),
            isLink: true,
        }),
    );
    const { secret } = ShareLink.parse(await owner.run(relationship, "link", { id: granted.id }));

    // open the reader by the link as an anonymous visitor, keeping its cookie
    const listener = home.computer.computer;
    const linked = await listener.fetch(new Request(`${page.origin}/reader?link=${secret}`));
    const name = new OriginCookie(LINK_COOKIE, new URL(page.origin)).name;
    const cookie = nth(header(linked, "set-cookie").split(";"), 0);
    const visit = (cookies: string | undefined) =>
        client(async (request) => {
            const headers = new Headers(request.headers);
            headers.set("sec-fetch-site", "same-origin");
            if (cookies !== undefined) {
                headers.set("cookie", cookies);
            }

            return listener.fetch(new Request(request, { headers }));
        });
    const read = (visitor: ReturnType<typeof visit>) =>
        refusal(visitor.run(article, "get", { id: created.id }));
    const withLink = Titled.parse(
        await visit(cookie).run(article, "get", { id: created.id }),
    ).title;
    const without = await read(visit(undefined));

    // open the reader by a malformed secret, and by a path a browser reads as another host
    const malformed = await listener.fetch(new Request(`${page.origin}/reader?link=forged`));
    const outside = await listener.fetch(
        new Request(`${page.origin}//evil.example/reader?link=${secret}`),
    );

    // revoke the link, then read by it again
    await owner.run(relationship, "delete", { id: granted.id });
    const revoked = await read(visit(cookie));

    // create a second article and let anyone edit it
    const started = Identified.parse(await owner.run(article, "create", { title: "Draft" }));
    await owner.run(relationship, "create", {
        object: article.reference(home.spaceId, started.id),
        role: Role.EDITOR,
        subject: anyone.reference("*", "*"),
    });

    // edit it as two anonymous visitors, each from the address its first proxy wrote
    const editor = (from: string) =>
        client(async (request) => {
            const headers = new Headers(request.headers);
            headers.set("sec-fetch-site", "same-origin");
            headers.set("forwarded", `for=${from}`);

            return listener.fetch(new Request(request, { headers }));
        });
    const edit = (from: string, title: string) =>
        refusal(editor(from).run(article, "update", { id: started.id, title }));
    const first = await edit("192.0.2.1", "Plan");
    const again = await edit("192.0.2.1", "Plans");
    const other = await edit("192.0.2.2", "Plans");

    expect({
        linked: [linked.status, header(linked, "location"), linked.headers.getSetCookie()],
        outside: header(outside, "location"),
        malformed: await summary(malformed),
        withLink,
        without,
        revoked,
        first,
        again,
        other,
    }).toEqual({
        linked: [
            303,
            "/reader",
            [
                `${name}=${secret}; Path=/; HttpOnly; SameSite=Lax`,
                `${name}.1=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
            ],
        ],
        outside: "/evil.example/reader",
        malformed: answered(
            "FORBIDDEN",
            "LINK_SECRET_DENIED",
            403,
            "link secret is forbidden: does not match",
            "@destack/access",
        ),
        withLink: "Roadmap",
        without: ["NOT_FOUND", "OBJECT_NOT_FOUND", `article '${created.id}' not found`],
        revoked: ["NOT_FOUND", "OBJECT_NOT_FOUND", `article '${created.id}' not found`],
        // let each visitor edit once an hour, the second visitor apart from the first
        first: "done",
        again: [
            "TOO_MANY_REQUESTS",
            "RATE_EXHAUSTED",
            "'article.update' exceeds its limit of 1 calls per 3600000 ms",
        ],
        other: "done",
    });
});

test("refuse unread permissions", async () => {
    // install tasks asking to read tasks in the account
    const home = await openHome();
    const build = await tasksBuild(home.computer.environment.crypto, misplacedTasksPackage);
    await install(home, build, "tasks");

    // launch its board as the owner
    const { device } = home.computer;
    const session = await device.session(home.login);
    const address = ViewAddress.of({
        space: home.address,
        installation: "tasks",
        path: "/board",
    });

    // refuse the launch, naming the permission and its placement
    expect(await refusal(launch(device, session, address))).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "permission 'task.read' is invalid: its type is never read through its placement 'account'",
    ]);
});

test("serve the tasks board's calls", async () => {
    // open the tasks board in the owner's home
    const home = await openHome();
    const { owner } = home.computer.world;
    const { environment } = home.computer;
    const listener = home.computer.computer;
    const installation = await installTasks(home);
    const address = ViewAddress.of({
        space: home.address,
        installation: "tasks",
        path: "/board",
    });
    const page = await openPage(home, address);

    // create a task, complete it and list it through the page's own package
    const remote = page.connect(home.spaceId);
    const created = Identified.parse(await remote.run(task, "create", { title: "Water" }));
    await remote.run(task, "complete", { id: created.id });
    const listed = await remote.list(task);

    // refuse reading the installation through the space's stack
    const outside = await page.fetch(
        new Request(
            `${page.origin}${ScopePath.of(home.spaceId)}${PackageMount.path(installationPackage.id)}/installations/${installation.id}?scope=${home.spaceId}`,
            { headers: { [VERSION_HEADER]: installationPackage.version, [EDITION_HEADER]: "1" } },
        ),
    );

    // refuse a call from another site, and show an anonymous visitor without the page's cookie no tasks
    const foreignCall = await listener.fetch(
        new Request(
            `${page.origin}${ScopePath.of(home.spaceId)}${PackageMount.path(installation.packageId)}/tasks`,
            { headers: { cookie: page.cookie, origin: "https://foreign.test" } },
        ),
    );
    const visitor = page.connect(home.spaceId, {
        send: (request) => {
            const headers = new Headers(request.headers);
            headers.set("origin", page.origin);

            return listener.fetch(new Request(request, { headers }));
        },
    });
    const unshared = (await visitor.list(task)).map((row) => row["title"]);

    // send two parts of a photo from the page, and create a task with it
    const mounted = `${page.origin}${ScopePath.of(home.spaceId)}${PackageMount.path(installation.packageId)}`;
    const files = new ObjectFileClient({
        url: mounted,
        fetch: page.fetch,
        environment,
    });
    const bytes = new Uint8Array(PART_BYTES + 1000).map((_, place) => place % 251);
    const photo = await files.upload(new Blob([bytes]), { name: "tram.jpg", type: "image/jpeg" })
        .done;
    const ride = Identified.parse(await remote.run(task, "create", { title: "Ride", photo }));

    // show a range across its parts as an image of the page does, and refuse another site
    const reference = task.reference(home.spaceId, ride.id);
    const photoAddress = ObjectFile.address(mounted, reference, "photo");
    const range = { range: `bytes=${PART_BYTES - 4}-${PART_BYTES + 3}` };
    const shown = await page.fetch(new Request(photoAddress, { headers: range }));
    const foreignFile = await listener.fetch(
        new Request(photoAddress, {
            headers: { cookie: page.cookie, "sec-fetch-site": "cross-site" },
        }),
    );
    const isSame =
        (await Digest.of(await files.open(reference, "photo"), environment.crypto)) ===
        (await Digest.of(bytes, environment.crypto));

    // revoke the grant, then refuse the page's next token once its current one lapses
    const bookmark = new Bookmark();
    const list = (opened: typeof page) =>
        refusal(opened.connect(home.spaceId, { bookmark }).list(task));
    const before = await list(page);
    const accounts = page.session.client(accountPackage);
    const objects = ObjectCollection.http(
        objectPackage,
        { ...page.session.endpoint(PackageId.parse(objectPackage.id)), bookmark },
        home.computer.device.environment,
    );
    await objects.grant.revoke({
        scope: owner.id,
        id: page.grant.id,
    });
    await home.computer.world.simulation.wait(
        environment.clock.sleep(TOKEN_LIFETIME_MILLISECONDS + 1),
    );
    const revoked = await list(page);

    // grant it again, then revoke the launching client
    const regranted = await openPage(home, address);
    await accounts.client.revoke({
        scope: owner.id,
        id: present(regranted.signedIn.row.client.id, "the login's client"),
    });
    const signedOut = await list(regranted);

    const originDenied = answered(
        "FORBIDDEN",
        "ORIGIN_DENIED",
        403,
        "page origin is forbidden: can only be called from the page itself",
    );
    expect({
        listed: listed.map((row) => [row["title"], row["status"]]),
        outside: [outside.status, await outside.json()],
        foreignCall: await summary(foreignCall),
        unshared,
        photo: [photo.parts.length, photo.size],
        isSame,
        shown: [shown.status, shown.headers.get("content-range"), await shown.bytes()],
        foreignFile: await summary(foreignFile),
        before,
        revoked,
        signedOut,
    }).toEqual({
        listed: [["Water", "done"]],
        outside: [
            403,
            {
                defined: true,
                code: "FORBIDDEN",
                status: 403,
                reason: "GRANT_DENIED",
                domain: "@destack/object",
                message: `'read' on installation '${installation.id}' is forbidden: outside grant '${page.grant.id}'`,
                data: {
                    permission: stackObject.installation.permission("read"),
                    scope: home.spaceId,
                    objectId: installation.id,
                    grant: page.grant.id,
                },
            },
        ],
        foreignCall: originDenied,
        unshared: [],
        photo: [2, bytes.byteLength],
        isSame: true,
        shown: [
            206,
            `bytes ${PART_BYTES - 4}-${PART_BYTES + 3}/${bytes.byteLength}`,
            bytes.slice(PART_BYTES - 4, PART_BYTES + 4),
        ],
        foreignFile: originDenied,
        before: "done",
        revoked: [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the person's grant or sign-in ended",
        ],
        signedOut: [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the person's grant or sign-in ended",
        ],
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
