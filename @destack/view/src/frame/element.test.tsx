import { CONSENT_EVENT } from "../page/context.ts";
import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { SpaceAddress } from "@destack/account/address";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { OpenPath, ViewAddress } from "../declare/address.ts";
import type { ViewContext } from "../declare/context.ts";
import { ViewMount } from "../page/context.ts";
import { MountRoot } from "../page/mount.ts";
import { changed, render } from "../test/dom.ts";
import { testWorld } from "../test/browser.ts";
import { OriginPath } from "@destack/package";
import { FrameElement, MountElement } from "./element.tsx";
import { Frame } from "./frame.ts";

/** The longest a test waits for a render, far above the few microtasks a launch takes. */
const RENDER_MILLISECONDS = 2000;

/** The origin of the page framing the board. */
const ORIGIN = "http://home--example.localhost";

/** The board's address. */
const BOARD = ViewAddress.of({
    space: SpaceAddress.parse("@example"),
    installation: "tasks",
    view: "board",
    path: "/",
});

/** What a host gives the page framing the board. */
const CONTEXT: ViewContext = {
    installation: "installation-home",
    space: "space-personal",
    account: "account-example",
    address: "@example",
    view: "main",
    objects: {},
    build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    base: "",
    universe: "https://destack.app",
    catalogs: [],
    user: principal.user.reference(Scope.universe.id, "user-01996ab0-0000-7000-8000-000000000001"),
};

/** Refuse what the frame's page does not reach. */
function unreached(what: string): never {
    throw new TypeError(`the frame's page reaches no '${what}'`);
}

/** Open the board in an element on a page whose origin answers its launches in order. */
function openBoard(
    answers: readonly (Response | Promise<Response>)[],
    consents = new EventTarget(),
    Element: typeof FrameElement | typeof MountElement = FrameElement,
    attach: ViewMount["attach"] = null,
) {
    // answer each call of the page's origin with the next answer
    const calls: string[] = [];
    const mount: ViewMount = {
        context: CONTEXT,
        signal: new AbortController().signal,
        clients: () => new Map(),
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
        consents,
        connect: unreached,
        host: null,
        attach,
    };

    // open the board under the page's mount
    const frame = new Frame({ open: () => {}, run: () => {}, blur: () => {} });
    const { container } = render(() => (
        <MountRoot mount={mount}>
            <Element address={BOARD} category="main" title="Tasks" frame={frame} />
        </MountRoot>
    ));

    return { container, calls };
}

test("frame a launched view", async () => {
    // launch the board at its origin
    const location = "http://tasks--home--example.localhost/board?token=launch";
    const { container, calls } = openBoard([Response.json({ location })]);
    await changed(container, () => container.querySelector("iframe") !== null, RENDER_MILLISECONDS);
    const framed = container.querySelector("iframe");

    // call the page's open path once, and frame the address it answers in its category
    expect({ calls, source: framed?.getAttribute("src"), title: framed?.title }).toEqual({
        calls: [`${ORIGIN}${OpenPath.of(BOARD)}`],
        source: `${location}&category=main`,
        title: "Tasks",
    });
});

test("draw a refused launch", async () => {
    // refuse the launch as a space does a person without access
    const refusal = Failure.http("FORBIDDEN", "view 'board' is forbidden");
    const { container } = openBoard([Response.json(refusal, { status: 403 })]);
    await changed(container, () => container.textContent !== "", RENDER_MILLISECONDS);

    // draw the state in the frame's place
    expect([container.querySelector("iframe"), container.textContent]).toEqual([
        null,
        "You don't have accessAsk whoever runs this space to share it with you.",
    ]);
});

test("ask for a refused launch's grant on continue", async () => {
    // refuse the launch until its person grants the view, then launch it
    const refusal = Failure.parse({
        code: "FORBIDDEN",
        reason: "VIEW_GRANT_DENIED",
        domain: "@destack/machine",
        message: "view grant is denied",
        data: { installation: "tasks" },
    });
    const location = "http://tasks--home--example.localhost/board?token=launch";
    const { container, calls } = openBoard([
        Response.json(refusal, { status: 403 }),
        Response.json({ location }),
    ]);
    await changed(container, () => container.textContent !== "", RENDER_MILLISECONDS);
    const asked = container.textContent;

    // continue, which launches again
    container.querySelector("button")?.click();
    await changed(container, () => container.querySelector("iframe") !== null, RENDER_MILLISECONDS);

    // show the ungranted state first, then frame the view
    expect({
        asked,
        calls: calls.length,
        source: container.querySelector("iframe")?.getAttribute("src"),
    }).toEqual({
        asked: "Allow to continueThis needs your approval.Continue",
        calls: 2,
        source: `${location}&category=main`,
    });
});

test("launch refused views again at a consent", async () => {
    // frame a refused board and a launched one on one page
    const refusal = Failure.parse({
        code: "FORBIDDEN",
        reason: "VIEW_GRANT_DENIED",
        domain: "@destack/machine",
        message: "view grant is denied",
        data: { installation: "tasks" },
    });
    const location = "http://tasks--home--example.localhost/board?token=launch";
    const consents = new EventTarget();
    const refused = openBoard(
        [Response.json(refusal, { status: 403 }), Response.json({ location })],
        consents,
    );
    const framed = openBoard([Response.json({ location })], consents);
    await changed(
        refused.container,
        () => refused.container.textContent !== "",
        RENDER_MILLISECONDS,
    );
    await changed(
        framed.container,
        () => framed.container.querySelector("iframe") !== null,
        RENDER_MILLISECONDS,
    );

    // give a consent in another view
    consents.dispatchEvent(new Event(CONSENT_EVENT));
    await changed(
        refused.container,
        () => refused.container.querySelector("iframe") !== null,
        RENDER_MILLISECONDS,
    );

    // launch the refused board again, leaving the framed one as it is
    expect([refused.calls.length, framed.calls.length]).toEqual([2, 1]);
});

test("launch again at a consent during a launch", async () => {
    // hold the first launch's refusal until a consent started another launch
    const refusal = Failure.parse({
        code: "FORBIDDEN",
        reason: "VIEW_GRANT_DENIED",
        domain: "@destack/machine",
        message: "view grant is denied",
        data: { installation: "tasks" },
    });
    const location = "http://tasks--home--example.localhost/board?token=launch";
    const consents = new EventTarget();
    const held = Promise.withResolvers<Response>();
    const board = openBoard([held.promise, Response.json({ location })], consents);
    consents.dispatchEvent(new Event(CONSENT_EVENT));
    held.resolve(Response.json(refusal, { status: 403 }));

    // expect the second launch's view, the first launch's late refusal ignored
    await changed(
        board.container,
        () => board.container.querySelector("iframe") !== null,
        RENDER_MILLISECONDS,
    );
    expect([board.calls.length, board.container.textContent]).toEqual([2, ""]);
});

test("ask for a mounted view's grant", async () => {
    // refuse the mount's launch until its person grants the view
    const refusal = Failure.parse({
        code: "FORBIDDEN",
        reason: "VIEW_GRANT_DENIED",
        domain: "@destack/machine",
        message: "view grant is denied",
        data: { installation: "tasks" },
    });
    const consents = new EventTarget();
    const answers = [
        Response.json(refusal, { status: 403 }),
        Response.json(refusal, { status: 403 }),
    ];
    const { container, calls } = openBoard(answers, consents, MountElement);
    await changed(container, () => container.textContent !== "", RENDER_MILLISECONDS);

    // give a consent in another view, which launches it again
    consents.dispatchEvent(new Event(CONSENT_EVENT));
    await changed(container, () => calls.length === 2, RENDER_MILLISECONDS);

    // show the ungranted state in the mount's box, launching once per consent
    expect({
        shown: container.querySelector("[role=region]")?.firstElementChild?.getAttribute("role"),
        text: container.textContent,
        calls: calls.length,
    }).toEqual({
        shown: "alert",
        text: "Allow to continueThis needs your approval.Continue",
        calls: 2,
    });
});

test("attach a mounted view at its own page address", async () => {
    // answer the board's launch with a session, then its page with its context and module
    const host = "tasks--home--example.localhost";
    const page = { context: CONTEXT, module: "board.js", stylesheets: [] };
    testWorld()
        .simulation.network.server(host)
        .http({
            hostname: host,
            port: 80,
            fetch: (request) =>
                Response.json(new URL(request.url).search === "" ? page : { session: "session" }),
        });

    // launch the board as a mount, keeping what the page attaches
    const attached = Promise.withResolvers<{ chunk: string; address: string; root: string }>();
    const location = `http://${host}/board?token=launch`;
    openBoard(
        [Response.json({ location })],
        new EventTarget(),
        MountElement,
        async (chunk, given) => {
            attached.resolve({ chunk, address: given.address, root: given.root });
        },
    );

    // load its module from the page's origin, and start its history at its own page address
    expect(await attached.promise).toEqual({
        chunk: `${ORIGIN}${OriginPath.chunk}/board.js`,
        address: `http://${host}/board`,
        root: `http://${host}`,
    });
});

test("draw a refused view inside its element's box", async () => {
    // refuse the frame's and the mount's launches alike
    const refusal = Failure.http("FORBIDDEN", "view 'board' is forbidden");
    const opened = [FrameElement, MountElement].map((Element) =>
        openBoard([Response.json(refusal, { status: 403 })], new EventTarget(), Element),
    );
    for (const { container } of opened) {
        await changed(container, () => container.textContent !== "", RENDER_MILLISECONDS);
    }

    // keep each fallback in the region the element styles, which hides it with the element
    const placed = opened.map(({ container }) => [
        container.children.length,
        container.firstElementChild?.getAttribute("role"),
        container.firstElementChild?.getAttribute("aria-label"),
        container.firstElementChild?.firstElementChild?.getAttribute("role"),
    ]);
    expect(placed).toEqual([
        [1, "region", "Tasks", "alert"],
        [1, "region", "Tasks", "alert"],
    ]);
});
