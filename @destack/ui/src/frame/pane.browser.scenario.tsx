import { SessionToken } from "@destack/package";
import { OUTAGE_RETRY } from "@destack/environment";
import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { defineAction } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import {
    createSignal,
    For,
    type JSX,
    Portal,
    untrack,
    useMount,
    ViewContent,
    type ViewMount,
    ViewMountContext,
} from "@destack/view";
import { defineRoute, defineView, ViewAddress } from "@destack/view/declare";
import { Frame, FrameChannel, type FrameHandlers, type FrameShell } from "@destack/view/frame";
import { viewInteraction } from "@destack/view/scenario";
import { Button } from "../button/index.ts";
import { space } from "@destack/theme/tokens.stylex";
import { FramePane } from "./pane.tsx";

/** The app the shell opens. */
const BOARD = ViewAddress.of(
    ViewAddress.parse({ space: "@example", installation: "tasks", path: "/board" }),
);

/** The answer of a server that restarts. */
const DOWN = Failure.http("SERVICE_UNAVAILABLE", "server is unavailable: it starts");

/** The answer to a person without access. */
const DENIED = Failure.http("FORBIDDEN", "view 'board' is forbidden");

/** A shell that does nothing for its apps. */
const QUIET: FrameShell = {
    isOwn: false,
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
};

/** The styles of the shell: its server's button over the app and its inspector. */
const styles = style.create({
    page: { display: "flex", flexDirection: "column", inlineSize: "100vw", blockSize: "100dvh" },
    start: { alignSelf: "start", margin: space[2] },
    panes: { display: "flex", flexGrow: 1, minBlockSize: 0 },
    content: { display: "grid", flexGrow: 1 },
    inspector: { display: "grid", inlineSize: "18rem" },
});

/** A host page that mounts a view. */
type MountHost = Extract<ViewMount["host"], { readonly kind: "mount" }>;

/** An app in the shell. */
interface App {
    /** The shell's element and port. */
    readonly host: MountHost;
    /** The app's side of the channel. */
    readonly channel: FrameChannel<"frame">;
}

/** An action the app defines, which opens a row. */
const openRow = defineAction({
    name: "board.openRow",
    title: t.context("action")`Open`,
    icon: "folder-open",
});

/** The app's rows. */
const ROWS = ["Groceries", "Reading list", "Travel"];

/** Open a row's menu in the shell, at the row. */
async function openMenu(app: App, row: string, element: HTMLElement): Promise<void> {
    const { x, y, width, height } = element.getBoundingClientRect();
    await app.channel.request("overlay.show", {
        anchor: { x, y, width, height },
        overlay: {
            kind: "menu",
            entries: [
                {
                    action: openRow.reference,
                    title: `Open ${row}`,
                    icon: "folder-open",
                    shortcut: null,
                    isDestructive: false,
                    isRemoval: false,
                    isRestoration: false,
                    origin: { kind: "app" },
                    isEnabled: true,
                    state: { kind: "run" },
                },
            ],
        },
    });
}

/** An app that leaves what its shell tells it. */
const LEFT: FrameHandlers<"frame"> = {
    "keybindings.forward": () => {},
    "setting.preview": () => {},
    "window.set": () => {},
    "navigation.entry": () => {},
    "confirmation.return": () => {},
    "action.follow": () => {},
    "action.unfollow": () => {},
    "action.set": () => {},
    "action.preview": () => {},
    "action.run": () => null,
    "action.prompt": () => null,
    "focus.enter": () => {},
    "focus.type": () => {},
    "menu.follow": () => {},
    "menu.run": () => {},
    "menu.preview": () => {},
    "menu.create": () => null,
    "menu.command": () => "",
    "lifecycle.set": () => {},
    "header.set": () => {},
    "installation.set": () => {},
    "badges.set": () => {},
    "appearance.set": () => {},
    "appearance.fail": () => {},
    "sync.retry": () => null,
    "sync.dismiss": () => null,
};

/** Show an app and its inspector in a shell, whose server first gives an answer for each. */
function Shell(properties: {
    /** The refusal of the app until its server is up, null to open it. */
    readonly content: Failure | null;
    /** The refusal of the app's inspector, null to open it. */
    readonly inspector: Failure | null;
}): JSX.Element {
    // answer each opening until the server is up
    const page = useMount()();
    const content = new Frame(QUIET);
    const inspector = new Frame(QUIET);
    const [isUp, setUp] = createSignal(false);
    const [apps, setApps] = createSignal<readonly App[]>([], { ownedWrite: true });
    const mount = {
        ...page,
        origin: (path: string) => ({
            url: new URL(path, document.baseURI).href,
            fetch: async () => {
                // refuse what is down
                const refusal = untrack(() => (isUp() ? null : properties.content));
                if (refusal !== null) {
                    return Response.json(refusal, { status: Failure.status(refusal) });
                }

                // mount the app
                const head = {
                    script: "data:text/javascript,",
                    stylesheets: [],
                    preloads: [],
                    context: page.context,
                };

                return Response.json({ ...SessionToken.of("session", 60), head });
            },
        }),
        attach: async (
            _script: string,
            options: { readonly host: ViewMount["host"] },
            signal: AbortSignal,
        ) => {
            // tell the shell a refused inspector
            const host = present(options.host, "the app's shell");
            if (host.kind !== "mount") {
                return;
            }
            const channel = new FrameChannel(host.port, LEFT, signal);
            const refusal = host.panel === null ? null : untrack(() => properties.inspector);
            if (refusal !== null) {
                channel.notify("failure.show", refusal);
            }
            // draw any other app
            else {
                setApps((before) => [...before, { host, channel }]);
                channel.notify("content.show", {});
            }
        },
    };

    return (
        <ViewMountContext value={() => mount}>
            <div {...style.attrs(styles.page)}>
                <Button size="sm" xstyle={styles.start} onClick={() => void setUp(true)}>
                    Start server
                </Button>
                <div {...style.attrs(styles.panes)}>
                    {/* App */}
                    <div {...style.attrs(styles.content)}>
                        <FramePane
                            address={BOARD}
                            category="main"
                            title="Tasks"
                            installation={{ trust: "trusted", revision: "1" }}
                            frame={content}
                        />
                    </div>

                    {/* Inspector */}
                    <div data-slot="inspector" {...style.attrs(styles.inspector)}>
                        <FramePane
                            address={BOARD}
                            category="main"
                            title="Tasks"
                            panel="inspector"
                            installation={{ trust: "trusted", revision: "1" }}
                            frame={inspector}
                        />
                    </div>
                </div>
            </div>

            {/* Mounted app */}
            <For each={apps()}>
                {(app) => (
                    <Portal mount={app.host.element}>
                        <p>{app.host.panel === null ? "Board" : "Details"}</p>
                        <For each={app.host.panel === null ? ROWS : []}>
                            {(row) => (
                                <p
                                    onContextMenu={(event) => {
                                        event.preventDefault();
                                        openMenu(app, row, event.currentTarget).catch(reportError);
                                    }}
                                >
                                    {row}
                                </p>
                            )}
                        </For>
                    </Portal>
                )}
            </For>
        </ViewMountContext>
    );
}

/** Define a view that shows an app in a shell, whose server first refuses it. */
function defineShell(name: string, content: Failure | null, inspector: Failure | null) {
    return defineView({
        name,
        title: t.context("title")`Notes`,
        routes: [
            defineRoute("/", {
                title: t.context("title")`Notes`,
                component: async () => ({
                    default: () => <Shell content={content} inspector={inspector} />,
                }),
            }),
        ],
        component: async () => ({
            default: () => <Shell content={content} inspector={inspector} />,
        }),
    });
}

/** A shell whose server restarts while the app opens. */
const restarting = defineShell("restarting", DOWN, null);
/** A shell whose app refuses the person. */
const refused = defineShell("refused", DENIED, null);
/** A shell whose app opens at once. */
const running = defineShell("running", null, null);
/** A shell whose app opens without its inspector. */
const partial = defineShell("partial", null, DENIED);

/** The shells' roots, loaded. */
await Promise.all([restarting, refused, running, partial].map((view) => view.preload()));

/** Wait for a server that restarts, then show the app and its inspector by themselves. */
export const paneRestart = defineScenario({
    of: restarting,
    interaction: viewInteraction,
    name: "restart",
    layout: "fullscreen",
    render: () => <ViewContent view={restarting} />,
    when: [
        {
            wait: 100,
            then: [
                { count: { text: "Waiting for Destack…" }, is: 1 },
                { text: { css: "[data-slot=inspector]" }, is: "" },
            ],
        },
        // fail three more times, at most five seconds apart
        { wait: OUTAGE_RETRY.maximumInterval },
        { wait: OUTAGE_RETRY.maximumInterval },
        {
            wait: OUTAGE_RETRY.maximumInterval,
            then: [
                { count: { text: "Not available right now" }, is: 1 },
                { text: { css: "[data-slot=inspector]" }, is: "" },
            ],
        },
        { click: { role: "button", name: "Start server" } },
        {
            wait: 5000,
            then: [
                { count: { text: "Board" }, is: 1 },
                { count: { text: "Details" }, is: 1 },
                { count: { text: "Not available right now" }, is: 0 },
            ],
        },
    ],
});

/** Tell a refused app once, in the middle. */
export const paneRefused = defineScenario({
    of: refused,
    interaction: viewInteraction,
    name: "app",
    layout: "fullscreen",
    render: () => <ViewContent view={refused} />,
    then: [
        { count: { text: "No access" }, is: 1 },
        { text: { css: "[data-slot=inspector]" }, is: "" },
    ],
});

/** Tell a panel refused alone in its place, beside the app. */
export const paneRefusedPanel = defineScenario({
    of: partial,
    interaction: viewInteraction,
    name: "panel",
    layout: "fullscreen",
    render: () => <ViewContent view={partial} />,
    then: [
        { count: { text: "Board" }, is: 1 },
        { text: { css: "[data-slot=inspector] [data-slot=empty-title]" }, is: "No access" },
    ],
});

/** The menu the shell draws. */
const MENU = { css: "[data-slot=action-menu]:popover-open" };

/** Open the menu of one row after another. */
export const paneMenu = defineScenario({
    of: running,
    interaction: viewInteraction,
    name: "menu",
    layout: "fullscreen",
    render: () => <ViewContent view={running} />,
    when: [
        {
            click: { text: "Groceries" },
            button: "secondary",
            then: [
                { texts: MENU, is: ["Open Groceries"] },
                { style: "top", of: MENU, is: "64px" },
            ],
        },

        // open another while the first one is open
        {
            click: { text: "Reading list" },
            button: "secondary",
            then: [
                { texts: MENU, is: ["Open Reading list"] },
                { style: "top", of: MENU, is: "88px" },
            ],
        },

        // open one after closing the last
        { press: "Escape", then: [{ count: MENU, is: 0 }] },
        {
            click: { text: "Travel" },
            button: "secondary",
            then: [
                { texts: MENU, is: ["Open Travel"] },
                { style: "top", of: MENU, is: "112px" },
            ],
        },
        { press: "Escape", then: [{ count: MENU, is: 0 }] },
    ],
});
