import { RelationGraph } from "@destack/object";
import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { ViewAddress } from "../declare/address.ts";
import { ViewContext } from "../declare/context.ts";
import { ViewMount } from "../page/context.ts";
import { MountRoot } from "../page/mount.ts";
import { createSignal, flush } from "../solid/reactive.ts";
import { changed, render } from "../test/dom.ts";
import { FrameElement } from "./element.tsx";
import { Frame } from "./frame.ts";
import { OriginPath } from "@destack/package";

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
        connect: unreached,
        host: null,
        attach: options.attach ?? null,
    };

    // show the board at a movable address and revision
    const [address, move] = createSignal(options.address ?? BOARD);
    const [revision, revise] = createSignal<string | undefined>(undefined);
    const frame = new Frame({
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
        toast: () => {},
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
        answers: [Response.json({ access_token: "session", head })],
        attach: async (script) => void attached.push(script),
    });
    await expect.poll(() => attached).toEqual([head.script]);

    // read the links it added to the page
    const links = [...document.head.querySelectorAll("link")].map((link) => ({
        rel: link.rel,
        href: link.href,
        crossOrigin: link.crossOrigin,
    }));
    expect(links).toEqual([
        { rel: "stylesheet", href: `${origin}/board.css`, crossOrigin: "anonymous" },
        { rel: "modulepreload", href: `${origin}/chunk.js`, crossOrigin: "anonymous" },
    ]);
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
            Response.json({ access_token: "session", head }),
            Response.json({ access_token: "session", head }),
            Response.json({ access_token: "session", mount_blocked: true }),
        ],
        attach: async (_script, _options, signal) => void attached.push(signal),
    });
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
