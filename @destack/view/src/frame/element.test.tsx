import { CONSENT_EVENT } from "../page/context.ts";
import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { SpaceAddress } from "@destack/account/address";
import { Digest, present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { type Opened, OpenPath, ViewAddress } from "../declare/address.ts";
import { BUILD_PARAMETER, ViewContext } from "../declare/context.ts";
import { ViewState } from "../declare/state.ts";
import { ViewMount } from "../page/context.ts";
import { MountRoot } from "../page/mount.ts";
import { changed, render } from "../test/dom.ts";
import * as style from "@destack/style";
import { FrameElement } from "./element.tsx";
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
const CONTEXT = ViewContext.parse({
    installation: "installation-01996ab0-0000-7000-8000-00000000f007",
    space: "space-01996ab0-0000-7000-8000-00000000f002",
    account: "account-01996ab0-0000-7000-8000-00000000f008",
    address: "@example",
    view: "main",
    build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    base: "",
    universe: "https://destack.app",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
    user: principal.user.reference(Scope.universe.id, "user-01996ab0-0000-7000-8000-000000000001"),
});

/** The styles a host gives the frame. */
const styles = style.create({
    hidden: { visibility: "hidden" },
});

/** Refuse what the frame's page does not reach. */
function unreached(what: string): never {
    throw new TypeError(`the frame's page reaches no '${what}'`);
}

/** Frame the board on a page whose origin answers its launches in order. */
function frameBoard(
    answers: readonly (Response | Promise<Response>)[],
    consents = new EventTarget(),
    xstyle?: style.Styles,
    panel?: string,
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
        attach: null,
    };

    // frame the board under the page's mount
    const frame = new Frame({
        navigate: () => {},
        traverse: () => {},
        open: () => {},
        run: () => {},
        blur: () => {},
        prompt: async () => null,
        read: async () => ({ actions: [], selection: [] }),
        start: () => {},
        close: () => {},
    });
    const { container } = render(() => (
        <MountRoot mount={mount}>
            <FrameElement
                address={BOARD}
                category="main"
                title="Tasks"
                frame={frame}
                xstyle={xstyle}
                {...(panel === undefined ? {} : { panel })}
            />
        </MountRoot>
    ));

    return { container, calls, frame };
}

test("frame a launched view", async () => {
    // launch the board at its origin
    const location = "http://tasks--home--example.localhost/board?token=launch";
    const { container, calls } = frameBoard([
        Response.json({ location, isolation: "frame" } satisfies Opened),
    ]);
    await changed(container, () => container.querySelector("iframe") !== null, RENDER_MILLISECONDS);
    const framed = container.querySelector("iframe");

    // call the page's open path once, and frame the address it answers in its category
    expect({ calls, source: framed?.getAttribute("src"), title: framed?.title }).toEqual({
        calls: [`${ORIGIN}${OpenPath.of(BOARD)}&${BUILD_PARAMETER}=${CONTEXT.build}`],
        source: `${location}&category=main`,
        title: "Tasks",
    });
});

test("draw a refused launch", async () => {
    // refuse the launch as a space does a person without access
    const refusal = Failure.http("FORBIDDEN", "view 'board' is forbidden");
    const { container } = frameBoard([Response.json(refusal, { status: 403 })]);
    await changed(container, () => container.textContent !== "", RENDER_MILLISECONDS);

    // draw the state in the frame's place
    expect([container.querySelector("iframe"), container.textContent]).toEqual([
        null,
        "You don't have accessAsk whoever runs this space to share it with you.",
    ]);
});

test("draw a refused launch in the element's styles", async () => {
    // refuse the launch of a hidden frame
    const refusal = Failure.http("FORBIDDEN", "view 'board' is forbidden");
    const answers = [Response.json(refusal, { status: 403 })];
    const { container } = frameBoard(answers, new EventTarget(), styles.hidden);
    await changed(container, () => container.textContent !== "", RENDER_MILLISECONDS);

    // expect the state hidden like the frame
    const state = container.firstElementChild;
    expect(state?.getAttribute("class")).toBe(style.attrs(styles.hidden).class);
});

test("leave a panel's missing grant to its view's screens", async () => {
    // refuse the launch of the board's inspector until its person grants the view
    const refusal = Failure.parse({
        code: "FORBIDDEN",
        reason: "VIEW_GRANT_DENIED",
        domain: "@destack/machine",
        message: "view grant is denied",
        data: { installation: "tasks" },
    });
    const answers = [Response.json(refusal, { status: 403 })];
    const { container, frame } = frameBoard(answers, new EventTarget(), undefined, "inspector");
    await changed(container, () => container.firstElementChild !== null, RENDER_MILLISECONDS);

    // leave the panel's place empty, and tell its shell the frame waits on the grant
    expect([
        container.querySelector("iframe"),
        container.innerHTML,
        ViewState.of(present(frame.failure(), "the panel's failure")),
    ]).toEqual([null, "<div></div>", "ungranted"]);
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
    const { container, calls } = frameBoard([
        Response.json(refusal, { status: 403 }),
        Response.json({ location, isolation: "frame" } satisfies Opened),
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
    const refused = frameBoard(
        [
            Response.json(refusal, { status: 403 }),
            Response.json({ location, isolation: "frame" } satisfies Opened),
        ],
        consents,
    );
    const framed = frameBoard(
        [Response.json({ location, isolation: "frame" } satisfies Opened)],
        consents,
    );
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
    const board = frameBoard(
        [held.promise, Response.json({ location, isolation: "frame" } satisfies Opened)],
        consents,
    );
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
