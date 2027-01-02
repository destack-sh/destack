import { RelationGraph } from "@destack/object";
import { principal } from "@destack/access";
import { OUTAGE_RETRY } from "@destack/environment";
import { Failure } from "@destack/error";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import { Digest, present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test, vi } from "@destack/test";
import { ViewAddress } from "../declare/address.ts";
import { ViewContext } from "../declare/context.ts";
import { OfflinePageSet } from "../declare/render.ts";
import { ViewMount } from "../page/context.ts";
import { MountRoot } from "../page/mount.ts";
import { createSignal, flush } from "../solid/reactive.ts";
import { testWorld } from "../test/browser.ts";
import { changed, render } from "../test/dom.ts";
import { FrameElement } from "./element.tsx";
import { Frame } from "./frame.ts";
import { OriginPath, SessionToken } from "@destack/package";
import { PAGE_CACHE } from "../device/storage.ts";

/** The longest a test waits for a render, far above the few microtasks an exchange takes. */
const RENDER_MILLISECONDS = 2000;

/** The origin of the page framing the board. */
const ORIGIN = "http://home--example.localhost";

/** The board of another space. */
const FOREIGN = ViewAddress.of({
    space: SpaceAddress.parse("@other"),
    installation: "tasks",
    path: "/board",
});

/** The board's address. */
const BOARD = ViewAddress.of({
    space: SpaceAddress.parse("@example"),
    installation: "tasks",
    path: "/board",
});

/** What a host gives the page framing the board. */
const CONTEXT = ViewContext.parse({
    installation: { id: "installation-01996ab0-0000-7000-8000-00000000f007", name: "home" },
    space: "space-01996ab0-0000-7000-8000-00000000f002",
    account: "account-01996ab0-0000-7000-8000-00000000f008",
    address: "@example",
    view: "main",
    build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    link: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    base: "",
    root: "",
    universe: "https://destack.app",
    pages: "https://destack.app",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
    user: principal.user.reference(Scope.universe.id, "user-01996ab0-0000-7000-8000-000000000001"),
});

/** Refuse what the frame's page does not reach. */
function unreached(what: string): never {
    throw new TypeError(`the frame's page reaches no '${what}'`);
}

/** A refusal of the board to a person without access. */
const FORBIDDEN = Failure.http("FORBIDDEN", "view 'board' is forbidden");

/** Show a board on a page whose origin answers its token exchanges in order. */
function showBoard(options: {
    readonly answers?: readonly (Response | Promise<Response>)[];
    readonly trust?: "trusted" | "untrusted";
    readonly address?: string;
    readonly panel?: string;
    readonly attach?: ViewMount["attach"];
}) {
    // answer each call of the page's origin with the next answer
    const { answers = [] } = options;
    const calls: string[] = [];
    const consented: string[] = [];
    const mount: ViewMount = {
        context: CONTEXT,
        signal: new AbortController().signal,
        clients: () => new Map(),
        relations: new RelationGraph([]),
        covers: [],
        packages: new Map(),
        open: unreached,
        describe: () => unreached("describe"),
        origin: (path) => ({
            url: `${ORIGIN}${path}`,
            fetch: async (request) => {
                calls.push(request.url);

                return await (answers[calls.length - 1] ?? unreached(request.url));
            },
        }),
        consent: (refusal) => consented.push(refusal.reason) > 0,
        authorization: null,
        connect: unreached,
        registerClient: () => unreached("registerClient"),
        host: null,
        attach: options.attach ?? null,
    };

    // show the board at a movable address and revision
    const [address, move] = createSignal(options.address ?? BOARD);
    const [revision, revise] = createSignal<string | undefined>(undefined);
    const frame = new Frame({
        isOwn: false,
        path: () => undefined,
        send: () => undefined,
        add: async () => await Promise.resolve(false),
        page: null,
        navigate: () => {},
        update: () => {},
        traverse: () => {},
        leave: () => {},
        open: () => {},
        show: () => {},
        run: () => {},
        blur: () => {},
        prompt: async () => null,
        actions: async () => ({ actions: [], objects: [] }),
        principals: async () => [],
        start: () => {},
        toast: async () => "dismissed",
        dismiss: () => {},
        close: () => {},
        type: () => {},
    });
    const { container } = render(() => (
        <MountRoot mount={mount}>
            <FrameElement
                address={address()}
                category="main"
                title="Tasks"
                installation={{ trust: options.trust ?? "trusted", revision: revision() }}
                frame={frame}
                {...(options.panel === undefined ? {} : { panel: options.panel })}
            />
        </MountRoot>
    ));

    return { container, calls, consented, frame, move, revise };
}

/** Wait until a container shows a frame, and read its source. */
async function framed(container: HTMLElement): Promise<string | null | undefined> {
    await changed(container, () => container.querySelector("iframe") !== null, RENDER_MILLISECONDS);

    return container.querySelector("iframe")?.getAttribute("src");
}

test("frame an untrusted view at its installation's origin", async () => {
    // show the board without calling the page's origin
    const { container, calls } = showBoard({ trust: "untrusted" });
    const source = await framed(container);
    const origin = InstallationOrigin.sibling(new URL(ORIGIN), "tasks");

    // frame the view's path
    expect({ calls, source, title: container.querySelector("iframe")?.title }).toEqual({
        calls: [],
        source: `${origin}/board?host=${encodeURIComponent(ORIGIN)}&category=main`,
        title: "Tasks",
    });
});

test("link a mounted view's styles with CORS, for the page to read their rules", async () => {
    // mount the board, whose styles its own origin serves
    const origin = InstallationOrigin.sibling(new URL(ORIGIN), "tasks");
    const attached: string[] = [];
    const head = {
        script: `${origin}/board.js`,
        stylesheets: [`${origin}/board.css`],
        preloads: [`${origin}/chunk.js`],
        context: { ...CONTEXT, view: "board" },
    };
    showBoard({
        answers: [Response.json({ ...SessionToken.of("session", 60), head })],
        attach: async (script) => void attached.push(script),
    });
    await expect.poll(() => document.head.querySelectorAll("link").length).toBe(3);

    // read the links it added to the page
    const links = [...document.head.querySelectorAll("link")];
    expect(
        links.map((link) => ({ rel: link.rel, href: link.href, crossOrigin: link.crossOrigin })),
    ).toEqual([
        { rel: "stylesheet", href: `${origin}/board.css`, crossOrigin: "anonymous" },
        { rel: "modulepreload", href: `${origin}/board.js`, crossOrigin: "anonymous" },
        { rel: "modulepreload", href: `${origin}/chunk.js`, crossOrigin: "anonymous" },
    ]);

    // import the script once every file loads
    const before = [...attached];
    links.forEach((link) => link.dispatchEvent(new Event("load")));
    await expect.poll(() => attached).toEqual([head.script]);
    expect(before).toEqual([]);
});

test("map the unmapped imports of a view", async () => {
    // start with one host module already mapped in the document
    const existing = document.createElement("script");
    existing.type = "importmap";
    existing.textContent = JSON.stringify({
        imports: { "/.destack/chunk/host/@destack/view.js": "/.destack/chunk/existing.js" },
    });
    document.head.append(existing);

    // mount a view with a mapped and an unmapped module
    const origin = InstallationOrigin.sibling(new URL(ORIGIN), "tasks");
    const head = {
        script: `${origin}/board.js`,
        stylesheets: [],
        preloads: [`${origin}/chunk.js`, "/.destack/chunk/chart.js"],
        imports: {
            "/.destack/chunk/host/@destack/view.js": "/.destack/chunk/existing.js",
            "/.destack/chunk/host/@destack/ui/chart.js": "/.destack/chunk/chart.js",
        },
        context: { ...CONTEXT, view: "board" },
    };
    showBoard({
        answers: [Response.json({ ...SessionToken.of("session", 60), head })],
        attach: async () => {},
    });
    await expect.poll(() => document.head.querySelectorAll("link").length).toBe(4);

    // expect an import map for the unmapped module alone
    const maps = [...document.head.querySelectorAll<HTMLScriptElement>("script[type=importmap]")];
    const links = [...document.head.querySelectorAll("link")].map((link) => link.href);
    expect({
        added: maps.slice(1).map((map): unknown => JSON.parse(map.textContent)),
        hasShimFallback: links.some((href) => href.includes("/host/@destack/ui/chart.js")),
    }).toEqual({
        added: [
            {
                imports: {
                    "/.destack/chunk/host/@destack/ui/chart.js": "/.destack/chunk/chart.js",
                },
            },
        ],
        hasShimFallback: true,
    });
});

test("load a mounted view again after its server lost a file, without an import", async () => {
    // lose the board's chunk while the server is down
    const { simulation, tab } = testWorld();
    const fetched: string[] = [];
    let isDown = true;
    vi.spyOn(tab.network, "fetch").mockImplementation(async (request) => {
        fetched.push(new Request(request).url);
        if (isDown) {
            throw new TypeError("load failed");
        }

        return new Response("");
    });
    const origin = InstallationOrigin.sibling(new URL(ORIGIN), "tasks");
    const attached: string[] = [];
    const head = {
        script: `${origin}/board.js`,
        stylesheets: [],
        preloads: [`${origin}/chunk.js`],
        context: { ...CONTEXT, view: "board" },
    };
    const answer = () => Response.json({ ...SessionToken.of("session", 60), head });
    const { frame } = showBoard({
        answers: [answer(), answer()],
        attach: async (script) => void attached.push(script),
    });
    const chunk = () =>
        document.head.querySelector<HTMLLinkElement>(`link[href="${origin}/chunk.js"]`);
    await expect.poll(chunk).not.toBe(null);
    chunk()?.dispatchEvent(new Event("error"));
    await expect.poll(() => frame.wait()?.reason).toBe("MODULE_UNREACHABLE");
    const waiting = { attached: [...attached], failure: frame.failure() };

    // lose the chunk again on the next try, as WebKit does, and fetch it from the server
    isDown = false;
    await simulation.jump(tab.clock.now() + OUTAGE_RETRY.maximumInterval);
    await expect.poll(chunk).not.toBe(null);
    chunk()?.dispatchEvent(new Event("error"));
    await expect.poll(() => fetched).toEqual([`${origin}/chunk.js`, `${origin}/chunk.js`]);
    document.head.querySelectorAll("link").forEach((link) => link.dispatchEvent(new Event("load")));
    await expect.poll(() => attached).toEqual([head.script]);
    expect(waiting).toEqual({ attached: [], failure: null });
});

test("fail a view at a broken file", async () => {
    // answer the board's file with an error, then with the file
    const { tab } = testWorld();
    const reported = vi.spyOn(globalThis, "reportError").mockImplementation(() => {});
    const answers = [new Response(null, { status: 500 }), new Response("")];
    vi.spyOn(tab.network, "fetch").mockImplementation(async () =>
        present(answers.shift(), "an answer"),
    );
    const origin = InstallationOrigin.sibling(new URL(ORIGIN), "tasks");
    const attached: string[] = [];
    const head = {
        script: `${origin}/board.js`,
        stylesheets: [],
        preloads: [],
        context: { ...CONTEXT, view: "board" },
    };
    const answer = () => Response.json({ ...SessionToken.of("session", 60), head });
    const { frame } = showBoard({
        answers: [answer(), answer()],
        attach: async (script) => void attached.push(script),
    });
    const link = () => document.head.querySelector(`link[href="${head.script}"]`);
    await expect.poll(link).not.toBe(null);
    link()?.dispatchEvent(new Event("error"));

    // expect it failed at once, without a wait
    await expect.poll(() => frame.failure()?.reason).toBe("MODULE_BROKEN");
    expect({
        message: frame.failure()?.message,
        wait: frame.wait(),
        reports: reported.mock.calls.length,
        attached,
    }).toEqual({
        message: `could not load '${head.script}': its server answered '500'`,
        wait: null,
        reports: 1,
        attached: [],
    });

    // open it on the next try
    frame.retry();
    await expect.poll(link).not.toBe(null);
    link()?.dispatchEvent(new Event("error"));
    await expect.poll(() => attached).toEqual([head.script]);
    expect(frame.failure()).toBe(null);
});

test("fail a view after a minute without its server", async () => {
    // lose the board's file on every try
    const { simulation, tab } = testWorld();
    vi.spyOn(tab.network, "fetch").mockRejectedValue(new TypeError("load failed"));
    const origin = InstallationOrigin.sibling(new URL(ORIGIN), "tasks");
    const head = {
        script: `${origin}/board.js`,
        stylesheets: [],
        preloads: [],
        context: { ...CONTEXT, view: "board" },
    };
    const answers = Array.from({ length: 100 }, () =>
        Response.json({ ...SessionToken.of("session", 60), head }),
    );
    const { frame } = showBoard({ answers, attach: async () => {} });
    const link = () => document.head.querySelector(`link[href="${head.script}"]`);

    // retry for over a minute
    const outcomes: (string | undefined)[] = [];
    for (let elapsed = 0; elapsed <= 60_000; elapsed += OUTAGE_RETRY.maximumInterval) {
        const last = frame.wait();
        await expect.poll(link).not.toBe(null);
        link()?.dispatchEvent(new Event("error"));
        await expect.poll(() => frame.wait() !== null && frame.wait() !== last).toBe(true);
        outcomes.push(frame.failure()?.reason);
        await simulation.jump(tab.clock.now() + OUTAGE_RETRY.maximumInterval);
    }

    // expect the failure after a minute, while the retries go on
    expect(outcomes).toEqual([
        ...Array.from({ length: 12 }, () => undefined),
        "MODULE_UNREACHABLE",
    ]);
});

test("open a stored page offline, then sign in", async () => {
    // store the board's page
    const { tab } = testWorld();
    const context = { ...CONTEXT, view: "board" };
    const head = { script: `${ORIGIN}/board.js`, stylesheets: [], preloads: [], context };
    const view = { categories: ["main"], mode: "mount", head };
    const listed = { objects: {}, priority: "default", collection: null, title: null };
    const routes = [{ path: "/board", search: "view", ...listed }];
    const set = OfflinePageSet.parse({
        user: CONTEXT.user,
        headers: {},
        pages: [{ installation: "tasks", views: { board: { ...view, routes } }, files: [] }],
        unavailable: [],
    });
    const cache = await tab.storage.cache(PAGE_CACHE);
    await cache.put(`${ORIGIN}${OriginPath.page}`, Response.json(set));

    // open the page while each exchange fails, then answer
    const attached: Parameters<NonNullable<ViewMount["attach"]>>[] = [];
    const down = Failure.http("SERVICE_UNAVAILABLE", "the server is down");
    const lost = Response.json(down, { status: 503 });
    const now = Math.floor(tab.clock.now() / 1000);
    const session = [{ alg: "none" }, { iat: now, exp: now + 60 }, {}]
        .map((each) => new TextEncoder().encode(JSON.stringify(each)))
        .map((each) => each.toBase64({ alphabet: "base64url", omitPadding: true }))
        .join(".");
    const { calls } = showBoard({
        answers: [lost, Response.json(SessionToken.of(session, 60))],
        attach: async (...given) => void attached.push(given),
    });
    const link = () => document.head.querySelector(`link[href="${head.script}"]`);
    await expect.poll(link).not.toBe(null);
    link()?.dispatchEvent(new Event("load"));
    await expect.poll(() => attached.length).toBe(1);
    const [[script, page] = []] = attached;
    const asked = calls.length;
    const sessions = [await page?.session(), await page?.session()];

    expect({ script, context: page?.context, asked, sessions, calls: calls.length }).toEqual({
        script: head.script,
        context,
        asked: 1,
        sessions: [session, session],
        calls: 2,
    });
});

test("keep an app that shows while its update waits for a lost server", async () => {
    // show the board, then lose its server before the next revision
    const { simulation, tab } = testWorld();
    const origin = InstallationOrigin.sibling(new URL(ORIGIN), "tasks");
    const attached: string[] = [];
    const answer = (script: string, link: string) => {
        const context = { ...CONTEXT, view: "board", link: Digest.parse(link.repeat(64)) };
        const head = { script: `${origin}/${script}`, stylesheets: [], preloads: [], context };

        return Response.json({ ...SessionToken.of("session", 60), head });
    };
    const lost = Response.json(Failure.http("SERVICE_UNAVAILABLE", "the server is down"), {
        status: 503,
    });
    const { container, frame, revise } = showBoard({
        answers: [answer("board.js", "a"), lost, answer("next.js", "b")],
        attach: async (script) => void attached.push(script),
    });
    const load = async (script: string) => {
        const link = () => document.head.querySelector(`link[href="${origin}/${script}"]`);
        await expect.poll(link).not.toBe(null);
        link()?.dispatchEvent(new Event("load"));
        await expect.poll(() => attached.at(-1)).toBe(`${origin}/${script}`);
    };
    revise("revision-1");
    await load("board.js");
    frame.reveal();
    flush();
    const region = container.querySelector("[role=region]");
    revise("revision-2");
    await expect.poll(() => frame.wait()?.code).toBe("SERVICE_UNAVAILABLE");
    const waiting = {
        isShown: frame.isShown(),
        failure: frame.failure(),
        isSame: container.querySelector("[role=region]") === region,
    };

    // settle the revision while keeping the mounted build
    await simulation.jump(tab.clock.now() + OUTAGE_RETRY.maximumInterval);
    await expect.poll(() => frame.wait()).toBe(null);
    expect({ waiting, isShown: frame.isShown(), attached }).toEqual({
        waiting: { isShown: true, failure: null, isSame: true },
        isShown: true,
        attached: [`${origin}/board.js`],
    });
});

/** Create a frame whose shell does nothing. */
function emptyFrame(): Frame {
    return new Frame({
        isOwn: false,
        path: () => undefined,
        send: () => undefined,
        add: async () => await Promise.resolve(false),
        page: null,
        navigate: () => {},
        update: () => {},
        traverse: () => {},
        leave: () => {},
        open: () => {},
        show: () => {},
        run: () => {},
        blur: () => {},
        prompt: async () => null,
        actions: async () => ({ actions: [], objects: [] }),
        principals: async () => [],
        start: () => {},
        toast: async () => "dismissed",
        dismiss: () => {},
        close: () => {},
        type: () => {},
    });
}

test("frame a fresh view at a newer build of a mounted origin", async () => {
    // mount the board at its first build
    const origin = InstallationOrigin.sibling(new URL(ORIGIN), "tasks");
    const attached: string[] = [];
    const answer = (script: string, build: string) => {
        const digest = Digest.parse(build.repeat(64));
        const context = { ...CONTEXT, view: "board", build: digest, link: digest };
        const head = { script: `${origin}/${script}`, stylesheets: [], preloads: [], context };

        return Response.json({ ...SessionToken.of("session", 60), head });
    };
    const [showSecond, setShowSecond] = createSignal(false);
    const answers = [answer("board-1.js", "a"), answer("board-2.js", "b")];
    let calls = 0;
    const mount: ViewMount = {
        context: CONTEXT,
        signal: new AbortController().signal,
        clients: () => new Map(),
        relations: new RelationGraph([]),
        covers: [],
        packages: new Map(),
        open: unreached,
        describe: () => unreached("describe"),
        origin: (path) => ({
            url: `${ORIGIN}${path}`,
            fetch: async () => answers[calls++] ?? unreached("token"),
        }),
        consent: () => false,
        authorization: null,
        connect: unreached,
        registerClient: () => unreached("registerClient"),
        host: null,
        attach: async (script) => void attached.push(script),
    };
    const first = emptyFrame();
    const second = emptyFrame();
    const { container } = render(() => (
        <MountRoot mount={mount}>
            <FrameElement
                address={BOARD}
                category="main"
                title="Tasks 1"
                installation={{ trust: "trusted", revision: "revision-1" }}
                frame={first}
            />
            {showSecond() && (
                <FrameElement
                    address={BOARD}
                    category="main"
                    title="Tasks 2"
                    installation={{ trust: "trusted", revision: "revision-2" }}
                    frame={second}
                />
            )}
        </MountRoot>
    ));
    await expect
        .poll(() => document.head.querySelector(`link[href="${origin}/board-1.js"]`))
        .not.toBe(null);
    document.head
        .querySelector(`link[href="${origin}/board-1.js"]`)
        ?.dispatchEvent(new Event("load"));
    await expect.poll(() => attached).toEqual([`${origin}/board-1.js`]);

    // open a fresh element at a newer build
    setShowSecond(true);
    await expect.poll(() => container.querySelectorAll("iframe").length).toBe(1);
    expect(attached).toEqual([`${origin}/board-1.js`]);
});

test("frame another space's view through its universe", async () => {
    // show another space's board
    const { container, calls } = showBoard({ address: FOREIGN });
    const source = await framed(container);

    // frame the universe's link to the address
    expect({ calls, source }).toEqual({
        calls: [],
        source: `${CONTEXT.universe}/${FOREIGN}?host=${encodeURIComponent(ORIGIN)}&category=main`,
    });
});

test("fail the frame on a refused exchange, drawing nothing", async () => {
    // refuse the exchange as a space does a person without access
    const { container, calls, frame } = showBoard({
        answers: [Response.json(FORBIDDEN, { status: 403 })],
    });
    await expect.poll(() => frame.failure()?.code).toBe("FORBIDDEN");

    // leave the drawing to the kit
    expect([calls, container.innerHTML]).toEqual([[`${ORIGIN}${OriginPath.token}`], ""]);
});

test("open a failed frame again at a new address", async () => {
    // refuse the board and the list
    const MISSING = Failure.http("NOT_FOUND", "view at '/list' of 'tasks' not found");
    const { calls, frame, move } = showBoard({
        answers: [
            Response.json(FORBIDDEN, { status: 403 }),
            Response.json(MISSING, { status: 404 }),
        ],
    });
    await expect.poll(() => frame.failure()?.code).toBe("FORBIDDEN");
    move(
        ViewAddress.of({
            space: SpaceAddress.parse("@example"),
            installation: "tasks",
            path: "/list",
        }),
    );

    // exchange again at the new address
    await expect.poll(() => frame.failure()?.code).toBe("NOT_FOUND");
    expect(calls).toEqual([`${ORIGIN}${OriginPath.token}`, `${ORIGIN}${OriginPath.token}`]);
});

test("leave a mounted view in place at a revision the page cannot mount", async () => {
    // mount the board
    const origin = InstallationOrigin.sibling(new URL(ORIGIN), "tasks");
    const attached: AbortSignal[] = [];
    const head = {
        script: `${origin}/board.js`,
        stylesheets: [],
        preloads: [],
        context: { ...CONTEXT, view: "board" },
    };
    const { container, calls, frame, revise } = showBoard({
        answers: [
            Response.json({ ...SessionToken.of("session", 60), head }),
            Response.json({ ...SessionToken.of("session", 60), head }),
            Response.json({ ...SessionToken.of("session", 60), mount_blocked: true }),
        ],
        attach: async (_script, _options, signal) => void attached.push(signal),
    });
    await expect.poll(() => document.head.querySelector("link")).not.toBe(null);
    document.head.querySelector("link")?.dispatchEvent(new Event("load"));
    await expect.poll(() => attached.length).toBe(1);
    revise("revision-1");
    flush();

    // apply a revision of the same build, then a blocked one
    for (const [index, revision] of ["revision-2", "revision-3"].entries()) {
        revise(revision);
        await expect.poll(() => [calls.length, frame.kind()]).toEqual([index + 2, "mount"]);
    }

    // expect the first view, still attached
    expect([
        attached.map((signal) => signal.aborted),
        container.querySelectorAll("iframe").length,
    ]).toEqual([[false], 0]);
});
