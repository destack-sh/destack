import * as accountObject from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { Pipe } from "@destack/environment";
import { testHost } from "@destack/test/host";
import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { OriginPath, PackageModule, Sandbox, PackageVersion } from "@destack/package";
import { FileResponse } from "@destack/package/file";
import { ObjectReference, Scope } from "@destack/sync";
import { Identifier, nth, present, schema } from "@destack/schema";
import { eq } from "@destack/db";
import * as installationObject from "@destack/installation/object";
import { setting } from "@destack/setting/object";
import { expect, refusal, test } from "@destack/test";
import {
    BUILD_PARAMETER,
    OfflinePageSet,
    PageHead,
    SCENARIO_VIEW,
    ViewAddress,
    ViewContext,
} from "@destack/view/declare";
import { OriginCookie } from "./cookie.ts";
import { SESSION_COOKIE } from "./origin.ts";
import { TestViewBuild } from "./test/view.ts";
import {
    BOARD,
    GREETING,
    WIDGETS,
    note,
    tasks,
    Identified,
    FRAME,
    Launched,
    notesBuild,
    draftsBuild,
    openHome,
    install,
    installTasks,
    openPage,
    answered,
    summary,
    header,
    contextOf,
    notesLabel,
    launch,
    CHUNK_PATH,
    firstCookie,
    originOf,
    TestHome,
} from "./test/origin.ts";
import { OWNER_EMAIL } from "../computer/test/index.ts";

/** A build digest no page of the space runs. */
const STALE_BUILD = "0".repeat(64);

test("launch a view", async () => {
    // install notes in the owner's home
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { device, world } = computer;
    const listener = computer.computer;
    const { owner } = world;
    const build = await notesBuild(computer.environment.crypto);
    const installation = await install(opened, build, "notes");
    const image = await world.distribution.image(build);
    const link = await (await computer.machine.space(spaceId)).link(image);
    const login = await device.session(opened.login);

    // choose the owner's language and time zone
    const accounts = owner.client(accountPackage);
    const profile = await accounts.user.get({ id: owner.id });
    await accounts.user.update({
        id: owner.id,
        revision: profile.revision,
        timeZone: "Europe/London",
        locale: "en-GB",
    });

    // wait until the space's replica of the profile has them
    const { database } = await computer.computer.machine.space(spaceId);
    await computer.waitUntil(database, async () => {
        const followed = await database
            .snapshot()
            .read(accountObject.user.table)
            .findFirst({ where: { id: owner.id } });

        return followed?.locale === "en-GB";
    });
    const address = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        path: "/",
    });

    // launch it with the view's grant, then exchange its token
    const launched = await launch(device, login, address);
    const granted = await login.granted(principal.installation.reference(spaceId, installation.id));
    const exchanged = await listener.fetch(new Request(launched.url));
    const cookie = nth(header(exchanged, "set-cookie").split(";"), 0);
    const page = new URL(header(exchanged, "location"), launched.url).href;
    const document = await listener.fetch(new Request(page, { headers: { cookie } }));
    const policy = document.headers.get("permissions-policy");
    const context = await contextOf(document);

    // read the sessions the launch opened at the space
    const opening = await database
        .snapshot()
        .read(accountObject.spaceSession.table)
        .findMany({ where: { scope: owner.id } });

    // open the origin's root, the main view
    const port = new URL(await device.origin()).port;
    const root = await listener.fetch(
        new Request(`http://${notesLabel(opened.address)}.space.localhost:${port}/`),
    );
    // write a note from the home view, then open it in the view presenting notes most strongly and in the view asked for
    const writer = await openPage(opened, address);
    const written = Identified.parse(
        await writer
            .connect(spaceId)
            .run(note, "create", { slug: "groceries", title: "Groceries" }),
    );
    const groceries = ObjectReference.parse(note.reference(spaceId, written.id));

    // open the note at a path no view names
    const unnamed = await listener.fetch(
        new Request(`http://${notesLabel(opened.address)}.space.localhost:${port}/groceries`, {
            headers: { cookie, ...FRAME },
        }),
    );

    const openIn = async (view?: string) => {
        const object = await device.launch(login, {
            object: groceries,
            view: view ?? null,
            path: "/",
            state: {},
        });
        const objectTraded = await listener.fetch(new Request(object.url));
        const objectCookie = nth(header(objectTraded, "set-cookie").split(";"), 0);
        const location = new URL(header(objectTraded, "location"), object.url);
        const objectDocument = await listener.fetch(
            new Request(location.href, { headers: { cookie: objectCookie } }),
        );
        const objectContext = Launched.parse(await contextOf(objectDocument));

        return [location.pathname, objectContext.view];
    };
    const strongest = await openIn();
    const asked = await openIn("home");

    // refuse the editor view once drafts serves an editor of notes too
    await install(opened, await draftsBuild(computer.environment.crypto), "drafts");
    const ambiguous = await refusal(
        device.launch(login, { object: groceries, view: "editor", path: "/", state: {} }),
    );

    // refuse a type no view presents
    const unpresented = await refusal(
        device.launch(login, {
            object: { ...groceries, type: "folder" },
            view: null,
            path: "/",
            state: {},
        }),
    );
    const person = principal.user.reference(Scope.universe.id, owner.id);
    const permissions = [
        { permission: note.permission("read"), scope: spaceId },
        { permission: note.permission("manage"), scope: spaceId },
        { permission: principal.space.permission("members"), scope: spaceId },
        { permission: setting.permission("read"), scope: owner.id },
        { permission: setting.permission("read"), scope: spaceId },
    ];
    const session = new OriginCookie(SESSION_COOKIE, new URL(launched.url)).name;
    expect({
        granted: { ...granted, id: "grant" },
        url: launched.url.replace(/token=[^&]+/u, "token=…"),
        target: launched.target,
        exchanged: [exchanged.status, header(exchanged, "location"), cookie.split("=")[0]],
        cookie: exchanged.headers
            .getSetCookie()
            .map((line) => line.replace(/^([^=]+)=[^;]+/u, "$1=…")),
        document: document.status,
        context,
        policy,
        root: [root.status, Launched.parse(await contextOf(root)).view],
        unnamed: [unnamed.status, Launched.parse(await contextOf(unnamed)).view],
        strongest,
        asked,
        ambiguous,
        unpresented,
        opening: opening.length,
    }).toEqual({
        opening: 1,
        granted: { id: "grant", scope: owner.id, permissions },
        url: `http://${notesLabel(opened.address)}.space.localhost:${port}/?token=…`,
        target: installation.id,
        exchanged: [303, "/", session],
        cookie: [
            `${session}=…; Path=/; HttpOnly; SameSite=Lax; Max-Age=1209600`,
            `${session}.1=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
        ],
        document: 200,
        context: {
            installation: { id: installation.id, name: installation.name },
            space: spaceId,
            account: owner.account,
            address: `@${owner.handle}`,
            home: owner.home,
            view: "home",
            build: image,
            link,
            base: "",
            root: "",
            universe: computer.world.universe.origin,
            pages: computer.world.universe.universe.origin.pages,
            catalogs: [],
            logLevel: "info",
            locale: "en-GB",
            timeZone: "Europe/London",
            user: person,
            session: nth(
                opening.map(({ id }) => id),
                0,
            ),
        },
        // let the page use the camera its capability declares
        policy: Sandbox.policy({ camera: {} }),
        root: [200, "home"],
        unnamed: [200, "home"],
        strongest: ["/editor/groceries", "editor"],
        asked: ["/groceries", "home"],
        ambiguous: [
            "BAD_REQUEST",
            "VIEW_INVALID",
            "view 'editor' is invalid: served by installations 'drafts', 'notes'",
        ],
        unpresented: [
            "NOT_FOUND",
            "ROUTE_NOT_FOUND",
            `route of folder objects of '${spaceId}' not found`,
        ],
    });
});
test("mount a trusted app in Home's page, framing the rest", async () => {
    // install and grant the board, then sign in at Home
    const opened = await openHome();
    const { computer } = opened;
    const listener = computer.computer;
    const board = await installTasks(opened);
    const login = await computer.device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "tasks",
        path: "/board",
    });
    await launch(computer.device, login, address);
    const home = await TestHome.signIn(opened, await computer.world.universe.signIn(OWNER_EMAIL));

    // read Home's build and the board's session
    const { link } = ViewContext.parse(await contextOf(await home.fetch("/")));
    const session = await home.exchange("tasks", "/board");

    // ask the board's head for Home's build
    const tasksOrigin = await originOf(opened, "tasks");
    const json = { accept: "application/json", authorization: `Bearer ${session}` };
    const page = (from: string) =>
        listener.fetch(
            new Request(`${tasksOrigin}/board?${BUILD_PARAMETER}=${from}`, { headers: json }),
        );
    const served = async (module: string) => [
        (await home.fetch(module.replace(/[^/]+$/u, PackageModule.file(tasks.id)))).status,
        (await home.fetch(module)).status,
    ];

    // trust the board, then distrust it
    const installations = await computer.installations(opened.login, opened.spaceId);
    const trust = async (value: "trusted" | "untrusted") => {
        await installations.installation.update({
            scope: opened.spaceId,
            id: board.id,
            trust: value,
        });
    };
    const before = await page(link);
    await trust("trusted");
    const mounting = await page(link);
    const { script: module, context } = PageHead.parse(await mounting.json());
    const mounted = await served(module);
    const stale = await page(STALE_BUILD);
    const inline = await home.mount("tasks", "/board", link);
    const staleInline = await home.mount("tasks", "/board", STALE_BUILD);
    await trust("untrusted");
    const revoked = await page(link);

    // mount only a trusted app at Home's build
    expect({
        before: [before.status, (await Failure.read(before)).reason],
        mounted: [mounting.status, context?.view, CHUNK_PATH.test(module), ...mounted],
        stale: [stale.status, (await Failure.read(stale)).reason],
        inline: inline === "blocked" ? inline : [inline.context?.view, inline.script === module],
        staleInline,
        revoked: [revoked.status, (await Failure.read(revoked)).reason, ...(await served(module))],
    }).toEqual({
        before: [412, "MOUNT_BLOCKED"],
        mounted: [200, "board", true, 200, 200],
        stale: [412, "MOUNT_BLOCKED"],
        inline: ["board", true],
        staleInline: "blocked",
        revoked: [412, "MOUNT_BLOCKED", 404, 404],
    });
});

test("open a view of Home's space in a frame for its person", async () => {
    // install the board and sign in at Home
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const listener = computer.computer;
    const board = await installTasks(opened);
    const login = await computer.device.session(opened.login);
    const home = await TestHome.signIn(opened, await computer.world.universe.signIn(OWNER_EMAIL));

    // sign the board's frame in silently at Home
    const tasksOrigin = await originOf(opened, "tasks");
    const framing = `${tasksOrigin}/board?host=${encodeURIComponent(home.origin)}`;
    const asked = await listener.fetch(new Request(framing, { headers: FRAME }));
    const authorizing = new URL(header(asked, "location"));
    const silent = await listener.fetch(
        new Request(authorizing.href, { headers: { cookie: home.cookie, ...FRAME } }),
    );
    const callback = new URL(header(silent, "location"));
    const signed = await listener.fetch(
        new Request(callback.href, { headers: { cookie: firstCookie(asked), ...FRAME } }),
    );

    // launch the board, then frame it again
    const address = ViewAddress.of({
        space: opened.address,
        installation: "tasks",
        path: "/board",
    });
    await launch(computer.device, login, address);
    const frame = await home.frame("tasks", `/board?host=${encodeURIComponent(home.origin)}`);
    const granted = await login.granted(principal.installation.reference(spaceId, board.id));

    // load a missing route for Home and another space
    const missing = new URL(`${tasksOrigin}/board/nothing?host=${encodeURIComponent(home.origin)}`);
    const stranger = new URL(missing);
    stranger.searchParams.set("host", "http://elsewhere.space.localhost");
    const [same, foreign] = await Promise.all(
        [missing, stranger].map(async (url) => {
            const response = await listener.fetch(
                new Request(url.href, { headers: { cookie: frame.cookie, ...FRAME } }),
            );

            return [
                response.status,
                response.headers.get("content-security-policy"),
                await response.text(),
            ];
        }),
    );

    expect({
        asked: [asked.status, authorizing.origin, authorizing.pathname],
        authorizing: [...authorizing.searchParams.keys()].toSorted(),
        silent: [silent.status, callback.pathname, callback.searchParams.get("error")],
        signed: [signed.status, signed.headers.get("content-security-policy")],
        document: [frame.document.status, frame.document.headers.get("content-security-policy")],
        granted: granted?.permissions,
        same,
        foreign,
    }).toEqual({
        // send the signed-out frame to authorize at Home without a page
        asked: [302, home.origin, OriginPath.authorize],
        authorizing: [
            "client_id",
            "code_challenge",
            "code_challenge_method",
            "prompt",
            "redirect_uri",
            "resource",
            "response_type",
            "state",
        ],
        // return a code and sign the frame in
        silent: [303, OriginPath.callback, null],
        signed: [303, null],
        // framed by Home as host
        document: [200, `frame-ancestors 'self' ${home.origin}`],
        // grant the board's space reach
        granted: [
            { permission: { packageId: tasks.id, type: "task", name: "read" }, scope: spaceId },
            { permission: { packageId: tasks.id, type: "task", name: "manage" }, scope: spaceId },
            { permission: principal.space.permission("members"), scope: spaceId },
        ],
        // post the failure to Home only
        same: [
            404,
            `frame-ancestors 'self' ${home.origin}`,
            refusalPage(home.origin, {
                code: "NOT_FOUND",
                reason: "ROUTE_NOT_FOUND",
                domain: "@destack/machine",
                message: "route of '/nothing' not found",
            }),
        ],
        foreign: [404, "frame-ancestors 'self'", ""],
    });
});
test("return Home's refusal to a frame's sign-in", async () => {
    // install the board, consent to it, and sign in at Home
    const opened = await openHome();
    const { computer } = opened;
    const listener = computer.computer;
    await installTasks(opened);
    const login = await computer.device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "tasks",
        path: "/board",
    });
    await launch(computer.device, login, address);
    const home = await TestHome.signIn(opened, await computer.world.universe.signIn(OWNER_EMAIL));

    // frame the board, asking Home for a permission its package does not declare
    const tasksOrigin = await originOf(opened, "tasks");
    const framing = `${tasksOrigin}/board?host=${encodeURIComponent(home.origin)}`;
    const asked = await listener.fetch(new Request(framing, { headers: FRAME }));
    const authorizing = new URL(header(asked, "location"));
    authorizing.searchParams.set("package", tasks.id);
    authorizing.searchParams.set("type", "task");
    authorizing.searchParams.set("name", "nothing");
    const silent = await listener.fetch(
        new Request(authorizing.href, { headers: { cookie: home.cookie, ...FRAME } }),
    );

    // follow the answer to the board's callback
    const callback = new URL(header(silent, "location"));
    const refused = await listener.fetch(
        new Request(callback.href, { headers: { cookie: firstCookie(asked), ...FRAME } }),
    );

    expect({
        silent: [silent.status, callback.pathname, callback.searchParams.get("error")],
        reason: callback.searchParams.get("error_description"),
        refused: [refused.status, await refused.text()],
    }).toEqual({
        // return the refusal's reason alone to the board's callback
        silent: [303, OriginPath.callback, "access_denied"],
        reason: "PERMISSION_DENIED",
        // refuse the frame's sign-in, posting the refusal to Home
        refused: [
            403,
            refusalPage(home.origin, {
                code: "FORBIDDEN",
                reason: "SIGN_IN_DENIED",
                domain: "@destack/machine",
                message: "sign-in is forbidden: Home refused 'PERMISSION_DENIED'",
            }),
        ],
    });
});

test("describe the pages a person's device stores", async () => {
    // install a trusted and an untrusted app, then sign in at Home
    const opened = await openHome();
    const { computer } = opened;
    const board = await installTasks(opened);
    const notes = await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const installations = await computer.installations(opened.login, opened.spaceId);
    await installations.installation.update({
        scope: opened.spaceId,
        id: board.id,
        trust: "trusted",
    });
    const home = await TestHome.signIn(opened, await computer.world.universe.signIn(OWNER_EMAIL));

    // describe the pages of Home, and load every file
    const document = await home.fetch("/");
    const firstPage = await home.fetch(OriginPath.page);
    const firstTag = header(firstPage, "etag");
    const text = await firstPage.text();
    const set = OfflinePageSet.parse(JSON.parse(text));

    // verify 304 on repeat request with same ETag, then 200 after a new app enters the set
    const unchanged = await home.send(
        new Request(`${home.origin}${OriginPath.page}`, {
            headers: { "if-none-match": firstTag },
        }),
    );
    await installations.installation.update({
        scope: opened.spaceId,
        id: notes.id,
        trust: "trusted",
    });
    const updated = await home.send(
        new Request(`${home.origin}${OriginPath.page}`, {
            headers: { "if-none-match": firstTag },
        }),
    );
    const updatedTag = header(updated, "etag");
    await installations.installation.update({
        scope: opened.spaceId,
        id: notes.id,
        trust: "untrusted",
    });
    const files = await Promise.all(
        set.pages.flatMap((page) =>
            page.files.map(async (file) => {
                const response = await home.send(new Request(file));
                const caching = FileResponse.caching(response.headers);
                const code = file.endsWith(".js") ? await response.text() : "";

                // read the modules the file imports
                const { imports } = new Bun.Transpiler({ loader: "js" }).scan(code);
                const imported = imports
                    .filter(({ path }) => path.startsWith("."))
                    .map(({ path }) => new URL(path, file).href);

                return { answer: `${response.status} ${caching}`, imported };
            }),
        ),
    );
    const stored = new Set(set.pages.flatMap((page) => page.files));
    const imported = files.flatMap((file) => file.imported);

    // expect the document's own context, the board's mount and no credential
    const [shell, tasksPage] = set.pages;
    const documents = Object.values(shell?.views ?? {}).filter(({ mode }) => mode === "document");
    const mounted = await home.mount("tasks", "/board", documents[0]?.head.context?.link ?? "");
    const anonymous = await computer.computer.fetch(
        new Request(`${home.origin}${OriginPath.page}`),
    );
    expect({
        user: set.user.id,
        isPolicySame:
            set.headers["content-security-policy"] === header(document, "content-security-policy"),
        installations: set.pages.map(({ installation }) => installation),
        documents: documents.map(({ head }) => head.context),
        board: tasksPage?.views["board"]?.head,
        files: [...new Set(files.map(({ answer }) => answer))],
        missing: imported.filter((file) => !stored.has(file)),
        hasToken: text.includes("access_token") || text.includes("eyJ"),
        anonymous: [anonymous.status, (await Failure.read(anonymous)).reason],
        conditional: [unchanged.status, updated.status, updatedTag !== firstTag],
    }).toEqual({
        user: computer.world.owner.id,
        isPolicySame: true,
        installations: ["home", "tasks"],
        documents: [ViewContext.parse(await contextOf(document))],
        board: mounted,
        files: ["200 immutable"],
        missing: [],
        hasToken: false,
        anonymous: [403, "PERSON_DENIED"],
        conditional: [304, 200, true],
    });
});

test("describe the apps a person may open", async () => {
    // install a trusted app in the home of the owner
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { id } = await installTasks(opened);
    const { installation } = await computer.installations(opened.login, spaceId);
    await installation.update({ scope: spaceId, id, trust: "trusted" });

    // read the pages as the owner and as a guest
    const { universe } = computer.world;
    const read = async (email: string) => {
        const home = await TestHome.signIn(opened, await universe.signIn(email));
        const response = await home.fetch(OriginPath.page);

        return OfflinePageSet.parse(await response.json()).pages.map((page) => page.installation);
    };
    expect([await read(OWNER_EMAIL), await read("guest@example.test")]).toEqual([
        ["home", "tasks"],
        ["home"],
    ]);
});

test("serve a mounting page the view's context and module", async () => {
    // install and trust notes, then exchange Home's session for it
    const opened = await openHome();
    const { computer } = opened;
    const listener = computer.computer;
    const installed = await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const login = await computer.device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        path: "/",
    });
    await launch(computer.device, login, address);
    const installations = await computer.installations(opened.login, opened.spaceId);
    await installations.installation.update({
        scope: opened.spaceId,
        id: installed.id,
        trust: "trusted",
    });
    const home = await TestHome.signIn(opened, await computer.world.universe.signIn(OWNER_EMAIL));
    const { link } = ViewContext.parse(await contextOf(await home.fetch("/")));
    const session = await home.exchange("notes");

    // read the view's entry from its document under the bearer, then ask the document as JSON
    const origin = await originOf(opened, "notes");
    const bearer = { authorization: `Bearer ${session}` };
    const document = await (
        await listener.fetch(new Request(`${origin}/`, { headers: bearer }))
    ).text();
    const entry = nth(
        present(/<script type="module" src="([^"]+)"/u.exec(document), "the entry"),
        1,
    );
    const authorized = { ...bearer, accept: "application/json" };
    const described = await listener.fetch(
        new Request(`${origin}/?${BUILD_PARAMETER}=${link}`, { headers: authorized }),
    );
    const { context, script: module, stylesheets } = PageHead.parse(await described.json());
    const loaded = await listener.fetch(new Request(`${origin}${module}`, { headers: authorized }));

    // expect the home view from chunks
    expect({
        described: described.status,
        view: context?.view,
        user: context?.user.id,
        chunks: [entry, module].map((path) => CHUNK_PATH.test(path)),
        loaded: [loaded.status, await loaded.text()],
        stylesheets,
    }).toEqual({
        described: 200,
        view: "home",
        user: computer.world.owner.id,
        chunks: [true, true],
        loaded: [200, ""],
        stylesheets: [],
    });
});
/** Encode a package's German catalog of one greeting message. */
function catalog(packageId: string, message: string): Uint8Array<ArrayBuffer> {
    const written = { package: packageId, locale: "de", messages: { greeting: message } };

    return new TextEncoder().encode(JSON.stringify(written));
}

/** A catalog as the origin serves it: its package, language and messages. */
const ServedCatalog = schema.looseObject({
    package: schema.string(),
    locale: schema.string(),
    messages: schema.record(schema.string(), schema.string()),
});

test("serve a view's modules and assets", async () => {
    // publish a widget library with its German catalog and a font
    const { crypto, compression } = testHost();
    const widgets = await TestViewBuild.of(
        WIDGETS,
        {},
        {
            files: new Map([
                ["locale/de.json", catalog(WIDGETS.id, "Schließen")],
                ["browser/index.js", new TextEncoder().encode("export const close = () => {};\n")],
                ["browser/asset/type.woff2", new TextEncoder().encode("type")],
            ]),
        },
        crypto,
    );

    // install a greeting importing the widget library, with a hashed chunk and its German catalog
    const modules: [string, string][] = [
        ["browser/greeting.js", 'import "./device.js";\n'],
        [
            "browser/device.js",
            'import { close } from "@example/widgets";\nimport "./chunk/shared.js";\nglobalThis.close = close;\n',
        ],
        ["browser/chunk/shared.js", "export const shared = 1;\n"],
        ["browser/chunk/shared-Bq3x9Zk1.js", "export {};"],
    ];
    const greeting = await TestViewBuild.of(
        GREETING,
        {
            greeting: {
                entrypoint: "browser/greeting.js",
                stylesheets: [],
                sandbox: {},
                routes: [],
                panels: [],
                actions: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [],
                render: { mode: "client", module: "browser/greeting-module.js" },
            },
        },
        {
            files: new Map([
                ...modules.map(([path, code]): [string, Uint8Array<ArrayBuffer>] => [
                    path,
                    new TextEncoder().encode(code),
                ]),
                ["locale/de.json", catalog(GREETING.id, "Willkommen zurück")],
            ]),
            dependencies: [widgets],
        },
        crypto,
    );
    const opened = await openHome();
    const { world } = opened.computer;
    await opened.cloud.publish(await world.distribution.image(widgets), world.owner);
    await install(opened, greeting, "greeting", [widgets]);

    // install a later version of the library beside it
    const later = await TestViewBuild.of(
        PackageVersion.parse({ ...WIDGETS, version: "2026.10.0" }),
        {},
        { files: new Map([["locale/de.json", catalog(WIDGETS.id, "Beenden")]]) },
        crypto,
    );
    await install(opened, later, "widgets", []);

    // install a board beside it, whose objects the greeting may show
    const board = await TestViewBuild.of(
        BOARD,
        {},
        { files: new Map([["locale/de.json", catalog(BOARD.id, "Meine Aufgaben")]]) },
        crypto,
    );
    await install(opened, board, "board", []);

    // open the greeting view and read its own, the library's and the board's German catalogs
    const page = await openPage(
        opened,
        ViewAddress.of({
            space: opened.address,
            installation: "greeting",
            path: "/greeting",
        }),
    );
    const address = new URL(header(page.exchanged, "location"), page.launched.url).href;
    const served = await Promise.all(
        ["/locale/de.json", `/locale/${WIDGETS.id}/de.json`, `/locale/${BOARD.id}/de.json`].map(
            async (path) => {
                const response = await page.fetch(new Request(new URL(path, address).href));
                const read = ServedCatalog.parse(await response.json());

                return [read.package, read.messages["greeting"]];
            },
        ),
    );

    // read the same German catalogs together
    const together = new URL("/.destack/catalog", address);
    for (const path of [
        "locale/de.json",
        `locale/${WIDGETS.id}/de.json`,
        `locale/${BOARD.id}/de.json`,
        `locale/${WIDGETS.id}/fr.json`,
    ]) {
        together.searchParams.append("path", path);
    }
    const combined = await page.fetch(new Request(together.href));
    const catalogs = ServedCatalog.array().parse(await combined.json());
    expect(catalogs.map((each) => [each.package, each.messages["greeting"]])).toEqual(served);

    // read them again at the address with their digest
    const digest = header(combined, "etag").replaceAll(/"|-gzip/gu, "");
    together.searchParams.append("v", digest);
    const addressed = await page.fetch(new Request(together.href));
    await addressed.body?.cancel();
    expect([combined, addressed].map((each) => header(each, "cache-control"))).toEqual([
        "max-age=0, stale-if-error=31536000",
        "public, max-age=31536000, immutable",
    ]);

    // read the French catalogs neither package has
    const missing = await Promise.all(
        ["/locale/fr.json", `/locale/${WIDGETS.id}/fr.json`].map(async (path) => {
            const response = await page.fetch(new Request(new URL(path, address).href));
            await response.body?.cancel();

            return response.status;
        }),
    );

    // read the library's font below the asset path, cached for good under its name
    const font = await page.fetch(new Request(new URL("/.destack/asset/type.woff2", address).href));

    // refuse the release's raw entry and hashed chunk
    const raw = async (path: string) => {
        const response = await page.fetch(new Request(new URL(path, address).href));
        await response.body?.cancel();

        return [response.status, response.headers.get("cache-control")];
    };
    const entry = await raw("/browser/greeting.js");
    const chunk = await raw("/browser/chunk/shared-Bq3x9Zk1.js");

    // read the entry and preloads
    const document = await (await page.fetch(new Request(address))).text();
    const located = nth(
        present(/<script type="module" src="([^"]+)"/u.exec(document), "the entry"),
        1,
    );
    const preloads = [
        ...document.matchAll(/<link rel="modulepreload" href="([^"]+)" fetchpriority="low">/gu),
    ].map((match) => nth(match, 1));

    // read the entry, files it lacks and the service worker
    const read = async (path: string) => {
        const response = await page.fetch(new Request(new URL(path, address).href));

        return [response.status, response.headers.get("cache-control"), await response.text()];
    };
    const script = await read(located);
    const map = await read(`${located}.map`);
    const absent = await read(`${OriginPath.chunk}/${"0".repeat(64)}.js`);
    const lost = await read(located.replace(/\.[0-9a-f]{64}\//u, `.${"0".repeat(64)}/`));
    const service = await read(OriginPath.service);

    // read the entry in each encoding
    const url = new URL(located, address).href;
    const coded = async (encoding: string | undefined) => {
        const headers = encoding === undefined ? {} : { "accept-encoding": encoding };
        const response = await page.fetch(new Request(url, { headers }));
        const coding = response.headers.get("content-encoding");
        const body = present(response.body, "the entry's body");
        const decoded =
            coding === "gzip" ? Pipe.through(body, compression.decompress("gzip")) : body;

        return {
            coding,
            vary: response.headers.get("vary"),
            etag: response.headers.get("etag"),
            text: await new Response(decoded).text(),
        };
    };
    const gzipped = await coded("br, gzip");
    const refused = await coded("gzip;q=0");
    const plain = await coded(undefined);

    // revalidate the entry by its tag
    const tag = present(plain.etag, "the entry's tag");
    const revalidated = await page.fetch(new Request(url, { headers: { "if-none-match": tag } }));
    await revalidated.body?.cancel();

    // expect chunks only
    expect({
        served,
        missing,
        font: [font.status, font.headers.get("cache-control"), await font.text()],
        entry,
        chunk,
        isMapped: document.includes("importmap"),
        chunks: [located, ...preloads].map((path) => CHUNK_PATH.test(path)),
        script,
        map: map.slice(0, 2),
        absent: absent.slice(0, 2),
        lost: lost.slice(0, 2),
        service: service.slice(0, 2),
        codings: [gzipped.coding, refused.coding, plain.coding],
        varies: [gzipped.vary, plain.vary],
        isTagged:
            gzipped.etag === `${plain.etag?.slice(0, -1)}-gzip"` && refused.etag === plain.etag,
        texts: [gzipped.text, refused.text],
        revalidated: revalidated.status,
    }).toEqual({
        served: [
            [GREETING.id, "Willkommen zurück"],
            [WIDGETS.id, "Schließen"],
            [BOARD.id, "Meine Aufgaben"],
        ],
        missing: [404, 404],
        font: [200, "public, max-age=31536000, immutable", "type"],
        entry: [404, "no-store"],
        chunk: [404, "no-store"],
        isMapped: false,
        chunks: [true],
        script: [200, "public, max-age=31536000, immutable", "globalThis.close=()=>{};"],
        map: [404, "no-store"],
        absent: [404, "no-store"],
        lost: [404, "no-store"],
        service: [200, "max-age=0, stale-if-error=31536000"],
        codings: ["gzip", null, null],
        varies: ["accept-encoding", "accept-encoding"],
        isTagged: true,
        texts: [plain.text, plain.text],
        revalidated: 304,
    });
});
test("sign a visitor in to a checkout's view", async () => {
    // install a greeting open to anyone
    const { crypto } = testHost();
    const greeting = await TestViewBuild.of(
        GREETING,
        {
            greeting: {
                entrypoint: "browser/greeting.js",
                stylesheets: ["browser/greeting.css"],
                sandbox: {},
                routes: [],
                panels: [],
                actions: [],
                opens: [],
                categories: ["main"],
                audience: "anyone" as const,
                packages: [],
                render: { mode: "client", module: "browser/greeting-module.js" },
            },
        },
        {
            files: new Map([["browser/greeting.css", new TextEncoder().encode(".greeting {}\n")]]),
        },
        crypto,
    );
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { id } = await install(opened, greeting, "greeting");
    const { origin, fetch } = await openPage(
        opened,
        ViewAddress.of({ space: opened.address, installation: "greeting", path: "/" }),
    );
    const load = async () => {
        const headers = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };
        const answer = await computer.computer.fetch(new Request(`${origin}/`, { headers }));

        return answer.status;
    };
    const released = await load();

    // run it from a checkout
    const { database, machine } = await computer.computer.machine.space(spaceId);
    const { table } = installationObject.installation;
    const checkout = Identifier.create("checkout", machine.environment);
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(table)
                .set({ source: { kind: "checkout", machine: machine.id, checkout } })
                .where(eq(table.id, id)),
    );
    expect({ released, checkout: await load() }).toEqual({ released: 200, checkout: 303 });

    // link the live module over the stylesheets of the last build
    const page = await (await fetch(new Request(`${origin}/`))).text();
    const linked = [
        ...page.matchAll(
            /<(?:script type="module" src|link rel="stylesheet"[^>]* href)="([^"]+)"/gu,
        ),
    ];
    expect(linked.map((match) => match[1]?.replaceAll(/[0-9a-f]{64}/gu, "<digest>"))).toEqual([
        "/.destack/bundle.<digest>.<digest>/asset/<digest>/browser/greeting.css",
        "/.destack/development/@id/virtual:@destack/view/view/greeting",
    ]);
});

test("serve development scenario pages", async () => {
    // install a development build with a scenario page and a build without one
    const { crypto } = testHost();
    const greeting = await TestViewBuild.of(
        GREETING,
        {
            greeting: {
                entrypoint: "browser/greeting.js",
                stylesheets: [],
                sandbox: {},
                routes: [],
                panels: [],
                actions: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [],
                render: { mode: "client", module: "browser/greeting-module.js" },
            },
        },
        {
            files: new Map([["browser/scenario.css", new TextEncoder().encode(".scenario {}\n")]]),
            scenario: {
                entrypoint: "browser/scenario.js",
                stylesheets: ["browser/scenario.css"],
                fixtures: [],
            },
        },
        crypto,
    );
    const opened = await openHome();
    await install(opened, greeting, "greeting");
    await install(opened, await notesBuild(crypto), "notes");

    // open the scenario page at each installation's origin, hosted by an origin of the space or one elsewhere
    const query = new URLSearchParams({ module: "src/greeting.scenario.tsx", name: "hello" });
    const scenarioOf = async (
        installation: string,
        path: string,
        host?: (origin: string) => string,
    ) => {
        const page = await openPage(
            opened,
            ViewAddress.of({ space: opened.address, installation, path }),
        );

        const hosted = new URLSearchParams(query);
        if (host !== undefined) {
            hosted.set("host", host(page.origin));
        }

        return await page.fetch(
            new Request(`${page.origin}${OriginPath.scenario}?${hosted.toString()}`),
        );
    };
    const served = await scenarioOf("greeting", "/greeting");
    const besideNotes = await scenarioOf("greeting", "/greeting", (origin) =>
        origin.replace("//greeting--", "//notes--"),
    );
    const elsewhere = await scenarioOf("greeting", "/greeting", () => "http://evil.example");
    const text = await served.clone().text();
    const context = schema.looseObject({ view: schema.string() }).parse(await contextOf(served));
    const loaded = [...text.matchAll(/(?:src|href)="([^"]+)"/gu)].map((match) => match[1]);
    const refused = await scenarioOf("notes", "/");

    // load the page's module and styles in its context, and refuse a build without one
    expect({
        served: [served.status, context.view],
        framed: [served, besideNotes, elsewhere].map((page) =>
            page.headers
                .get("content-security-policy")
                ?.replace(/\/\/[^ ]*notes[^ ]*/u, "//<notes>"),
        ),
        loaded: [
            loaded[0]?.startsWith("data:image/svg+xml,"),
            loaded[1] !== undefined &&
                /^\/\.destack\/bundle\.[0-9a-f]{64}\.[0-9a-f]{64}\/asset\/[0-9a-f]{64}\/browser\/scenario\.css$/u.test(
                    loaded[1],
                ),
            loaded[2] !== undefined && CHUNK_PATH.test(loaded[2]),
        ],
        refused: await summary(refused),
    }).toEqual({
        served: [200, SCENARIO_VIEW],
        framed: [
            "frame-ancestors 'self'",
            "frame-ancestors 'self' http://<notes>",
            "frame-ancestors 'self'",
        ],
        loaded: [true, true, true],
        refused: answered(
            "NOT_FOUND",
            "VIEW_NOT_FOUND",
            404,
            "scenario page of 'notes' not found: it runs no development build",
        ),
    });
});

/** Write the page that posts a failure to its host. */
function refusalPage(host: string, failure: Failure): string {
    const message = JSON.stringify({ destack: "frame.fail", failure });

    return `<!doctype html><script>parent.postMessage(${message}, ${JSON.stringify(host)});</script>`;
}
