import { CONSENT_EVENT } from "../page/context.ts";
import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import { Digest, present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { ViewAddress } from "../declare/address.ts";
import { ViewContext } from "../declare/context.ts";
import { ViewState } from "../declare/state.ts";
import { ViewMount } from "../page/context.ts";
import { MountRoot } from "../page/mount.ts";
import { changed, render } from "../test/dom.ts";
import * as style from "@destack/style";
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
    view: "board",
    path: "/",
});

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
    root: "",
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

/** A refusal of the board until its person grants it. */
const UNGRANTED = Failure.parse({
    code: "FORBIDDEN",
    reason: "VIEW_GRANT_DENIED",
    domain: "@destack/machine",
    message: "view grant is denied",
    data: { installation: "tasks" },
});

/** A refusal of the board to a person without access. */
const FORBIDDEN = Failure.http("FORBIDDEN", "view 'board' is forbidden");

/** Show a board on a page whose origin answers its token exchanges in order. */
function showBoard(options: {
    readonly answers?: readonly (Response | Promise<Response>)[];
    readonly trust?: "trusted" | "untrusted";
    readonly address?: string;
    readonly consents?: EventTarget;
    readonly xstyle?: style.Styles;
    readonly panel?: string;
}) {
    // answer each call of the page's origin with the next answer
    const { answers = [], consents = new EventTarget() } = options;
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
        consent: async () => {
            consents.dispatchEvent(new Event(CONSENT_EVENT));

            return true;
        },
        connect: unreached,
        host: null,
        attach: null,
    };

    // show the board under the page's mount
    const frame = new Frame({
        navigate: () => {},
        traverse: () => {},
        open: () => {},
        run: () => {},
        blur: () => {},
        prompt: async () => null,
        actions: async () => ({ actions: [], objects: [] }),
        start: () => {},
        toast: () => {},
        dismiss: () => {},
        close: () => {},
    });
    const { container } = render(() => (
        <MountRoot mount={mount}>
            <FrameElement
                address={options.address ?? BOARD}
                category="main"
                title="Tasks"
                trust={options.trust ?? "trusted"}
                frame={frame}
                {...(options.xstyle === undefined ? {} : { xstyle: options.xstyle })}
                {...(options.panel === undefined ? {} : { panel: options.panel })}
            />
        </MountRoot>
    ));

    return { container, calls, frame };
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

test("draw a refused exchange", async () => {
    // refuse the exchange as a space does a person without access
    const { container, calls } = showBoard({
        answers: [Response.json(FORBIDDEN, { status: 403 })],
    });
    await changed(container, () => container.textContent !== "", RENDER_MILLISECONDS);

    // draw the refusal in the view's place
    expect([calls, container.querySelector("iframe"), container.textContent]).toEqual([
        [`${ORIGIN}${OriginPath.token}`],
        null,
        "You don't have accessAsk whoever runs this space to share it with you.",
    ]);
});

test("draw a refused exchange in the element's styles", async () => {
    // refuse the exchange of a hidden view
    const { container } = showBoard({
        answers: [Response.json(FORBIDDEN, { status: 403 })],
        xstyle: styles.hidden,
    });
    await changed(container, () => container.textContent !== "", RENDER_MILLISECONDS);

    // expect the state hidden like the view
    const state = container.firstElementChild;
    expect(state?.getAttribute("class")).toBe(style.attrs(styles.hidden).class);
});

test("leave a panel's missing grant to its view's screens", async () => {
    // refuse the board's inspector until its person grants the view
    const { container, frame } = showBoard({
        answers: [Response.json(UNGRANTED, { status: 403 })],
        panel: "inspector",
    });
    await changed(container, () => container.firstElementChild !== null, RENDER_MILLISECONDS);

    // leave the panel's place empty, and tell its shell the frame waits on the grant
    expect([
        container.querySelector("iframe"),
        container.innerHTML,
        ViewState.of(present(frame.failure(), "the panel's failure")),
    ]).toEqual([null, "<div></div>", "ungranted"]);
});

test("exchange again on continue", async () => {
    // refuse the board twice
    const { container, calls } = showBoard({
        answers: [
            Response.json(UNGRANTED, { status: 403 }),
            Response.json(FORBIDDEN, { status: 403 }),
        ],
    });
    await changed(container, () => container.textContent !== "", RENDER_MILLISECONDS);
    const asked = container.textContent;

    // continue to exchange again
    container.querySelector("button")?.click();
    await changed(
        container,
        () => ![asked, ""].includes(container.textContent),
        RENDER_MILLISECONDS,
    );

    // show both refusals in turn
    expect({ asked, calls: calls.length, shown: container.textContent }).toEqual({
        asked: "Allow to continueThis needs your approval.Continue",
        calls: 2,
        shown: "You don't have accessAsk whoever runs this space to share it with you.",
    });
});

test("exchange refused views again at a consent", async () => {
    // show a refused board and an untrusted one on one page
    const consents = new EventTarget();
    const refused = showBoard({
        answers: [
            Response.json(UNGRANTED, { status: 403 }),
            Response.json(FORBIDDEN, { status: 403 }),
        ],
        consents,
    });
    const untrusted = showBoard({ trust: "untrusted", consents });
    await changed(
        refused.container,
        () => refused.container.textContent !== "",
        RENDER_MILLISECONDS,
    );
    await framed(untrusted.container);

    // give a consent in another view
    const asked = refused.container.textContent;
    consents.dispatchEvent(new Event(CONSENT_EVENT));
    await changed(
        refused.container,
        () => refused.container.textContent !== asked,
        RENDER_MILLISECONDS,
    );

    // exchange again for the refused board only
    expect([refused.calls.length, untrusted.calls.length]).toEqual([2, 0]);
});

test("ignore a late refusal at a consent during an exchange", async () => {
    // hold the first exchange's refusal until a consent started another exchange
    const consents = new EventTarget();
    const held = Promise.withResolvers<Response>();
    const board = showBoard({
        answers: [held.promise, Response.json(FORBIDDEN, { status: 403 })],
        consents,
    });
    consents.dispatchEvent(new Event(CONSENT_EVENT));
    held.resolve(Response.json(UNGRANTED, { status: 403 }));

    // show the second refusal only
    await changed(board.container, () => board.container.textContent !== "", RENDER_MILLISECONDS);
    expect([board.calls.length, board.container.textContent]).toEqual([
        2,
        "You don't have accessAsk whoever runs this space to share it with you.",
    ]);
});
