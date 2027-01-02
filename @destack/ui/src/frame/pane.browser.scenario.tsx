import { principal, through } from "@destack/access";
import { SessionToken } from "@destack/package";
import { OUTAGE_RETRY } from "@destack/environment";
import { Failure } from "@destack/error";
import { argument, plural, t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import {
    defineAction,
    defineObject,
    field,
    Place,
    presentable,
    revision,
    tag,
    tagging,
} from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import {
    createSignal,
    For,
    type JSX,
    placeAt,
    Portal,
    untrack,
    useClient,
    useMount,
    useQuery,
    ViewContent,
    type ViewMount,
    ViewMountContext,
} from "@destack/view";
import { defineRoute, defineView, ViewAddress } from "@destack/view/declare";
import {
    Frame,
    FrameChannel,
    type FrameHandlers,
    type FrameShell,
    ShellRoot,
} from "@destack/view/frame";
import { viewInteraction } from "@destack/view/scenario";
import { SettingPreview, SettingPreviewContext } from "@destack/view/setting";
import { ActionMenu } from "../action/index.ts";
import { Button } from "../button/index.ts";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogFooter,
    DialogTitle,
    DialogTrigger,
} from "../dialog/index.ts";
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
    send: () => undefined,
    add: async () => await Promise.resolve(false),
    page: null,
    navigate: () => {},
    update: () => {},
    traverse: () => {},
    leave: () => {},
    open: () => {},
    path: () => undefined,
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
    /** Aborts once the app goes. */
    readonly signal: AbortSignal;
}

/** An action the app defines, which opens a row. */
const openRow = defineAction({
    name: "board.openRow",
    title: t.context("action")`Open`,
    icon: "folder-open",
});

/** The app's rows. */
const ROWS = ["Groceries", "Reading list", "Travel"];

/** A chore with tags. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: [principal.space],
        attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
        fields: {
            /** What to do. */
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [presentable({ title: "title" })],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** Open a row's menu in the shell, at the row. */
async function openMenu(
    channel: FrameChannel<"frame">,
    row: string,
    element: HTMLElement,
): Promise<void> {
    const { x, y, width, height } = element.getBoundingClientRect();
    await channel.request("overlay.show", {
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
                    isMain: false,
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
    /** Render the rows of the app. */
    readonly rows: (app: App) => JSX.Element;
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
            const refusal = host.panel === null ? null : untrack(() => properties.inspector);
            if (refusal !== null) {
                new FrameChannel(host.port, LEFT, signal).notify("failure.show", refusal);
            }
            // draw any other app
            else {
                setApps((before) => [...before, { host, signal }]);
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
                        {app.host.panel === null ? properties.rows(app) : Details(app)}
                    </Portal>
                )}
            </For>
        </ViewMountContext>
    );
}

/** Show an app's content, reading its side of the channel. */
function connect({ host, signal }: App): FrameChannel<"frame"> {
    const channel = new FrameChannel(host.port, LEFT, signal);
    channel.notify("content.show", {});

    return channel;
}

/** Render the app's inspector. */
function Details(app: App): JSX.Element {
    connect(app);

    return <p>Details</p>;
}

/** Render rows that open a menu of the app's own. */
function Rows(app: App): JSX.Element {
    const channel = connect(app);

    return (
        <>
            <p>Board</p>
            <For each={ROWS}>
                {(row) => (
                    <p
                        onContextMenu={(event) => {
                            event.preventDefault();
                            openMenu(channel, row, event.currentTarget).catch(reportError);
                        }}
                    >
                        {row}
                    </p>
                )}
            </For>
        </>
    );
}

/** Render the chores with the menu of the objects' actions. */
function Chores(app: App): JSX.Element {
    // read the chores
    const client = useClient({ chore });
    const found = useQuery(() => client.chore.findMany({}));

    // preview settings apart from the shell on the same page
    const preview = new SettingPreview();

    return (
        <SettingPreviewContext value={preview}>
            <ShellRoot host={app.host}>
                <For each={found()}>
                    {(row) => (
                        <p
                            ref={placeAt(() =>
                                Place.selected([chore.reference(row.scope, row.id)]),
                            )}
                        >
                            {row.title}
                        </p>
                    )}
                </For>
                <ActionMenu />
            </ShellRoot>
        </SettingPreviewContext>
    );
}

/** Render a button that opens a dialog of the app. */
function Draft(app: App): JSX.Element {
    const preview = new SettingPreview();

    return (
        <SettingPreviewContext value={preview}>
            <ShellRoot host={app.host}>
                <Dialog>
                    <DialogTrigger>New chore</DialogTrigger>
                    <DialogContent>
                        <DialogTitle>New chore</DialogTitle>
                        <DialogFooter>
                            <DialogClose>Cancel</DialogClose>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </ShellRoot>
        </SettingPreviewContext>
    );
}

/** Define a view that shows an app in a shell, whose server first refuses it. */
function defineShell(
    name: string,
    content: Failure | null,
    inspector: Failure | null,
    rows: (app: App) => JSX.Element = Rows,
) {
    const Root = () => <Shell content={content} inspector={inspector} rows={rows} />;

    return defineView({
        name,
        title: t.context("title")`Notes`,
        objects: [chore, tag, tagging, revision],
        routes: [
            defineRoute("/", {
                title: t.context("title")`Notes`,
                component: async () => ({ default: Root }),
            }),
        ],
        component: async () => ({ default: Root }),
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
/** A shell whose app lists chores. */
const listing = defineShell("listing", null, null, Chores);
/** A shell whose app opens a dialog. */
const drafting = defineShell("drafting", null, null, Draft);

/** The shells' roots, loaded. */
await Promise.all(
    [restarting, refused, running, partial, listing, drafting].map((view) => view.preload()),
);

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

/** Dim the whole window around a dialog of a mounted app. */
export const paneDialog = defineScenario({
    of: drafting,
    interaction: viewInteraction,
    name: "dialog",
    layout: "fullscreen",
    render: () => <ViewContent view={drafting} />,
    when: [
        {
            click: { role: "button", name: "New chore" },
            then: [
                { count: { role: "dialog" }, is: 1 },
                { count: { css: "[data-slot=frame-scrim]:popover-open" }, is: 0 },
            ],
        },
        {
            click: { role: "button", name: "Cancel" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
});

/** Open the menu of a chore, which offers to remove a tag once it has one. */
export const paneObjectMenu = defineScenario({
    of: listing,
    interaction: viewInteraction,
    name: "objectMenu",
    layout: "fullscreen",
    render: () => <ViewContent view={listing} />,
    when: [
        { call: "tag.create", as: "owner", input: { name: "Home", color: "blue" }, bind: "home" },
        { call: "chore.create", as: "owner", input: { title: "Sweep" } },
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Mop", taggings: [{ id: "$home.id" }] },
        },
        {
            click: { text: "Sweep" },
            button: "secondary",
            then: [{ count: { role: "menuitem", name: "Remove tag", disabled: true }, is: 1 }],
        },
        { press: "Escape", then: [{ count: MENU, is: 0 }] },
        {
            click: { text: "Mop" },
            button: "secondary",
            then: [{ count: { role: "menuitem", name: "Remove tag", disabled: false }, is: 1 }],
        },
        { press: "Escape", then: [{ count: MENU, is: 0 }] },
    ],
});
