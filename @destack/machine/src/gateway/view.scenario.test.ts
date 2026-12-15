import * as accountObject from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { Pipe } from "@destack/environment";
import { testHost } from "@destack/test/host";
import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { OriginPath, PackageModule, Sandbox } from "@destack/package";
import { ObjectCollection } from "@destack/object/client";
import { ObjectReference, Scope } from "@destack/sync";
import { nth, present, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";
import { expect, refusal, test } from "@destack/test";
import {
    BUILD_PARAMETER,
    SCENARIO_VIEW,
    Opened,
    OpenPath,
    ViewAddress,
    ViewContext,
} from "@destack/view/declare";
import { SESSION_COOKIE } from "./origin.ts";
import { TestViewBuild } from "./test/view.ts";
import {
    GREETING,
    WIDGETS,
    notes,
    note,
    openingNotesPackage,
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
    MODULE_PREFIX,
    CHUNK_PATH,
} from "./test/origin.ts";

/** A build digest no page of the space runs, as a page from before an update names. */
const STALE_BUILD = "0".repeat(64);

/** How often to look for a notarization in the machine's directory, in simulated milliseconds. */
const NOTARIZED_POLL = 50;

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
    const login = await device.session(opened.login);

    // choose the owner's language and time zone, which the page renders in
    const accounts = owner.client(accountPackage);
    const profile = await accounts.user.get({ id: owner.id });
    await accounts.user.update({
        id: owner.id,
        revision: profile.revision,
        timeZone: "Europe/London",
        locale: "en-GB",
    });

    // wait until the space's replica of the profile has them, as the page reads it there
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
        view: "home",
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

    // open the origin's root, which serves the main view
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

    // open the note at a path no view names, which the main view serves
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
        { permission: setting.permission("read"), scope: owner.id },
        { permission: setting.permission("read"), scope: spaceId },
    ];
    expect({
        granted: { ...granted, id: "grant" },
        url: launched.url.replace(/token=[^&]+/u, "token=…"),
        target: launched.target,
        exchanged: [exchanged.status, header(exchanged, "location"), cookie.split("=")[0]],
        cookie: exchanged.headers.getSetCookie(),
        document: document.status,
        context,
        policy,
        root: [root.status, Launched.parse(await contextOf(root)).view],
        unnamed: [unnamed.status, Launched.parse(await contextOf(unnamed)).view],
        strongest,
        asked,
        ambiguous,
        unpresented,
    }).toEqual({
        granted: { id: "grant", scope: owner.id, permissions },
        url: `http://${notesLabel(opened.address)}.space.localhost:${port}/home?token=…`,
        target: installation.id,
        exchanged: [303, "/home", SESSION_COOKIE],
        cookie: [
            expect.stringMatching(
                /^destack-session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1209600$/u,
            ),
            "destack-session.1=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
        ],
        document: 200,
        context: {
            installation: installation.id,
            space: spaceId,
            account: owner.account,
            address: `@${owner.handle}`,
            home: owner.home,
            view: "home",
            build: image,
            base: "",
            universe: computer.world.universe.origin,
            catalogs: [],
            locale: "en-GB",
            timeZone: "Europe/London",
            user: person,
        },
        // let the page use the camera its capability declares
        policy: Sandbox.policy({ "clipboard-write": {}, camera: {} }),
        root: [200, "home"],
        unnamed: [200, "home"],
        strongest: ["/editor/groceries", "editor"],
        asked: ["/home/groceries", "home"],
        ambiguous: [
            "BAD_REQUEST",
            "VIEW_INVALID",
            "view 'editor' is invalid: served by installations 'drafts', 'notes'",
        ],
        unpresented: [
            "NOT_FOUND",
            "SCREEN_NOT_FOUND",
            `screen of folder objects of '${spaceId}' not found`,
        ],
    });
});
test("mount a notarized release in the page, framing the rest", async () => {
    // install notes and the tasks board, open notes, and let its person open the board
    const opened = await openHome();
    const { computer } = opened;
    const { crypto } = computer.environment;
    const { environment } = computer.device;
    await install(opened, await notesBuild(crypto, notes, openingNotesPackage), "notes");
    await installTasks(opened);
    const page = await openPage(
        opened,
        ViewAddress.of({ space: opened.address, installation: "notes", view: "home", path: "/" }),
    );
    const address = ViewAddress.of({
        space: opened.address,
        installation: "tasks",
        view: "board",
        path: "/",
    });
    const launched = await launch(computer.device, page.session, address);

    // read the board's own module under its session, as a mounting page asks
    const listener = computer.computer;
    const json = { origin: page.origin, accept: "application/json" };
    const exchanged = await listener.fetch(new Request(launched.url, { headers: json }));
    const { session } = schema.object({ session: schema.string() }).parse(await exchanged.json());
    const bearer = { ...json, authorization: `Bearer ${session}` };
    const board = new URL(launched.url);
    const described = await listener.fetch(
        new Request(`${board.origin}${board.pathname}`, { headers: bearer }),
    );
    const { module } = schema
        .object({ module: schema.string() })
        .loose()
        .parse(await described.json());

    // open the board from the page's build, and read its package module and own module there
    const loaded = ViewContext.parse(
        await contextOf(await page.fetch(new Request(`${page.origin}/`))),
    );
    const opening = (build: string) =>
        page.fetch(
            new Request(`${page.origin}${OpenPath.of(address)}&${BUILD_PARAMETER}=${build}`, {
                headers: { accept: "application/json" },
            }),
        );
    const open = async () => {
        const decided = await opening(loaded.build);
        const packaged = await page.fetch(
            new Request(`${page.origin}${OriginPath.chunk}/${PackageModule.file(tasks.id)}`),
        );
        const entered = await page.fetch(new Request(`${page.origin}${module}`));

        return [Opened.parse(await decided.json()).isolation, packaged.status, entered.status];
    };
    const before = await open();

    // notarize the board's release as the operator, until the machine's directory has it
    const source = { kind: "release", version: tasks.version } as const;
    const selected = await computer.machine.cache.select(tasks.id, source);
    const release = present(selected.version, "the board's release");
    const operator = await computer.world.universe.operator();
    const accounts = ObjectCollection.http(
        accountPackage,
        operator.endpoint(accountPackage),
        environment,
    );
    const notarized = await accounts.notarization.create({ release });
    const settled = async (isNotarized: boolean) => {
        while ((await computer.machine.directory.isNotarized(release)) !== isNotarized) {
            await computer.world.simulation.wait(environment.clock.sleep(NOTARIZED_POLL));
        }
    };
    await settled(true);
    const mounted = await open();
    const stale = Opened.parse(await (await opening(STALE_BUILD)).json()).isolation;

    // delete the notarization again, until the machine's directory drops it
    await accounts.notarization.delete({ id: notarized.id });
    await settled(false);
    const revoked = await open();

    // frame the release and hide its files unless notarized, else mount it and serve its files,
    //  framing it for a page that runs another build
    expect({ before, mounted, stale, revoked }).toEqual({
        before: ["frame", 404, 404],
        mounted: ["mount", 200, 200],
        stale: "frame",
        revoked: ["frame", 404, 404],
    });
});

test("launch a view of the page's space for its person", async () => {
    // install notes and the tasks board
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const listener = computer.computer;
    const { crypto } = computer.environment;
    await install(opened, await notesBuild(crypto, notes, openingNotesPackage), "notes");
    const board = await installTasks(opened);
    const page = await openPage(
        opened,
        ViewAddress.of({ space: opened.address, installation: "notes", view: "home", path: "/" }),
    );

    // open the board in a frame through notes, refused until its person consents to the board
    const framed = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" };
    const address = ViewAddress.of({
        space: opened.address,
        installation: "tasks",
        view: "board",
        path: "/",
    });
    const refused = await page.fetch(
        new Request(`${page.origin}${OpenPath.of(address)}`, {
            headers: { accept: "application/json" },
        }),
    );
    await launch(computer.device, page.session, address);
    const launched = await page.fetch(
        new Request(`${page.origin}${OpenPath.of(address)}`, { headers: framed }),
    );
    const location = new URL(header(launched, "location"));

    // open it through a call, as the page's frame does
    const called = await page.fetch(
        new Request(`${page.origin}${OpenPath.of(address)}`, {
            headers: { accept: "application/json" },
        }),
    );
    const answer = Opened.parse(await called.json());
    const located = new URL(answer.location);

    // exchange the launch for a cookie, then load the board
    const [label] = location.hostname.split(".");
    const local = `http://${label}.space.localhost:${new URL(page.origin).port}`;
    const exchanged = await listener.fetch(
        new Request(`${local}${location.pathname}${location.search}`, { headers: framed }),
    );
    const cookie = nth(header(exchanged, "set-cookie").split(";"), 0);
    const loaded = new URL(header(exchanged, "location"), local);
    const document = await listener.fetch(
        new Request(loaded.href, { headers: { cookie, ...framed } }),
    );
    const granted = await page.session.granted(principal.installation.reference(spaceId, board.id));

    // load a missing screen, framed by notes and by another space
    const missing = new URL(`${loaded.pathname}/nothing${loaded.search}`, local);
    const stranger = new URL(missing);
    stranger.searchParams.set("host", "http://elsewhere.space.localhost");
    const [same, foreign] = await Promise.all(
        [missing, stranger].map(async (url) => {
            const response = await listener.fetch(
                new Request(url.href, { headers: { cookie, ...framed } }),
            );

            return [
                response.status,
                response.headers.get("content-security-policy"),
                await response.text(),
            ];
        }),
    );

    expect({
        refused: [refused.status, (await Failure.read(refused)).reason],
        launched: [
            launched.status,
            location.pathname,
            [...location.searchParams.keys()],
            location.searchParams.get("host"),
        ],
        called: [
            called.status,
            located.origin,
            located.pathname,
            [...located.searchParams.keys()],
            answer.isolation,
        ],
        exchanged: [exchanged.status, loaded.pathname, [...loaded.searchParams.keys()]],
        document: [document.status, document.headers.get("content-security-policy")],
        granted: granted?.permissions,
        same,
        foreign,
    }).toEqual({
        // refuse the board before its person consents, then launch it for them
        refused: [403, "VIEW_GRANT_DENIED"],
        launched: [303, "/board", ["host", "token"], page.origin],
        called: [200, location.origin, "/board", ["host", "token"], "frame"],
        exchanged: [303, "/board", ["host"]],
        // framed by notes as host
        document: [200, `frame-ancestors 'self' ${page.origin}`],
        // grant the board's space reach
        granted: [
            { permission: { packageId: tasks.id, type: "task", name: "read" }, scope: spaceId },
            { permission: { packageId: tasks.id, type: "task", name: "manage" }, scope: spaceId },
        ],
        // post the failure to notes, and nothing to another space
        same: [404, `frame-ancestors 'self' ${page.origin}`, refusalPage(page.origin)],
        foreign: [404, "frame-ancestors 'self'", ""],
    });
});
test("serve a mounting page the view's context and module", async () => {
    // launch notes for Home, which asks for the session as JSON
    const opened = await openHome();
    const { computer } = opened;
    const listener = computer.computer;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const login = await computer.device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        view: "home",
        path: "/",
    });
    const launched = await launch(computer.device, login, address);
    const { origin } = new URL(launched.url);
    const host = "https://home.example";
    const json = { origin: host, accept: "application/json" };
    const exchanged = await listener.fetch(new Request(launched.url, { headers: json }));
    const { session } = schema.object({ session: schema.string() }).parse(await exchanged.json());

    // read the view's entry from its document under the bearer, then ask the document as JSON
    const bearer = { origin: host, authorization: `Bearer ${session}` };
    const document = await (
        await listener.fetch(new Request(`${origin}/`, { headers: bearer }))
    ).text();
    const entry = nth(
        present(/<script type="module" src="([^"]+)"/u.exec(document), "the entry"),
        1,
    );
    const authorized = { ...json, authorization: `Bearer ${session}` };
    const described = await listener.fetch(new Request(`${origin}/`, { headers: authorized }));
    const { context, module, stylesheets } = schema
        .object({
            context: ViewContext,
            module: schema.string(),
            stylesheets: schema.array(schema.string()),
        })
        .parse(await described.json());
    const loaded = await listener.fetch(new Request(`${origin}${module}`, { headers: authorized }));

    // expect the home view from chunks
    expect({
        described: described.status,
        view: context.view,
        user: context.user.id,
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
                screens: [],
                panels: [],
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

    // open the greeting view and read its own and the library's German catalogs at its origin
    const page = await openPage(
        opened,
        ViewAddress.of({
            space: opened.address,
            installation: "greeting",
            view: "greeting",
            path: "/",
        }),
    );
    const address = new URL(header(page.exchanged, "location"), page.launched.url).href;
    const served = await Promise.all(
        ["/locale/de.json", `/locale/${WIDGETS.id}/de.json`].map(async (path) => {
            const response = await page.fetch(new Request(new URL(path, address).href));
            const read = ServedCatalog.parse(await response.json());

            return [read.package, read.messages["greeting"]];
        }),
    );

    // read the French catalogs neither package has, which the view's loader takes as none
    const missing = await Promise.all(
        ["/locale/fr.json", `/locale/${WIDGETS.id}/fr.json`].map(async (path) => {
            const response = await page.fetch(new Request(new URL(path, address).href));
            await response.body?.cancel();

            return response.status;
        }),
    );

    // read the library's font below the asset path, cached for good under its name
    const font = await page.fetch(new Request(new URL("/.destack/asset/type.woff2", address).href));

    // read the release's raw entry and hashed chunk, which it does not serve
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
    const preloads = [...document.matchAll(/<link rel="modulepreload" href="([^"]+)">/gu)].map(
        (match) => nth(match, 1),
    );

    // read the entry, its map and a missing chunk
    const read = async (path: string) => {
        const response = await page.fetch(new Request(new URL(path, address).href));

        return [response.status, response.headers.get("cache-control"), await response.text()];
    };
    const script = await read(located);
    const map = await read(`${located}.map`);
    const absent = await read(`${OriginPath.chunk}/${"0".repeat(64)}.js`);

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
        absent: absent[0],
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
        ],
        missing: [404, 404],
        font: [200, "public, max-age=31536000, immutable", "type"],
        entry: [404, null],
        chunk: [404, null],
        isMapped: false,
        chunks: [true],
        script: [
            200,
            "public, max-age=31536000, immutable",
            "globalThis.close=()=>{};\n//# sourceMappingURL=5de7a7474ca07b3d5da02ae559a508a8c45c85ed55f29a93724dbbbf8fee277e.js.map\n",
        ],
        map: [200, "public, max-age=31536000, immutable"],
        absent: 404,
        codings: ["gzip", null, null],
        varies: ["accept-encoding", "accept-encoding"],
        isTagged: true,
        texts: [plain.text, plain.text],
        revalidated: 304,
    });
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
                screens: [],
                panels: [],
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
        view: string,
        host?: (origin: string) => string,
    ) => {
        const page = await openPage(
            opened,
            ViewAddress.of({ space: opened.address, installation, view, path: "/" }),
        );

        const hosted = new URLSearchParams(query);
        if (host !== undefined) {
            hosted.set("host", host(page.origin));
        }

        return await page.fetch(
            new Request(`${page.origin}${OriginPath.scenario}?${hosted.toString()}`),
        );
    };
    const served = await scenarioOf("greeting", "greeting");
    const besideNotes = await scenarioOf("greeting", "greeting", (origin) =>
        origin.replace("//greeting--", "//notes--"),
    );
    const elsewhere = await scenarioOf("greeting", "greeting", () => "http://evil.example");
    const text = await served.clone().text();
    const context = schema.looseObject({ view: schema.string() }).parse(await contextOf(served));
    const loaded = [...text.matchAll(/(?:src|href)="([^"]+)"/gu)].map((match) => match[1]);
    const refused = await scenarioOf("notes", "home");

    // load the page's module and styles in its context, and refuse a build without one
    expect({
        served: [served.status, context.view],
        framed: [served, besideNotes, elsewhere].map((page) =>
            page.headers
                .get("content-security-policy")
                ?.replace(/\/\/[^ ]*notes[^ ]*/u, "//<notes>"),
        ),
        loaded: loaded.map((path) => path?.replace(MODULE_PREFIX, "/.destack/module/<build>/")),
        refused: await summary(refused),
    }).toEqual({
        served: [200, SCENARIO_VIEW],
        framed: [
            "frame-ancestors 'self'",
            "frame-ancestors 'self' http://<notes>",
            "frame-ancestors 'self'",
        ],
        loaded: [
            "data:,",
            "/.destack/chunk/asset/ba3e8ae99647467a59c86272ac34bf7bff033a02e8fd53a0ce1fcede7ec967cc/browser/scenario.css",
            "/.destack/chunk/9452eb1c6d4e44aa2cc11d8c52b79c3311b4096897e2c20319404fd647e9daab.js",
        ],
        refused: answered(
            "NOT_FOUND",
            "VIEW_NOT_FOUND",
            404,
            "scenario page of 'notes' not found: it runs no development build",
        ),
    });
});

/** Write the page that posts a missing screen to its host. */
function refusalPage(host: string): string {
    const failure = {
        code: "NOT_FOUND",
        reason: "SCREEN_NOT_FOUND",
        domain: "@destack/machine",
        message: "screen of '/nothing' not found",
    };
    const message = JSON.stringify({ destack: "frame.fail", failure });

    return `<!doctype html><script>parent.postMessage(${message}, ${JSON.stringify(host)});</script>`;
}
