import { SessionToken } from "@destack/package";
import { RelationGraph } from "@destack/object";
import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { expect, test } from "@destack/test";
import {
    type Accessor,
    ActionRegistry,
    createSignal,
    Errored,
    flush,
    ReloadReleasesContext,
    ViewMountContext,
    type ViewMount,
    PageWindow,
} from "@destack/view";
import { ViewAddress, ViewContext, ViewState } from "@destack/view/declare";
import { Frame, FrameContext, type FrameInstallation, FrameRegistry } from "@destack/view/frame";
import { SettingPreview } from "@destack/view/setting";
import { render, testBrowser } from "@destack/view/test";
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

/** A refusal of the board to a person without access. */
const FORBIDDEN = Failure.http("FORBIDDEN", "view 'board' is forbidden");
/** The refusal of a revoked session. */
const UNAUTHORIZED = Failure.http(
    "UNAUTHORIZED",
    "authentication required: the person's session revoked",
);

/** A refusal of the board until its person grants it. */
const UNGRANTED = Failure.parse({
    code: "FORBIDDEN",
    reason: "VIEW_GRANT_DENIED",
    domain: "@destack/machine",
    message: "view grant is denied",
    data: { installation: "tasks" },
});

/** A refusal of the board before its installation's first release. */
const UNAVAILABLE = Failure.parse({
    code: "SERVICE_UNAVAILABLE",
    reason: "RELEASE_UNAVAILABLE",
    domain: "@destack/installation",
    message: "installation 'tasks' is unavailable: waiting for a release on channel 'latest'",
});

/** An answer that never arrives. */
const UNANSWERED = new Promise<Response>(() => {});

/** Refuse what the pane's page does not reach. */
function unreached(what: string): never {
    throw new TypeError(`the pane's page reaches no '${what}'`);
}

/** Answer with a frame only. */
const blocked = (): Response =>
    Response.json({ ...SessionToken.of("session", 60), mount_blocked: true });

/** Show the board in a pane, answering each exchange with the next answer. */
function showBoard(
    answers: readonly (Response | Promise<Response>)[],
    panel?: string,
    installation: Accessor<FrameInstallation> = () => ({ trust: "trusted", revision: undefined }),
    isOutdated = false,
) {
    // answer each call of the page's origin with the next answer
    const calls: string[] = [];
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

                return answers[calls.length - 1] ?? unreached(request.url);
            },
        }),
        consent: () => false,
        authorization: null,
        connect: unreached,
        registerClient: () => unreached("registerClient"),
        host: null,
        attach: null,
    };

    // show the board under the page's mount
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
    const thrown: unknown[] = [];
    const { container } = render(() => (
        <Errored
            fallback={(error) => {
                thrown.push(error());

                return null;
            }}
        >
            <ViewMountContext value={() => mount}>
                <FrameContext
                    value={
                        new FrameRegistry(
                            new ActionRegistry(),
                            new SettingPreview(),
                            new PageWindow(
                                () => "expanded",
                                () => 0,
                            ),
                            testBrowser(),
                        )
                    }
                >
                    <ReloadReleasesContext
                        value={() => (isOutdated ? [{ package: null, version: "2026.12.2" }] : [])}
                    >
                        <FramePane
                            address={BOARD}
                            category="main"
                            title="Tasks"
                            installation={installation()}
                            frame={frame}
                            {...(panel === undefined ? {} : { panel })}
                        />
                    </ReloadReleasesContext>
                </FrameContext>
            </ViewMountContext>
        </Errored>
    ));

    return { container, calls, frame, thrown };
}

test("draw the loading indicator of an app", () => {
    // load a board and its inspector, neither answered yet
    const slots = [undefined, "inspector"].map((panel) =>
        [
            ...showBoard([UNANSWERED], panel).container.querySelectorAll(
                "[data-slot=loader], [data-slot=skeleton-text]",
            ),
        ].map((element) => element.getAttribute("data-slot")),
    );
    expect(slots).toEqual([["loader"], []]);
});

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

test("pass an app's revoked session up to the page", async () => {
    const { container, frame, thrown } = showBoard([Response.json(UNAUTHORIZED, { status: 401 })]);
    await expect.poll(() => frame.failure()?.code).toBe("UNAUTHORIZED");

    // expect an empty pane
    expect([thrown.map((error) => Failure.of(error).code), container.textContent]).toEqual([
        ["UNAUTHORIZED"],
        "",
    ]);
});

test("tell a framed app's refused sign-in in its pane, with a reload once outdated", async () => {
    // frame an untrusted app and an outdated one
    const boards = [
        showBoard([], undefined, () => ({ trust: "untrusted", revision: undefined })),
        showBoard([blocked()], undefined, undefined, true),
    ];
    const { log } = TelemetryScope.of(import.meta.destack.package, testBrowser().telemetry);
    const told = await Promise.all(
        boards.map(async ({ container, frame, thrown }) => {
            // refuse the app's session
            await expect.poll(() => frame.kind()).toBe("frame");
            frame.fail(UNAUTHORIZED, log);
            flush();

            return [container.textContent, thrown];
        }),
    );

    // expect the failure in the pane
    expect(told).toEqual([
        ["Not available right nowThis app could not sign you in.Try again", []],
        ["New versionReload the page.Reload", []],
    ]);

    // expect an empty panel
    const panel = showBoard([blocked()], "inspector", undefined, true);
    await expect.poll(() => panel.frame.kind()).toBe("frame");
    panel.frame.fail(UNAUTHORIZED, log);
    flush();
    expect([panel.container.textContent, panel.thrown]).toEqual(["", []]);

    // load the app again
    boards[0]?.container.querySelector("button")?.click();
    flush();
    expect(boards.map(({ frame }) => frame.retries())).toEqual([1, 0]);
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

test("load an app again once its first release arrives", async () => {
    const [installation, setInstallation] = createSignal<FrameInstallation>(
        { trust: "trusted", revision: undefined },
        { ownedWrite: true },
    );
    const { calls, frame } = showBoard(
        [Response.json(UNAVAILABLE, { status: 503 }), Response.json(UNAVAILABLE, { status: 503 })],
        undefined,
        installation,
    );
    await expect.poll(() => frame.wait()?.reason).toBe("RELEASE_UNAVAILABLE");

    // apply the installation's first revision, asking the page's origin again
    setInstallation({ trust: "trusted", revision: "installation-revision-1" });
    await expect.poll(() => calls.length).toBe(2);
});
