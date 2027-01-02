import { Contact } from "@destack/access";
import type { ObjectAppearance } from "@destack/object";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { testSimulation } from "@destack/test/world";
import { t } from "@destack/locale";
import { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { ObjectReference, Scope } from "@destack/sync";
import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import { testHost } from "@destack/test/host";
import { type JsonObject, present } from "@destack/schema";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { createEffect, createMemo, createRoot, createSignal, flush } from "../solid/reactive.ts";
import { render, renderHook } from "../test/dom.ts";
import { MountRoot } from "../page/mount.ts";
import { PageWindow, type WindowSize } from "../page/window.ts";
import { SettingPreview } from "../setting/preview.ts";
import { palette } from "../declare/action.ts";
import { type ActionPage, ActionRegistry, ActionStatus } from "../page/action.ts";
import type { LocationChange, LocationState } from "../location/location.ts";
import { useSync, type SyncState } from "../scope/sync.ts";
import { defineStatus } from "../status/status.ts";
import {
    CallError,
    defineAction,
    type Keybinding,
    ObjectConnectionState,
    Place,
} from "@destack/object";
import { FrameChannel } from "./channel.ts";
import { Frame, FrameRegistry, type FrameSource, useFrames } from "./frame.ts";
import { framedMount } from "../test/frame.ts";
import {
    FRAME_FORMAT,
    type FrameDirection,
    type FrameEdge,
    FrameRefusal,
    type FrameAppearance,
    type FrameLifecycle,
    type FramePlacement,
    type HeaderInset,
    type FrameQuestion,
} from "./method.ts";
import type { FrameBadge } from "./badge.ts";
import { activate } from "../test/activation.ts";
import { PageAuthorization } from "../browser/authorization.ts";

/** A refused mutation the shell dismisses. */
const REFUSED = "01996ab0-0000-7000-8000-00000000000a";
/** The outbox of the frame's device. */
const OUTBOX = "01996ab0-0000-7000-8000-00000000000b";

/** The state of replicas that lost their network. */
const OFFLINE = ObjectConnectionState.offline(new Error("connection is unavailable"));

/** Where the test opens an object: in the pane beside, taking focus. */
const BESIDE: FramePlacement = "beside";

/** The list of tasks the framed app shows of another app. */
const TASKS = "/tasks/projects";

/** The status the framed app shows. */
const cursor = defineStatus({ name: "cursor", title: t`Cursor` });

/** The origin the framed app connects from. */
const APP_ORIGIN = "https://tasks.example.test";

/** The shell's keybinding opening its palette. */
const PALETTE: Keybinding = {
    action: { packageId: cursor.package.id, name: "palette" },
    key: ["mod+k"],
    mac: ["mod+k"],
    input: {},
    focus: "any",
};

/** The shell's palette opening, as the app asks for it. */
const OPENING = { action: PALETTE.action, input: {} };

/** The task the app shows. */
const TASK = ObjectReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-000000000009",
    type: "task",
    scope: "space-01996ab0-0000-7000-8000-000000000001",
    id: "task-01996ab0-0000-7000-8000-000000000002",
});

/** A question for a task's title. */
const QUESTION: FrameQuestion = {
    action: { packageId: TASK.packageId, name: "write" },
    values: {},
    title: null,
    asked: ["title"],
    anchor: null,
    isAgain: false,
};

/** A package that the person declines. */
const DECLINED = PackageId.parse("package-01996ab0-0000-7000-8000-00000000000d");

/** What the frame shows: the routes of the tasks. */
const ROUTES: FrameSource = { installation: "tasks", panel: null };

/** The answer the shell gives each prompt. */
const ANSWER = { values: { title: "Plan" }, again: null };

/** Frame an app, recording what the shell does for it, until the test ends. */
function frameApp(page: ActionPage | null = null) {
    const element = document.createElement("iframe");
    document.body.append(element);
    const closing = new AbortController();
    onTestFinished(() => {
        closing.abort();
        element.remove();
    });
    const navigated: { path: string; history: "push" | "replace"; state: LocationState | null }[] =
        [];
    const updated: { key: string; change: LocationChange }[] = [];
    const traversed: number[] = [];
    const opened: { object: ObjectReference; placement: FramePlacement }[] = [];
    const shown: { path: string; placement: FramePlacement }[] = [];
    const ran: { action: DeclarationReference; input: JsonObject }[] = [];
    const blurred: FrameDirection[] = [];
    const prompted: FrameQuestion[] = [];
    const typed: string[] = [];
    const added: PackageId[] = [];
    const shell = {
        added,
        navigated,
        updated,
        traversed,
        opened,
        shown,
        ran,
        blurred,
        prompted,
        typed,
    };
    const frame = new Frame({
        isOwn: false,
        path: () => undefined,
        send: () => undefined,
        add: async (id) => {
            shell.added.push(id);

            return id !== DECLINED;
        },
        page,
        navigate: (path, history, state) => void shell.navigated.push({ path, history, state }),
        update: (key, change) => void shell.updated.push({ key, change }),
        traverse: (delta) => void shell.traversed.push(delta),
        leave: () => {},
        open: (object, placement) => void shell.opened.push({ object, placement }),
        show: (path, placement) => void shell.shown.push({ path, placement }),
        run: (action, input) => void shell.ran.push({ action, input }),
        blur: (direction) => void shell.blurred.push(direction),
        prompt: async (question) => {
            shell.prompted.push(question);

            return ANSWER;
        },
        actions: async () => ({ actions: [], objects: [] }),
        principals: async () => [],
        start: () => {},
        toast: async () => "dismissed",
        dismiss: () => {},
        close: () => {},
        type: (text) => void shell.typed.push(text),
    });
    frame.forward([PALETTE]);
    frame.attach(
        element,
        closing.signal,
        TelemetryScope.of(import.meta.destack.package, testHost().telemetry).log,
    );

    return { element, frame, shell, closing };
}

/** Collect the message of each error reported until the test ends. */
function reported(): string[] {
    const messages: string[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        messages.push(Failure.of(error).message);
    });
    onTestFinished(() => report.mockRestore());

    return messages;
}

/** Open an app's channel to its shell from a window and origin, recording the shell's calls. */
function connect(
    source: Window | null,
    origin: string,
    signal: AbortSignal,
    format: string = FRAME_FORMAT.tag,
) {
    const { port1, port2 } = new MessageChannel();
    const data = { destack: "frame.connect", format };
    window.dispatchEvent(new MessageEvent("message", { data, source, origin, ports: [port2] }));

    return speak(port1, signal);
}

/** Speak to a shell as an app on a port, recording what it calls. */
function speak(port: MessagePort, signal: AbortSignal) {
    const keys: string[][] = [];
    const lifecycles: FrameLifecycle[] = [];
    const sizes: WindowSize[] = [];
    const insets: HeaderInset[] = [];
    const entries: { path: string; index: number }[] = [];
    const dismissed: string[] = [];
    const prompted: FrameQuestion[] = [];
    const entered: FrameEdge[] = [];
    const typed: string[] = [];
    const installations: FrameAppearance[] = [];
    const badges: Readonly<Record<string, FrameBadge>>[] = [];
    const running: Record<string, ActionStatus>[] = [];
    const asked: string[] = [];
    const appearances: { object: ObjectReference; appearance: ObjectAppearance | null }[] = [];
    const failed: { object: ObjectReference; message: string }[] = [];
    const previewed: { action: DeclarationReference; input: JsonObject | null }[] = [];
    const confirmations: (string | null)[] = [];
    const called = {
        keys,
        lifecycles,
        sizes,
        insets,
        entries,
        dismissed,
        prompted,
        entered,
        typed,
        installations,
        badges,
        running,
        asked,
        appearances,
        failed,
        previewed,
        confirmations,
    };
    const channel = new FrameChannel<"frame">(
        port,
        {
            "keybindings.forward": (set) =>
                void keys.push(set.keybindings.flatMap(({ key }) => key)),
            "setting.preview": () => {},
            "window.set": ({ size }) => void called.sizes.push(size),
            "navigation.entry": (entry) => void called.entries.push(entry),
            "confirmation.return": ({ confirmation }) =>
                void called.confirmations.push(confirmation),
            "action.follow": ({ action }) => void called.asked.push(`follow ${action.name}`),
            "action.unfollow": ({ action }) => void called.asked.push(`unfollow ${action.name}`),
            "action.set": ({ action, status }) =>
                void called.running.push({ [action.name]: status }),
            "action.preview": (shown) => void called.previewed.push(shown),
            "action.run": () => null,
            "focus.enter": ({ edge }) => void called.entered.push(edge),
            "focus.type": ({ text }) => void called.typed.push(text),
            "menu.follow": () => undefined,
            "menu.run": () => undefined,
            "menu.preview": () => undefined,
            "menu.create": () => null,
            "menu.command": () => "",
            "lifecycle.set": ({ state }) => void called.lifecycles.push(state),
            "header.set": (inset) => void called.insets.push(inset),
            "installation.set": (shown) => void called.installations.push(shown),
            "badges.set": ({ objects }) => void called.badges.push(objects),
            "appearance.set": (shown) => void called.appearances.push(shown),
            "appearance.fail": ({ object, failure }) =>
                void called.failed.push({ object, message: failure.message }),
            "sync.retry": () => null,
            "sync.dismiss": ({ id }) => {
                called.dismissed.push(id);

                return null;
            },
            "action.prompt": (question) => {
                called.prompted.push(question);

                return null;
            },
        },
        signal,
    );

    return { channel, called };
}

test("follow what a frame's own app says, and do what it asks of the shell", async () => {
    // connect the frame's focused app, and another window's
    const { element, frame, shell, closing } = frameApp();
    element.focus();
    const app = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    const other = connect(window, APP_ORIGIN, closing.signal);

    // say where the app is, what it shows, runs and needs, from both
    const item = {
        status: DeclarationReference.of(cursor),
        title: "Cursor",
        content: { text: "Ln 4" },
    };
    const action = {
        ...DeclarationReference.of(cursor),
        title: "Go",
        icon: "circle" as const,
        category: null,
        keybindings: [{ input: {}, title: "Go", shortcut: "g" }],
        creates: null,
    };
    app.channel.notify("navigation.navigate", {
        path: "/task-1",
        history: "push",
        state: {
            objects: { task: TASK },
            selection: [],
            focus: null,
            list: null,
            scroll: null,
            sections: [],
            details: null,
        },
    });
    await app.channel.request("navigation.update", { key: "list", change: { focus: TASK } });
    app.channel.notify("navigation.traverse", { delta: -1 });
    app.channel.notify("document.set", {
        title: "Ship v2",
        icon: null,
        object: TASK,
        creation: null,
    });
    app.channel.notify("actions.set", { actions: [action] });
    app.channel.notify("status.show", item);
    app.channel.notify("sync.set", {
        connection: OFFLINE,
        pull: { failing: {} },
        push: { waiting: { [OUTBOX]: 1 }, refusals: [], failing: null },
    });
    app.channel.notify("size.set", { height: 480 });
    app.channel.notify("cover.set", { isCovered: true });
    app.channel.notify("object.open", { object: TASK, placement: BESIDE });
    app.channel.notify("location.show", { path: TASKS, placement: BESIDE });
    await app.channel.request("action.run", OPENING);
    app.channel.notify("focus.leave", { direction: "forward" });
    other.channel.notify("sync.set", {
        connection: ObjectConnectionState.online,
        pull: { failing: {} },
        push: { waiting: {}, refusals: [], failing: null },
    });
    await frame.dismiss(REFUSED);

    // follow only the frame's own app, and tell it the shell's keybindings and its lifecycle
    await expect
        .poll(() => {
            flush();

            return {
                document: frame.document(),
                actions: frame.actions(),
                items: frame.statuses.entries(),
                sync: frame.sync(),
                size: frame.size(),
                isCovered: frame.isCovered(),
                shell,
                called: app.called,
            };
        })
        .toEqual({
            document: { title: "Ship v2", icon: null, object: TASK, creation: null },
            actions: [action],
            items: [item],
            sync: {
                connection: OFFLINE,
                pull: { failing: {} },
                push: { waiting: { [OUTBOX]: 1 }, refusals: [], failing: null },
            },
            size: 480,
            isCovered: true,
            shell: {
                added: [],
                navigated: [
                    {
                        path: "/task-1",
                        history: "push",
                        state: {
                            objects: { task: TASK },
                            selection: [],
                            focus: null,
                            list: null,
                            scroll: null,
                            sections: [],
                            details: null,
                        },
                    },
                ],
                updated: [{ key: "list", change: { focus: TASK } }],
                traversed: [-1],
                opened: [{ object: TASK, placement: BESIDE }],
                shown: [{ path: TASKS, placement: BESIDE }],
                ran: [OPENING],
                blurred: ["forward"],
                prompted: [],
                typed: [],
            },
            called: {
                keys: [["mod+k"]],
                lifecycles: ["active"],
                sizes: ["expanded"],
                insets: [{ start: 0, end: 0 }],
                entries: [],
                dismissed: [REFUSED],
                prompted: [],
                entered: [],
                typed: [],
                installations: [],
                badges: [{}],
                running: [],
                asked: [],
                appearances: [],
                failed: [],
                previewed: [],
                confirmations: [],
            },
        });
});

test("add a package through the shell", async () => {
    // ask for an added and a declined package
    const { element, shell, closing } = frameApp();
    const { channel } = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    const wanted = PackageId.parse(TASK.packageId);
    const answers = await Promise.all(
        [wanted, DECLINED].map((id) => channel.request("installation.add", { package: id })),
    );

    // expect the shell to decide each
    expect({ answers, added: shell.added }).toEqual({
        answers: [{ isAdded: true }, { isAdded: false }],
        added: [wanted, DECLINED],
    });
});

/** The status of a toggle that runs, turned on, with a value of its input. */
const RUNNING: ActionStatus = { isEnabled: true, isOn: true, values: { step: [2] } };

test("follow the page's actions from a panel", async () => {
    // run one action on the page around the panel
    const [enabled, setEnabled] = createSignal("go", { ownedWrite: true });
    const page = {
        status: ({ name }: DeclarationReference): ActionStatus =>
            name === enabled() ? RUNNING : ActionStatus.none,
        run: vi.fn(),
        setPreview: vi.fn(),
    };
    const { element, closing } = frameApp(page);
    const [go, stop] = ["go", "stop"].map((name) => ({
        ...DeclarationReference.of(cursor),
        name,
    }));
    const follow = (panel: ReturnType<typeof connect>) => {
        panel.channel.notify("action.follow", { action: present(go, "go") });
        panel.channel.notify("action.follow", { action: present(stop, "stop") });
    };

    // follow both, run the other on the page
    const first = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    follow(first);
    await vi.waitFor(() =>
        expect(first.called.running).toEqual([{ go: RUNNING }, { stop: ActionStatus.none }]),
    );
    setEnabled("stop");
    await vi.waitFor(() =>
        expect(first.called.running.slice(2)).toEqual([
            { go: ActionStatus.none },
            { stop: RUNNING },
        ]),
    );
    first.channel.notify("action.unfollow", { action: present(stop, "stop") });
    await first.channel.request("action.run", {
        action: present(stop, "stop"),
        input: { step: 1 },
    });
    setEnabled("go");
    await vi.waitFor(() => expect(first.called.running.slice(4)).toEqual([{ go: RUNNING }]));

    // follow again after a reload
    const second = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    follow(second);
    await vi.waitFor(() =>
        expect(second.called.running).toEqual([{ go: RUNNING }, { stop: ActionStatus.none }]),
    );
    expect(page.run.mock.calls).toEqual([[stop, { step: 1 }]]);
});

test("follow an app's action on a new channel", async () => {
    // read an action before the app connects
    const { element, frame, closing } = frameApp();
    const action = { ...DeclarationReference.of(cursor), name: "go" };
    const read: boolean[] = [];
    const [isRead, setRead] = createSignal(true, { ownedWrite: true });
    const dispose = createRoot((stop) => {
        createEffect(
            () => isRead() && frame.status(action).isEnabled,
            (isEnabled) => void read.push(isEnabled),
        );

        return stop;
    });
    onTestFinished(dispose);
    flush();

    // answer it on two channels, the first one's answer forgotten
    const first = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    first.channel.notify("action.set", { action, status: RUNNING });
    await vi.waitFor(() => expect(read).toEqual([false, true]));
    const second = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    await vi.waitFor(() => expect(read).toEqual([false, true, false]));
    await vi.waitFor(() => expect(second.called.asked).toEqual(["follow go"]));

    // stop with the last reader
    setRead(false);
    await vi.waitFor(() => expect(second.called.asked).toEqual(["follow go", "unfollow go"]));
});

/** The refusal of an action that an app cannot run in the shell. */
function denial(action: DeclarationReference | undefined): string {
    const key = DeclarationReference.key(present(action, "the action"));

    return `action '${key}' is forbidden: the app cannot run it in the shell`;
}

test("refuse an action of the shell to another app", async () => {
    // forward a keybinding, run an action on the page
    const [bound, own, other] = ["bound", "own", "other"].map((name) => ({
        ...DeclarationReference.of(cursor),
        name,
    }));
    const page = {
        status: ({ name }: DeclarationReference): ActionStatus =>
            name === "own" ? RUNNING : ActionStatus.none,
        run: vi.fn<ActionPage["run"]>(),
        setPreview: vi.fn(),
    };
    const { element, frame, shell, closing } = frameApp(page);
    frame.forward([{ ...PALETTE, action: present(bound, "bound"), input: { step: 1 } }]);
    const { channel } = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    const run = async (action: DeclarationReference | undefined, input: JsonObject) =>
        await channel
            .request("action.run", { action: present(action, "the action"), input })
            .catch((error: unknown) => Failure.of(error).message);

    // run each from a hidden tab
    const hidden = [
        await run(own, { step: 2 }),
        await run(bound, { step: 1 }),
        await run(palette.reference, {}),
    ];

    // run each in the focused app
    element.focus();
    const focused = [
        await run(bound, { step: 1 }),
        await run(bound, { step: 2 }),
        await run(palette.reference, {}),
        await run(other, {}),
    ];
    const read = await channel
        .request("actions.read", {})
        .catch((error: unknown) => Failure.of(error).message);

    expect({ hidden, focused, read, own: page.run.mock.calls, ran: shell.ran }).toEqual({
        hidden: [null, denial(bound), denial(palette.reference)],
        focused: [null, denial(bound), null, denial(other)],
        read: "action 'actions.read' is forbidden: the app cannot run it in the shell",
        own: [[own, { step: 2 }]],
        ran: [
            { action: bound, input: { step: 1 } },
            { action: palette.reference, input: {} },
        ],
    });
});

test("send action previews both ways", async () => {
    // preview from the panel and from the shell
    const page = {
        status: () => ActionStatus.none,
        run: vi.fn(),
        setPreview: vi.fn<ActionPage["setPreview"]>(),
    };
    const { element, frame, closing } = frameApp(page);
    const { channel, called } = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    const action = DeclarationReference.of(cursor);
    channel.notify("action.preview", { action, input: { step: 2 } });
    channel.notify("action.preview", { action, input: null });
    frame.previewAction(action, { step: 3 });
    await vi.waitFor(() => expect(called.previewed).toHaveLength(1));

    expect({ page: page.setPreview.mock.calls, app: called.previewed }).toEqual({
        page: [
            [action, { step: 2 }],
            [action, null],
        ],
        app: [{ action, input: { step: 3 } }],
    });
});

test("prompt across the frame both ways, its trigger's box moving with it", async () => {
    // set the frame at a known place in the window
    const { element, frame, shell, closing } = frameApp();
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 40, 400, 300));
    const app = connect(element.contentWindow, APP_ORIGIN, closing.signal);

    // prompt from the app beside a trigger, then from the shell, the app cancelling
    const asked = { ...QUESTION, anchor: { x: 10, y: 20, width: 30, height: 8 } };
    const answered = await app.channel.request("action.prompt", asked);
    const cancelled = await frame.prompt({
        ...QUESTION,
        anchor: { x: 110, y: 60, width: 30, height: 8 },
    });

    // move the box into the window going out, and into the app coming in
    expect({ answered, cancelled, shell: shell.prompted, app: app.called.prompted }).toEqual({
        answered: ANSWER,
        cancelled: null,
        shell: [{ ...QUESTION, anchor: { x: 110, y: 60, width: 30, height: 8 } }],
        app: [{ ...QUESTION, anchor: { x: 10, y: 20, width: 30, height: 8 } }],
    });
});

test("show an app each entry once, its objects too, and the last one again to its next document", async () => {
    // show an entry before the app connects, then two more, the last one twice
    const { element, frame, closing } = frameApp();
    frame.show({
        key: "entry-1",
        path: "/",
        index: 0,
        state: null,
        previous: null,
        type: "replace",
    });
    const first = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    await expect.poll(() => first.called.entries.length).toBe(1);
    frame.show({
        key: "entry-2",
        path: "/task-1",
        index: 1,
        state: {
            objects: { task: TASK },
            selection: [],
            focus: null,
            list: null,
            scroll: null,
            sections: [],
            details: null,
        },
        previous: null,
        type: "push",
    });
    frame.show({
        key: "entry-2",
        path: "/task-1?tab=activity",
        index: 1,
        state: null,
        previous: null,
        type: "replace",
    });
    frame.show({
        key: "entry-2",
        path: "/task-1?tab=activity",
        index: 1,
        state: null,
        previous: null,
        type: "replace",
    });

    // show the same entry with its looked up objects
    frame.show({
        key: "entry-2",
        path: "/task-1?tab=activity",
        index: 1,
        state: {
            objects: { task: TASK },
            selection: [],
            focus: null,
            list: null,
            scroll: null,
            sections: [],
            details: null,
        },
        previous: null,
        type: "replace",
    });
    await expect.poll(() => first.called.entries.length).toBe(4);

    // open the channel of the app's next document
    const next = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    await expect.poll(() => next.called.entries.length).toBe(1);

    expect({ first: first.called.entries, next: next.called.entries }).toEqual({
        first: [
            { key: "entry-1", path: "/", index: 0, state: null, previous: null, type: "replace" },
            {
                key: "entry-2",
                path: "/task-1",
                index: 1,
                state: {
                    objects: { task: TASK },
                    selection: [],
                    focus: null,
                    list: null,
                    scroll: null,
                    sections: [],
                    details: null,
                },
                previous: null,
                type: "push",
            },
            {
                key: "entry-2",
                path: "/task-1?tab=activity",
                index: 1,
                state: null,
                previous: null,
                type: "replace",
            },
            {
                key: "entry-2",
                path: "/task-1?tab=activity",
                index: 1,
                state: {
                    objects: { task: TASK },
                    selection: [],
                    focus: null,
                    list: null,
                    scroll: null,
                    sections: [],
                    details: null,
                },
                previous: null,
                type: "replace",
            },
        ],
        next: [
            {
                key: "entry-2",
                path: "/task-1?tab=activity",
                index: 1,
                state: {
                    objects: { task: TASK },
                    selection: [],
                    focus: null,
                    list: null,
                    scroll: null,
                    sections: [],
                    details: null,
                },
                previous: null,
                type: "replace",
            },
        ],
    });
});

test("show an app once it paints, hiding it again while its next document loads", async () => {
    // connect the frame's app, and read whether it shows before and after it paints
    const { element, frame, closing } = frameApp();
    const first = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    await expect.poll(() => first.called.lifecycles.length).toBe(1);
    flush();
    const shown = [frame.isShown()];
    first.channel.notify("content.show", {});
    await expect.poll(() => (flush(), frame.isShown())).toBe(true);
    shown.push(frame.isShown());

    // open the channel of the app's next document
    const next = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    await expect.poll(() => next.called.lifecycles.length).toBe(1);
    flush();
    shown.push(frame.isShown());

    expect(shown).toEqual([false, true, false]);
});

test("refuse a connect from another origin than the app's first", async () => {
    // connect the app, then its window again from another origin
    const { element, frame, closing } = frameApp();
    connect(element.contentWindow, APP_ORIGIN, closing.signal);
    const errors = reported();
    connect(element.contentWindow, "https://elsewhere.example.test", closing.signal);

    // expect the refusal reported, and shown on the frame
    const refused =
        "frame connect is invalid: 'https://elsewhere.example.test' is not the app's origin";
    flush();
    expect({ errors, failure: frame.failure()?.message }).toEqual({
        errors: [refused],
        failure: refused,
    });
});

test("refuse a connect in a format the shell does not speak", async () => {
    // connect the app in the format before the shell's oldest, then after its current
    const { element, frame, closing } = frameApp();
    const errors = reported();
    const older = `destack.view.frame/${FRAME_FORMAT.oldest - 1}`;
    const newer = `destack.view.frame/${FRAME_FORMAT.current + 1}`;
    connect(element.contentWindow, APP_ORIGIN, closing.signal, older);
    flush();
    const unsupported = frame.failure();
    connect(element.contentWindow, APP_ORIGIN, closing.signal, newer);
    flush();
    const conflict = frame.failure();

    // expect each named refusal, unreported, until the app connects in the shell's format
    connect(element.contentWindow, APP_ORIGIN, closing.signal);
    flush();
    expect({
        errors,
        unsupported: [unsupported?.reason, unsupported?.message],
        conflict: [conflict?.reason, conflict?.message],
        cleared: frame.failure(),
    }).toEqual({
        errors: [],
        unsupported: [
            "FRAME_FORMAT_UNSUPPORTED",
            `frame format '${older}' is not supported: older than the page reads`,
        ],
        conflict: [
            "FRAME_FORMAT_CONFLICT",
            `cannot connect app: frame format '${newer}' is newer than the page reads`,
        ],
        cleared: null,
    });
});

test("fail a view whose page shows no app, until the app connects", async () => {
    // tell of a refused page from the app's window, then connect the reloaded app
    const { element, frame, closing } = frameApp();
    const errors = reported();
    const failure = Failure.http("NOT_FOUND", "route of '/page-gone' not found");
    const data = { destack: "frame.fail", failure };
    const source = element.contentWindow;
    window.dispatchEvent(new MessageEvent("message", { data, source, origin: APP_ORIGIN }));
    flush();
    const shown = frame.failure();
    connect(element.contentWindow, APP_ORIGIN, closing.signal);
    flush();

    // expect the page's failure on the frame until the app connects
    expect({ errors, shown, cleared: frame.failure() }).toEqual({
        errors: [],
        shown: failure,
        cleared: null,
    });
});

test("fail a loaded page that never speaks to its shell, but not its blank one or one that starts", async () => {
    // load the frame's blank document, then a silent page of the app's origin, which the shell cannot read
    const { element, frame, closing } = frameApp();
    const source = element.contentWindow;
    element.dispatchEvent(new Event("load"));
    flush();
    const blank = frame.failure();
    Object.defineProperty(element, "contentDocument", { value: null });
    element.dispatchEvent(new Event("load"));
    flush();
    const silent = frame.failure()?.message;

    // load a page that starts and connects
    const start = { destack: "frame.start" };
    window.dispatchEvent(new MessageEvent("message", { data: start, source, origin: APP_ORIGIN }));
    connect(source, APP_ORIGIN, closing.signal);
    element.dispatchEvent(new Event("load"));
    flush();

    // fail the silent page alone, and clear the failure once the next page connects
    expect({ blank, silent, spoken: frame.failure() }).toEqual({
        blank: null,
        silent: "view is unavailable: the frame loaded a page that does not speak to its shell",
        spoken: null,
    });
});

test("set a mounted app's header room on its element at once", () => {
    // mount the app after the room is set
    const { frame, closing } = frameApp();
    const { log } = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);
    const into = document.createElement("div");
    const { port1 } = new MessageChannel();
    const room = () => [
        into.style.getPropertyValue("--destack-header-start"),
        into.style.getPropertyValue("--destack-header-end"),
    ];
    frame.setHeaderInset({ start: 96, end: 0 });
    frame.connect(port1, into, closing.signal, log);
    const first = room();

    // change the room
    frame.setHeaderInset({ start: 0, end: 32 });
    expect([first, room()]).toEqual([
        ["96px", "0px"],
        ["0px", "32px"],
    ]);
});

test("set the app's lifecycle, header inset and presentation once it opens a channel", async () => {
    // ask before the app connects, then connect it
    const { element, frame, closing } = frameApp();
    frame.setLifecycle("hidden");
    frame.setHeaderInset({ start: 96, end: 0 });
    frame.setInstallation({ title: "Tasks", icon: { icon: "square-check" } });
    const app = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    await expect.poll(() => app.called.lifecycles).toEqual(["hidden"]);
    frame.setLifecycle("active");

    // tell a changed inset once, the same inset again not at all
    frame.setHeaderInset({ start: 96, end: 32 });
    frame.setHeaderInset({ start: 96, end: 32 });

    // tell a renamed app once, the same app again not at all
    frame.setInstallation({ title: "Launch", icon: { emoji: "🚀" } });
    frame.setInstallation({ title: "Launch", icon: { emoji: "🚀" } });

    await expect
        .poll(() => app.called)
        .toEqual({
            keys: [["mod+k"]],
            lifecycles: ["hidden", "active"],
            sizes: ["expanded"],
            insets: [
                { start: 96, end: 0 },
                { start: 96, end: 32 },
            ],
            entries: [],
            dismissed: [],
            prompted: [],
            entered: [],
            typed: [],
            installations: [
                { title: "Tasks", icon: { icon: "square-check" } },
                { title: "Launch", icon: { emoji: "🚀" } },
            ],
            badges: [{}],
            running: [],
            asked: [],
            appearances: [],
            failed: [],
            previewed: [],
            confirmations: [],
        });
});

test("fail an action of an app that does not open", async () => {
    // run an action before the app's page tells of its failure
    const { element, frame } = frameApp();
    const action = DeclarationReference.parse({ packageId: TASK.packageId, name: "open" });
    const run = refusal(frame.run(action, {}));
    const failure = Failure.http("NOT_FOUND", "route of '/page-gone' not found");
    const data = { destack: "frame.fail", failure };
    const source = element.contentWindow;
    window.dispatchEvent(new MessageEvent("message", { data, source, origin: APP_ORIGIN }));
    flush();

    expect(await run).toEqual(["NOT_FOUND", "NOT_FOUND", "route of '/page-gone' not found"]);
});

test("enter the app at once when shown, else once it shows", async () => {
    // ask for the focus before the app connects, then connect it and show it
    const { element, frame, shell, closing } = frameApp();
    const registry = new FrameRegistry(
        new ActionRegistry(),
        new SettingPreview(),
        new PageWindow(
            () => "expanded",
            () => 0,
        ),
        testHost(),
    );
    renderHook(() => registry.adopt(frame, ROUTES, closing.signal));
    frame.focus("first");
    const app = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    await expect.poll(() => app.called.lifecycles).toEqual(["active"]);
    const waited = [...app.called.entered];
    app.channel.notify("content.show", {});
    await expect.poll(() => app.called.entered).toEqual(["first"]);

    // type into the app and take its forwarded keys
    frame.type("off");
    app.channel.notify("keys.forward", { text: "s" });
    await expect.poll(() => [app.called.typed, shell.typed]).toEqual([["off"], ["s"]]);

    // ask again while it shows
    frame.focus("last");
    await expect.poll(() => app.called.entered).toEqual(["first", "last"]);

    // enter nothing before the app shows, then each edge in turn
    expect({ waited, focused: document.activeElement }).toEqual({ waited: [], focused: element });
});

test("tell each framed app the window's size, and each change", async () => {
    // adopt an app's frame in a view told of a tablet's window, then of a phone's
    const { element, frame, closing } = frameApp();
    const app = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    const pageWindow = new PageWindow(
        () => "medium",
        () => 0,
    );
    const registry = new FrameRegistry(
        new ActionRegistry(),
        new SettingPreview(),
        pageWindow,
        testHost(),
    );
    renderHook(() => registry.adopt(frame, ROUTES, closing.signal));
    flush();
    await expect.poll(() => app.called.sizes.at(-1)).toBe("medium");
    pageWindow.follow("compact", 34, false);
    flush();
    await expect.poll(() => app.called.sizes.at(-1)).toBe("compact");
});

test("list a view's frames until they go", () => {
    // adopt two frames, then let the first go
    const registry = new FrameRegistry(
        new ActionRegistry(),
        new SettingPreview(),
        new PageWindow(
            () => "expanded",
            () => 0,
        ),
        testHost(),
    );
    const { frame: going } = frameApp();
    const { frame: staying } = frameApp();
    const leaving = new AbortController();
    renderHook(() => {
        registry.adopt(going, ROUTES, leaving.signal);
        registry.adopt(staying, ROUTES, new AbortController().signal);
    });
    flush();
    const before = registry.frames();
    leaving.abort();
    flush();

    expect({ before, after: registry.frames() }).toEqual({
        before: [going, staying],
        after: [staying],
    });
});

test("show the parts of an app together", () => {
    // show an app in three parts beside another app
    const registry = new FrameRegistry(
        new ActionRegistry(),
        new SettingPreview(),
        new PageWindow(
            () => "expanded",
            () => 0,
        ),
        testHost(),
    );
    const parts = ["routes", "navigation", "inspector"].map(() => frameApp().frame);
    const [routes, navigation, inspector] = parts;
    const { frame: other } = frameApp();
    const { signal } = new AbortController();
    renderHook(() => {
        parts.forEach((frame, index) =>
            registry.adopt(frame, { ...ROUTES, panel: index === 0 ? null : "panel" }, signal),
        );
        registry.adopt(other, { installation: "pages", panel: null }, signal);
    });
    const read = () => {
        flush();

        return [...parts, other].map((frame) => frame.isShown());
    };

    // reveal the parts one by one, the last failing
    const { log } = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);
    routes?.reveal();
    other.reveal();
    const first = read();
    navigation?.reveal();
    const second = read();
    inspector?.fail(Failure.http("FORBIDDEN", "view is forbidden"), log);
    const all = read();

    // open one again
    navigation?.hide();
    const again = read();
    expect({ first, second, all, again }).toEqual({
        first: [false, false, false, true],
        second: [false, false, false, true],
        all: [true, true, false, true],
        again: [true, false, false, true],
    });
});

test("forward changed keybindings alone to each frame", () => {
    // adopt two frames beside an action with a key
    const mark = defineAction({
        name: "mark",
        title: t`Mark`,
        icon: "circle",
        keybinding: "mod+k",
    });
    const move = defineAction({
        name: "move",
        title: t`Move`,
        icon: "circle",
        keybinding: "mod+m",
    });
    const actions = new ActionRegistry();
    actions.handle(mark, { run: () => undefined });
    const forwarded: [string, string[]][] = [];
    renderHook(() => {
        const registry = new FrameRegistry(
            actions,
            new SettingPreview(),
            new PageWindow(
                () => "expanded",
                () => 0,
            ),
            testHost(),
        );
        for (const name of ["first", "second"]) {
            const { frame } = frameApp();
            vi.spyOn(frame, "forward").mockImplementation(
                (keybindings) => void forwarded.push([name, keybindings.flatMap(({ key }) => key)]),
            );
            registry.adopt(frame, ROUTES, new AbortController().signal);
        }
    });
    flush();

    // place an object, which leaves the keys as they are, then handle another action
    actions.place(() => Place.current(TASK));
    flush();
    actions.handle(move, { run: () => undefined });
    flush();

    expect(forwarded).toEqual([
        ["first", ["mod+k"]],
        ["second", ["mod+k"]],
        ["first", ["mod+k", "mod+m"]],
        ["second", ["mod+k", "mod+m"]],
    ]);
});

test("forward an app's confirmation", async () => {
    // request a sign-in from the app on its page
    activate(true);
    const tab = new BrowserSimulation(testSimulation(), { url: `${APP_ORIGIN}/board` }).environment(
        "page",
    );
    const id = "3f0c5a52-7f0e-4c53-9d0e-6f1f0f6f3a11";
    const show = (installation: string) => {
        const { element, frame, closing } = frameApp();
        const authorization = new PageAuthorization(APP_ORIGIN, null, "home", tab);
        authorization.navigate();
        frame.authorize(authorization, installation);

        return connect(element.contentWindow, APP_ORIGIN, closing.signal);
    };
    const app = show("tasks");
    app.channel.notify("confirmation.request", { request: { assurance: "2", confirmation: id } });
    const { navigation } = tab;
    await expect.poll(() => new URL(navigation.currentEntry.url).search).not.toBe("");
    const left = navigation.currentEntry.url;

    // return to the page, which shows the app again
    navigation.navigate(`${APP_ORIGIN}/board?confirmation=${id}`);
    const returned = show("tasks");
    await expect.poll(() => returned.called.confirmations.length).toBe(1);

    expect({ left, confirmations: returned.called.confirmations }).toEqual({
        left: `${APP_ORIGIN}/.destack/request?assurance=2&confirmation=${id}&installation=tasks&return=%2Fboard`,
        confirmations: [id],
    });
});

test("forward the keybindings on beside a place that fails, which its part shows", () => {
    // place the task while its part finds it, with a key to mark it
    const errors = vi.spyOn(console, "error");
    onTestFinished(() => errors.mockRestore());
    const mark = defineAction({
        name: "mark",
        title: t`Mark`,
        icon: "circle",
        keybinding: "mod+k",
    });
    const actions = new ActionRegistry();
    actions.handle(mark, { run: () => undefined });
    const registry = new FrameRegistry(
        actions,
        new SettingPreview(),
        new PageWindow(
            () => "expanded",
            () => 0,
        ),
        testHost(),
    );
    const { frame } = frameApp();
    const forwarded: string[][] = [];
    vi.spyOn(frame, "forward").mockImplementation(
        (keybindings) => void forwarded.push(keybindings.flatMap(({ key }) => key)),
    );
    const [isFound, setFound] = createSignal(true);
    let unplace: (() => void) | undefined;
    renderHook(() => {
        const found = createMemo(() => {
            if (!isFound()) {
                throw CallError.http("NOT_FOUND", { message: "task not found" });
            }

            return TASK;
        });
        unplace = actions.place(() => Place.current(found()));
        registry.adopt(frame, ROUTES, new AbortController().signal);
    });
    flush();

    // lose the task, then take its part away
    setFound(false);
    flush();
    unplace?.();
    flush();

    // expect the keys again once the part goes, with no error logged
    expect({ forwarded, errors: errors.mock.calls }).toEqual({
        forwarded: [["mod+k"], ["mod+k"]],
        errors: [],
    });
});

test("follow a toast's button until the app dismisses it", async () => {
    const { frame, element, closing } = frameApp();
    const { channel } = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    const toast = {
        id: "note",
        type: "default",
        icon: "archive",
        title: "Archived",
        description: null,
        isLasting: false,
    } as const;

    // show one without a button, then one with it, which the shell answers at once
    await channel.request("toast.show", { ...toast, button: null });
    const plain = frame.isOffering();
    await channel.request("toast.show", { ...toast, button: "Undo" });
    const answered = frame.isOffering();

    // dismiss it once the button ran
    channel.notify("toast.dismiss", { id: "note" });
    await vi.waitFor(() => expect(frame.isOffering()).toBe(false));

    expect({ plain, answered }).toEqual({ plain: false, answered: true });
});

test("follow an object past the owner that created the frame", async () => {
    // create the frame under an owner of its own
    let app: ReturnType<typeof frameApp> | undefined;
    const dispose = createRoot((stop) => {
        app = frameApp();

        return stop;
    });
    const { element, frame, closing } = present(app, "the framed app");

    // show it in a view whose space does not open yet
    const opening = Promise.withResolvers<never>();
    const Framing = () => {
        useFrames()().adopt(frame, ROUTES, closing.signal);

        return null;
    };
    render(() => (
        <MountRoot mount={{ ...framedMount(null), host: null, open: () => opening.promise }}>
            <Framing />
        </MountRoot>
    ));
    const { channel, called } = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    channel.notify("appearance.follow", { objects: [TASK] });
    await expect.poll(() => called.lifecycles).toEqual(["active"]);

    // end the creating owner, then fail the space
    dispose();
    opening.reject(new Error("space is unavailable: closed"));
    await expect
        .poll(() => called.failed)
        .toEqual([{ object: TASK, message: "space is unavailable: closed" }]);
});

test("look a contact up for a mounted app", async () => {
    // show a framed and a mounted app in a view that counts the scopes it opens
    const opened: string[] = [];
    const open = async (scope: string) => {
        opened.push(scope);

        return await new Promise<never>(() => {});
    };
    const framed = frameApp();
    const mounted = frameApp();
    const { signal } = mounted.closing;
    const Framing = () => {
        useFrames()().adopt(framed.frame, ROUTES, framed.closing.signal);
        useFrames()().adopt(mounted.frame, { ...ROUTES, panel: "lists" }, signal);

        return null;
    };
    render(() => (
        <MountRoot mount={{ ...framedMount(null), host: null, open }}>
            <Framing />
        </MountRoot>
    ));

    // follow a contact in the framed app
    const object = Contact.subject(Contact.email("mira@example.org"));
    const app = connect(framed.element.contentWindow, APP_ORIGIN, framed.closing.signal);
    app.channel.notify("appearance.follow", { objects: [object] });
    await expect
        .poll(() => app.called.appearances)
        .toEqual([{ object, appearance: null, path: null }]);
    expect(opened).toEqual([]);

    // follow it in the mounted app
    const { log } = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);
    const { port1, port2 } = new MessageChannel();
    mounted.frame.connect(port1, document.createElement("div"), signal, log);
    const other = speak(port2, signal);
    other.channel.notify("appearance.follow", { objects: [object] });
    await expect
        .poll(() => other.called.appearances)
        .toEqual([{ object, appearance: null, path: null }]);
    await expect.poll(() => opened).toEqual([Scope.universe.id]);
});

test("join a framed app's sync with its view's once, and dismiss its refusal in the app", async () => {
    // follow the sync of a view framing an app twice
    const { element, frame, closing } = frameApp();
    const panel = frameApp();
    let sync: SyncState | undefined;
    const Framing = () => {
        useFrames()().adopt(frame, ROUTES, closing.signal);
        useFrames()().adopt(panel.frame, { ...ROUTES, panel: "lists" }, panel.closing.signal);
        sync = useSync();

        return null;
    };
    render(() => (
        <MountRoot mount={{ ...framedMount(null), host: null }}>
            <Framing />
        </MountRoot>
    ));

    // let the app tell of a change waiting and one its home refused
    const refused = FrameRefusal.parse({
        id: REFUSED,
        calls: [],
        error: {
            code: "NOT_FOUND",
            reason: "OBJECT_NOT_FOUND",
            domain: "@destack/object",
            message: "task not found",
        },
        title: "Rename task",
        text: "",
    });
    const app = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    const panelApp = connect(panel.element.contentWindow, APP_ORIGIN, panel.closing.signal);
    const told = {
        connection: OFFLINE,
        pull: { failing: {} },
        push: { waiting: { [OUTBOX]: 1 }, refusals: [refused], failing: null },
    };
    app.channel.notify("sync.set", told);
    panelApp.channel.notify("sync.set", told);
    const joined = present(sync, "the view's sync");

    // show the device's changes once
    await expect.poll(() => joined.sync()).toEqual(told);

    // dismiss the refusal in each frame listing it
    await joined.dismiss(REFUSED);
    expect([app.called.dismissed, panelApp.called.dismissed]).toEqual([[REFUSED], [REFUSED]]);
});

test("reuse links across mounts", async () => {
    // load a stylesheet and a modulepreload through one registry
    const registry = new FrameRegistry(
        new ActionRegistry(),
        new SettingPreview(),
        new PageWindow(
            () => "expanded",
            () => 0,
        ),
        testHost(),
    );
    const first = new AbortController();
    const loading = Promise.all([
        registry.load("stylesheet", `${APP_ORIGIN}/reuse.css`, first.signal),
        registry.load("modulepreload", `${APP_ORIGIN}/reuse.js`, first.signal),
    ]);
    const sheetLink = present(
        document.head.querySelector<HTMLLinkElement>(`link[href="${APP_ORIGIN}/reuse.css"]`),
        "the stylesheet link",
    );
    const moduleLink = present(
        document.head.querySelector<HTMLLinkElement>(`link[href="${APP_ORIGIN}/reuse.js"]`),
        "the modulepreload link",
    );
    const sheet = { disabled: false };
    Object.defineProperty(sheetLink, "sheet", { value: sheet, configurable: true });
    sheetLink.dispatchEvent(new Event("load"));
    moduleLink.dispatchEvent(new Event("load"));
    await loading;

    // expect a disabled stylesheet and both links once the view leaves
    first.abort();
    const count = () =>
        document.head.querySelectorAll(
            `link[href="${APP_ORIGIN}/reuse.css"], link[href="${APP_ORIGIN}/reuse.js"]`,
        ).length;
    expect({ disabledAfterUnmount: sheet.disabled, linksAfterUnmount: count() }).toEqual({
        disabledAfterUnmount: true,
        linksAfterUnmount: 2,
    });

    // expect the same links for the next view, the stylesheet enabled
    const second = new AbortController();
    await Promise.all([
        registry.load("stylesheet", `${APP_ORIGIN}/reuse.css`, second.signal),
        registry.load("modulepreload", `${APP_ORIGIN}/reuse.js`, second.signal),
    ]);
    expect({ disabledAfterRemount: sheet.disabled, linksAfterRemount: count() }).toEqual({
        disabledAfterRemount: false,
        linksAfterRemount: 2,
    });
    second.abort();
    sheetLink.remove();
    moduleLink.remove();
});
