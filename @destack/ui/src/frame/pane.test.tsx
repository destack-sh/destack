import { RelationGraph } from "@destack/object";
import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { ActionRegistry, ViewMountContext, type ViewMount } from "@destack/view";
import { ViewAddress, ViewContext, ViewState } from "@destack/view/declare";
import { Frame, FrameContext, FrameRegistry } from "@destack/view/frame";
import { SettingPreview } from "@destack/view/setting";
import { render } from "@destack/view/test";
import { FramePane } from "./pane.tsx";

/** The origin of the page framing the board. */
const ORIGIN = "http://home--example.localhost";

/** The board's address. */
const BOARD = ViewAddress.of(
    ViewAddress.parse({ space: "@example", installation: "tasks", path: "/board" }),
);

/** What a host gives the page framing the board. */
const CONTEXT = ViewContext.parse({
    installation: { id: "installation-01996ab0-0000-7000-8000-00000000f007", name: "home" },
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

/** A refusal of the board to a person without access. */
const FORBIDDEN = Failure.http("FORBIDDEN", "view 'board' is forbidden");

/** A refusal of the board until its person grants it. */
const UNGRANTED = Failure.parse({
    code: "FORBIDDEN",
    reason: "VIEW_GRANT_DENIED",
    domain: "@destack/machine",
    message: "view grant is denied",
    data: { installation: "tasks" },
});

/** Refuse what the pane's page does not reach. */
function unreached(what: string): never {
    throw new TypeError(`the pane's page reaches no '${what}'`);
}

/** Show the board in a pane, answering each exchange with the next answer. */
function showBoard(answers: readonly Response[], panel?: string) {
    // answer each call of the page's origin with the next answer
    const calls: string[] = [];
    const mount: ViewMount = {
        context: CONTEXT,
        signal: new AbortController().signal,
        isOutdated: () => false,
        clients: () => new Map(),
        relations: new RelationGraph([]),
        packages: new Map(),
        open: unreached,
        describe: () => unreached("describe"),
        origin: (path) => ({
            url: `${ORIGIN}${path}`,
            fetch: async (request) => {
                calls.push(request.url);

                return answers[calls.length - 1] ?? unreached(request.url);
            },
        }),
        consent: () => false,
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
        principals: async () => [],
        start: () => {},
        toast: () => {},
        dismiss: () => {},
        close: () => {},
        type: () => {},
    });
    const { container } = render(() => (
        <ViewMountContext value={() => mount}>
            <FrameContext value={new FrameRegistry(new ActionRegistry(), new SettingPreview())}>
                <FramePane
                    address={BOARD}
                    category="main"
                    title="Tasks"
                    installation={{ trust: "trusted", revision: undefined }}
                    frame={frame}
                    {...(panel === undefined ? {} : { panel })}
                />
            </FrameContext>
        </ViewMountContext>
    ));

    return { container, calls, frame };
}

test("draw a refused app in its pane", async () => {
    const { container, frame } = showBoard([Response.json(FORBIDDEN, { status: 403 })]);
    await expect.poll(() => frame.failure()?.code).toBe("FORBIDDEN");

    // draw the refusal in the app's place
    expect(container.querySelector("h2, h3, [data-slot=empty-title]")?.textContent).toBe(
        "No access",
    );
});

test("leave a panel's missing grant to its view's screens", async () => {
    const { container, frame } = showBoard(
        [Response.json(UNGRANTED, { status: 403 })],
        "inspector",
    );
    await expect.poll(() => frame.failure()?.reason).toBe("VIEW_GRANT_DENIED");

    // draw nothing in the panel, which its screens ask the grant for
    expect([ViewState.of(frame.failure() ?? FORBIDDEN), container.textContent]).toEqual([
        "ungranted",
        "",
    ]);
});

test("load a failed app again", async () => {
    const { calls, frame } = showBoard([
        Response.json(FORBIDDEN, { status: 403 }),
        Response.json(FORBIDDEN, { status: 403 }),
    ]);
    await expect.poll(() => frame.failure()?.code).toBe("FORBIDDEN");

    // retry, asking the page's origin again
    frame.retry();
    await expect.poll(() => calls.length).toBe(2);
});
