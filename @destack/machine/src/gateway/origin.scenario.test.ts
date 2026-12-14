import { TEST_UNIVERSE } from "@destack/universe/test";
import { WebSocketUpgrade } from "@destack/environment";
import accountPackage from "@destack/account/package";
import * as accountObject from "@destack/account/object";
import { anyone, LinkSecret, principal } from "@destack/access";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import {
    PackageMount,
    PART_BYTES,
    ObjectFile,
    EDITION_HEADER,
    VERSION_HEADER,
    Bookmark,
    ScopePath,
} from "@destack/object";
import { comment } from "@destack/social/object";
import { ObjectCollection, ObjectFileClient, ObjectConnection } from "@destack/object/client";
import { eq } from "@destack/db";
import type { TestDatabase } from "@destack/db/test";
import { Failure } from "@destack/error";
import { OriginPath, PackageId } from "@destack/package";
import { Digest, nth, present, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";
import * as stackObject from "@destack/installation/object";
import objectPackage from "@destack/object/package";
import installationPackage from "@destack/installation/package";
import { expect, refusal, test } from "@destack/test";
import { OpenPath, ViewAddress, ViewState } from "@destack/view/declare";
import { LINK_COOKIE } from "./origin.ts";
import {
    MEMBER_EMAIL,
    note,
    tasks,
    task,
    tasksPackage,
    misplacedTasksPackage,
    delegatedTasksPackage,
    Identified,
    Titled,
    notesBuild,
    tasksBuild,
    articles,
    article,
    articlesBuild,
    openHome,
    openWork,
    openShared,
    install,
    installTasks,
    openPage,
    answered,
    summary,
    header,
    firstCookie,
    viewOf,
    signInHome,
    loadFrame,
    launch,
} from "./test/origin.ts";

test("serve another origin by bearer", async () => {
    // launch notes for another origin, which asks for the session as JSON
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { device } = computer;
    const listener = computer.computer;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const login = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        view: "home",
        path: "/",
    });
    const launched = await launch(device, login, address);
    const origin = new URL(launched.url).origin;
    const host = "https://home.example";
    const exchanged = await listener.fetch(
        new Request(launched.url, { headers: { origin: host, accept: "application/json" } }),
    );
    const { session } = schema.object({ session: schema.string() }).parse(await exchanged.json());

    // ask whether it may call with the bearer
    const preflight = await listener.fetch(
        new Request(`${origin}${ScopePath.of(spaceId)}`, {
            method: "OPTIONS",
            headers: {
                origin: host,
                "access-control-request-method": "POST",
                "access-control-request-headers": "authorization, content-type",
            },
        }),
    );

    // write and list notes over a socket from the other origin, under the bearer
    const sockets = present(computer.computer.machine.hibernation, "the computer's sockets");
    const send = (request: Request) => {
        const headers = new Headers(request.headers);
        headers.set("origin", host);

        return listener.fetch(new Request(request, { headers }));
    };
    const mounted = ObjectConnection.open({
        scope: spaceId,
        url: ObjectConnection.url(`${origin}${ScopePath.of(spaceId)}`),
        websocket: (url, protocols) => sockets.open(send, WebSocketUpgrade.to(url, protocols)),
        authorize: async (request) => {
            const headers = new Headers(request.headers);
            headers.set("authorization", `Bearer ${session}`);

            return new Request(request, { headers });
        },
        environment: device.environment,
    });
    await mounted.run(note, "create", { slug: "groceries", title: "Groceries" });
    const listed = (await mounted.list(note)).map((row) => row["title"]);

    expect({
        exchanged: [exchanged.status, exchanged.headers.get("access-control-allow-origin")],
        preflight: [
            preflight.status,
            preflight.headers.get("access-control-allow-origin"),
            preflight.headers.get("access-control-allow-methods"),
            preflight.headers.get("access-control-allow-headers"),
            preflight.headers.get("access-control-max-age"),
        ],
        listed,
    }).toEqual({
        exchanged: [200, "*"],
        preflight: [204, "*", "POST", "authorization, content-type", "7200"],
        listed: ["Groceries"],
    });
});
/** Connect to a home through its tasks installation, built from a package. */
async function connectTasks(described: typeof tasksPackage) {
    // install notes and tasks
    const opened = await openHome();
    const { crypto } = opened.computer.environment;
    await install(opened, await notesBuild(crypto), "notes");
    await install(opened, await tasksBuild(crypto, described), "tasks");
    const connect = async (installation: string, view: string) => {
        const address = ViewAddress.of({
            space: opened.address,
            installation,
            view,
            path: "/",
        });
        const page = await openPage(opened, address);

        return { page, store: page.connect(opened.spaceId) };
    };

    // write a note as the owner through notes
    const written = await connect("notes", "home");
    await written.store.run(note, "create", { slug: "groceries", title: "Groceries" });

    return { opened, tasks: await connect("tasks", "board") };
}

test("read another installation's objects with every permission", async () => {
    const own = await connectTasks(tasksPackage);
    const every = await connectTasks(delegatedTasksPackage);

    // refuse notes outside the tasks grant, and list them under a full grant
    expect({
        own: await refusal(own.tasks.store.list(note)),
        every: (await every.tasks.store.list(note)).map((row) => row["title"]),
    }).toEqual({
        own: [
            "FORBIDDEN",
            "GRANT_DENIED",
            `'list' on note in '${own.opened.spaceId}' is forbidden: outside grant '${own.tasks.page.grant.id}'`,
        ],
        every: ["Groceries"],
    });
});
test("ask for consent at Home", async () => {
    // install notes in the owner's work space, and sign the person they shared it with in at its Home
    const opened = await openShared(await openHome());
    const { computer, spaceId } = opened;
    const { universe } = computer.world;
    const listener = computer.computer;
    const launched = await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const member = await universe.signIn(MEMBER_EMAIL);
    const home = await signInHome(opened, member);

    // open notes through Home's page, as its frame does, before the member allowed notes anything
    const notesHome = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        view: "home",
        path: "/",
    });
    const open = () =>
        listener.fetch(
            new Request(`${home.origin}${OpenPath.of(notesHome)}`, {
                headers: { accept: "application/json", cookie: home.cookie },
            }),
        );
    const opening = await open();
    const refused = await Failure.read(opening);

    // request what lifts the refusal at Home, which sends the member to the issuer signed as notes
    const lift = ViewState.request(refused);
    const query = new URLSearchParams({ return: "/notes", ...lift });
    const follow = async (from: Response, cookie: string) => {
        const approved = await universe.approve(header(from, "location"), member);

        return listener.fetch(new Request(approved, { headers: { cookie } }));
    };
    const requested = await listener.fetch(
        new Request(`${home.origin}${OriginPath.request}?${query.toString()}`, {
            headers: { cookie: home.cookie },
        }),
    );
    const location = new URL(header(requested, "location"));
    const detail = await pushedGrant(universe.storage.database, location);

    // consent at the issuer, which returns to Home, then open notes again and load it in its frame
    const consented = await follow(requested, firstCookie(requested));
    const reopened = await open();
    const reopening = schema.object({ location: schema.string() }).parse(await reopened.json());
    const frame = await loadFrame(opened, reopening.location);

    // ask for writing the member's settings, which the package declares optional, returning to the editor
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
    const merging = await follow(asked, firstCookie(asked));

    // read the request's grant before the issuer spends it: writing alone
    const merged = await pushedGrant(
        universe.storage.database,
        new URL(header(merging, "location")),
    );
    const returned = await follow(merging, firstCookie(merging));

    // refuse, request, consent, then merge into the grant
    expect({
        refused: [opening.status, refused.reason, ViewState.of(refused), lift],
        requested: [requested.status, location.pathname],
        signed: [detail.installation, detail.title?.source, detail.delegate],
        consented: [consented.status, header(consented, "location")],
        reopened: reopened.status,
        frame: [frame.document.status, await viewOf(frame.document)],
        asked: [asked.status, new URL(header(asked, "location")).pathname],
        permissions: merged.permissions.map(({ entry }) =>
            entry.permission === "*" ? "*" : entry.permission.name,
        ),
        returned: new URL(header(returned, "location"), frame.origin).pathname,
    }).toEqual({
        refused: [403, "VIEW_GRANT_DENIED", "ungranted", { installation: "notes" }],
        requested: [302, "/oauth/oauth2/authorize"],
        signed: ["notes", "Test", principal.installation.reference(spaceId, launched.id)],
        consented: [303, "/notes"],
        reopened: 200,
        frame: [200, "home"],
        asked: [302, "/oauth/oauth2/authorize"],
        permissions: ["write", "write"],
        returned: "/editor",
    });
});
test("comment on an article under the articles grant", async () => {
    // create an article as the owner
    const home = await openHome();
    await install(home, await articlesBuild(home.computer.environment.crypto), "articles");
    const address = ViewAddress.of({
        space: home.address,
        installation: "articles",
        view: "reader",
        path: "/",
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
test("share articles by link and with anyone", async () => {
    // open the articles reader as the owner and create a article
    const home = await openHome();
    const { environment } = home.computer.device;
    await install(home, await articlesBuild(home.computer.environment.crypto), "articles");
    const address = ViewAddress.of({
        space: home.address,
        installation: "articles",
        view: "reader",
        path: "/",
    });
    const page = await openPage(home, address);
    const client = (send: (request: Request) => Promise<Response>) =>
        page.connect(home.spaceId, { send, bookmark: new Bookmark() });
    const owner = client(page.fetch);
    const created = Identified.parse(await owner.run(article, "create", { title: "Roadmap" }));

    // publish it to anyone holding a link's secret
    const { secret, digest } = await LinkSecret.create(environment);
    const granted = schema.looseObject({ id: schema.string() }).parse(
        await owner.run(article, "grant", {
            id: created.id,
            relation: "viewer",
            subject: anyone.reference("*", "*"),
            linkSecret: digest,
        }),
    );

    // open the reader by the link as an anonymous visitor, keeping its cookie
    const listener = home.computer.computer;
    const linked = await listener.fetch(new Request(`${page.origin}/reader?link=${secret}`));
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
    await owner.run(article, "revoke", { id: created.id, relationshipId: granted.id });
    const revoked = await read(visit(cookie));
    // create a second article and let anyone edit it
    const draft = Identified.parse(await owner.run(article, "create", { title: "Draft" }));
    await owner.run(article, "grant", {
        id: draft.id,
        relation: "editor",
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
        refusal(editor(from).run(article, "update", { id: draft.id, title }));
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
                `${LINK_COOKIE}=${secret}; Path=/; HttpOnly; SameSite=Lax`,
                `${LINK_COOKIE}.1=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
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
        without: ["NOT_FOUND", "NOT_FOUND", `article '${created.id}' not found`],
        revoked: ["NOT_FOUND", "NOT_FOUND", `article '${created.id}' not found`],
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
        view: "board",
        path: "/",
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
        view: "board",
        path: "/",
    });
    const page = await openPage(home, address);

    // create a task, complete it and list it through the page's own package
    const remote = page.connect(home.spaceId);
    const created = Identified.parse(await remote.run(task, "create", { title: "Water" }));
    await remote.run(task, "complete", { id: created.id });
    const listed = await remote.list(task);

    // read the installation through the space's stack, which the grant does not give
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
            "TOKEN_UNAUTHENTICATED",
            `the token endpoint refused the request: invalid_token: authentication required: grant '${page.grant.id}' is revoked`,
        ],
        signedOut: [
            "BAD_REQUEST",
            "GRANT_INVALID",
            "the token endpoint refused the request: invalid_grant: cannot use client: revoked",
        ],
    });
});
test("call a space on another machine", async () => {
    // serve the owner's home here and a work space they joined on another machine
    const home = await openHome();
    const work = await openWork(home);
    await installTasks(work);

    // launch the work space's board from this computer and open it at the work machine
    const { device } = home.computer;
    const login = await device.session(home.login);
    const address = ViewAddress.of({
        space: work.address,
        installation: "tasks",
        view: "board",
        path: "/",
    });
    const launched = await launch(device, login, address);
    const exchanged = await home.computer.browse(new Request(launched.url));
    const cookie = nth(header(exchanged, "set-cookie").split(";"), 0);
    const document = await home.computer.browse(
        new Request(new URL(header(exchanged, "location"), launched.url).href, {
            headers: { cookie },
        }),
    );
    await Promise.all([exchanged.body?.cancel(), document.body?.cancel()]);

    // create and list tasks in the work space through the route the CLI's platform calls take
    const remote = login.connection({ id: tasks.id }, work.spaceId, async () =>
        device.host({ space: work.spaceId, installation: "tasks" }),
    );
    await remote.run(task, "create", { title: "Write the report" });
    const listed = await remote.list(task);

    expect({
        host: new URL(launched.url).host,
        exchanged: [exchanged.status, header(exchanged, "location")],
        document: document.status,
        listed: listed.map((row) => [row["title"], row["status"]]),
    }).toEqual({
        host: `${InstallationOrigin.format({ ...SpaceAddress.origin(work.address), name: "tasks" })}.${TEST_UNIVERSE.domains.space}`,
        exchanged: [303, "/board"],
        document: 200,
        listed: [["Write the report", "open"]],
    });
});

/** Read the grant a pushed request asks for, as the issuer stored it. */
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
