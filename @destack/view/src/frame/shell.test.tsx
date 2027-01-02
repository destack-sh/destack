import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { testSimulation } from "@destack/test/world";
import { PageAuthorization } from "../browser/authorization.ts";
import { activate } from "../test/activation.ts";
import type { ConfirmationRequest } from "../declare/confirmation.ts";
import { Failure } from "@destack/error";
import { ObjectPermalink } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { testHost } from "@destack/test/host";
import { t } from "@destack/locale";
import { type JsonObject, present, schema } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { defineAction, Place } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { type ActionQuestion, ActionRegistry, ActionStatus } from "../page/action.ts";
import { palette, undo } from "../declare/action.ts";
import type { LocationState } from "../location/location.ts";
import type { Keybinding } from "@destack/object";
import { FrameChannel } from "./channel.ts";
import { Frame } from "./frame.ts";
import type { FramePlacement, FrameQuestion, FrameToast } from "./method.ts";
import { MemoryNavigation } from "@destack/environment/browser";
import { copyLink, peek, Shell, ShellContext } from "./shell.tsx";
import { ViewBoundary } from "../page/mount.ts";
import { ViewErroredContext } from "../page/context.ts";
import { Errored } from "../solid/flow.ts";
import { render } from "../test/index.ts";
import { PageWindow } from "../page/window.ts";
import { SettingPreview } from "../setting/preview.ts";
import { createEffect, createMemo, createRoot, flush, NotReadyError } from "../solid/reactive.ts";

/** Where the test opens an object: in the pane beside, taking focus. */
const BESIDE: FramePlacement = "beside";

/** Where a peek opens an object: in the pane beside, focus staying in the list. */
const PEEKED: FramePlacement = "besideBackground";

/** The task the shell moves the app to. */
const TASK = ObjectReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-000000000009",
    type: "task",
    scope: "space-01996ab0-0000-7000-8000-000000000001",
    id: "task-01996ab0-0000-7000-8000-000000000002",
});

/** A note beside the task, of the same app. */
const NOTE = ObjectReference.parse({
    ...TASK,
    type: "note",
    id: "note-01996ab0-0000-7000-8000-000000000003",
});

/** Write a task, asking its title. */
const write = defineAction({
    name: "write",
    title: t`Write`,
    icon: "circle",
    input: { title: schema.string() },
});

/** Mark a task. */
const mark = defineAction({ name: "mark", title: t`Mark`, icon: "circle" });

/** Inspect a task. */
const inspect = defineAction({ name: "inspect", title: t`Inspect`, icon: "circle" });

/** The answer the shell gives each prompt. */
const ANSWER = { values: { title: "Plan" }, again: null };

/** Bind a shortcut to an action of the shell. */
function shellKey(key: string, name: string): Keybinding {
    return {
        action: { packageId: TASK.packageId, name },
        key: [key],
        mac: [key],
        input: {},
        focus: "page",
    };
}

/** Type a key in the app's window, false if a listener took it. */
function type(key: string): boolean {
    return window.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
}

/** Ignore a call the test does not follow. */
function ignore(): undefined {
    return undefined;
}

/** Open an app's shell on a page's actions, taking its connect as the page framing it does. */
async function connect(actions: ActionRegistry, panel: string | null = null) {
    // take the port the shell sends its parent, closing both ends after the test
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const { signal } = closing;
    const connected = Promise.withResolvers<MessagePort>();
    const { parent } = window;
    const posting = parent.postMessage.bind(parent);
    onTestFinished(() => void (parent.postMessage = posting));
    parent.postMessage = (_message: unknown, _origin: unknown, transfer?: Transferable[]) => {
        const [port] = transfer ?? [];
        if (port instanceof MessagePort) {
            connected.resolve(port);
        }
    };
    const preview = new SettingPreview();
    const pageWindow = new PageWindow(
        () => "compact",
        () => 0,
    );
    const shell = new Shell(
        { kind: "frame", origin: "https://home.example.test", category: "main", panel },
        { root: "/main" },
        actions,
        preview,
        pageWindow,
        { navigation: new MemoryNavigation("https://tasks.example.test/main") },
        signal,
    );

    // answer as the shell, following the objects the app opens and the keybindings it runs there
    const opened: { readonly object: ObjectReference; readonly placement: FramePlacement }[] = [];
    const ran: { action: DeclarationReference; input: JsonObject }[] = [];
    const navigated: {
        readonly path: string;
        readonly history: "push" | "replace";
        readonly state: LocationState | null;
    }[] = [];
    const requests: ConfirmationRequest[] = [];
    const traversed: number[] = [];
    const prompted: FrameQuestion[] = [];
    const toasted: (FrameToast | string)[] = [];
    const failed: Failure[] = [];
    const forwarded: string[] = [];
    const followed: ObjectReference[] = [];
    const asked: string[] = [];
    const isOpened = Promise.withResolvers<void>();
    const channel = new FrameChannel<"shell">(
        await connected.promise,
        {
            "transfer.send": () => undefined,
            "installation.add": () => ({ isAdded: false }),
            "navigation.navigate": (move) => void navigated.push(move),
            "navigation.traverse": ({ delta }) => void traversed.push(delta),
            "navigation.update": () => undefined,
            "navigation.leave": ignore,
            "confirmation.request": ({ request }) => void requests.push(request),
            "document.set": ignore,
            "location.show": ignore,
            "object.open": (open) => {
                opened.push(open);
                isOpened.resolve();
            },
            "actions.set": ignore,
            "action.follow": ({ action }) => void asked.push(action.name),
            "action.unfollow": ignore,
            "action.set": ignore,
            "action.preview": ignore,
            "action.run": (run) => {
                ran.push(run);

                return null;
            },
            "focus.leave": ignore,
            "keys.forward": ({ text }) => void forwarded.push(text),
            "keys.escape": ignore,
            "cover.set": ignore,
            "size.set": ignore,
            "status.show": ignore,
            "status.hide": ignore,
            "toast.show": async (toast) => {
                toasted.push(toast);

                return { outcome: "pressed" };
            },
            "toast.dismiss": ({ id }) => void toasted.push(id),
            "sync.set": ignore,
            "content.show": ignore,
            "failure.show": (failure) => void failed.push(failure),
            "actions.read": () => ({ actions: [], objects: [] }),
            "principals.read": () => ({ principals: [] }),
            "appearance.follow": ({ objects }) => {
                // answer each follow at once, as an app that cannot read the object does
                followed.push(...objects);
                for (const object of objects) {
                    channel.notify("appearance.set", { object, appearance: null, path: null });
                }
            },
            "appearance.unfollow": () => undefined,
            "action.start": ignore,
            "frame.close": ignore,
            "overlay.show": () => null,
            "overlay.set": ignore,
            "menu.input": ignore,
            "action.prompt": (question) => {
                prompted.push(question);

                return ANSWER;
            },
        },
        signal,
    );

    return {
        asked,
        shell,
        channel,
        opened,
        requests,
        ran,
        navigated,
        traversed,
        prompted,
        toasted,
        failed,
        forwarded,
        followed,
        preview,
        pageWindow,
        isOpened: isOpened.promise,
    };
}

test("request a confirmation of the shell", async () => {
    // refuse an elevated call of the app in the person's gesture
    activate(true);
    const { shell, channel, requests } = await connect(new ActionRegistry());
    const simulation = testSimulation();
    const tab = new BrowserSimulation(simulation).environment("page");
    const authorization = new PageAuthorization("https://tasks.example.test", null, "tasks", tab);
    shell.authorize(authorization);
    authorization.forward({ assurance: "2" }, null);

    // return as the shell
    const confirmation = "3f0c5a52-7f0e-4c53-9d0e-6f1f0f6f3a11";
    channel.notify("confirmation.return", { confirmation });
    const seen = await authorization.returned;
    await expect.poll(() => requests.length).toBe(1);

    expect({ requests, seen }).toEqual({ requests: [{ assurance: "2" }], seen: confirmation });
});

test("run the shell's action with its objects", async () => {
    // mark at once, copy the link of an object
    const actions = new ActionRegistry();
    const ran: string[] = [];
    actions.handle(mark, { run: () => void ran.push(mark.name) });
    actions.handle(copyLink, { run: () => {} });
    const stop = actions.prompt(async ({ action }) => {
        ran.push(action.name);

        return await Promise.resolve(undefined);
    });
    onTestFinished(stop);
    const { shell, channel } = await connect(actions);

    // run both before the app shows its content, then show it
    await channel.request("action.run", { action: copyLink.reference, input: {} });
    await channel.request("action.run", { action: mark.reference, input: {} });
    await vi.waitFor(() => expect(ran).toEqual(["mark"]));
    onTestFinished(shell.cover());
    await vi.waitFor(() => expect(ran).toEqual(["mark", copyLink.name]));
});

test("follow an appearance once", async () => {
    const { shell, followed } = await connect(new ActionRegistry());

    // follow and read the task's appearance in one memo, as a card made in a list does
    const read = createRoot(() => createMemo(() => shell.appearance(TASK)()));

    // wait until the shell answers that the person cannot see it
    expect(read).toThrow(NotReadyError);
    await vi.waitFor(() => expect(read()).toBe(null));

    // expect one follow after two round trips through the channel
    await shell.actions();
    await shell.actions();
    expect(followed).toEqual([TASK]);
});

test("write the short address of a linked object", async () => {
    const { shell, channel, followed } = await connect(new ActionRegistry());

    // link the task, then send its path after the shell's first answer
    const address = createRoot(() => createMemo(() => shell.address(TASK)));
    expect(address()).toBe(`${shell.origin}/home${ObjectPermalink.of(TASK)}`);
    await vi.waitFor(() => expect(followed).toEqual([TASK]));
    await shell.actions();
    channel.notify("appearance.set", { object: TASK, appearance: null, path: "/tasks/LAUNCH-7" });

    // expect the short address once the path arrives
    await vi.waitFor(() => expect(address()).toBe(`${shell.origin}/tasks/LAUNCH-7`));
});

test("throw an appearance the shell fails to read", async () => {
    const { shell, channel } = await connect(new ActionRegistry());

    // follow the task, then fail it from the shell
    const read = createRoot(() => shell.appearance(TASK));
    await vi.waitFor(() => expect(read()).toBe(null));
    const failure = Failure.of(new Error("include 'blocking' is invalid"));
    channel.notify("appearance.fail", { object: TASK, failure });

    // expect the reader to throw the shell's failure
    await vi.waitFor(() => expect(read).toThrow("include 'blocking' is invalid"));
});

test("show the setting values the shell previews", async () => {
    const { channel, preview } = await connect(new ActionRegistry());

    // preview a dark appearance, then stop previewing
    channel.notify("setting.preview", { values: { appearance: "dark" } });
    await vi.waitFor(() => expect(preview.values()).toEqual({ appearance: "dark" }));
    channel.notify("setting.preview", { values: {} });
    await vi.waitFor(() => expect(preview.values()).toEqual({}));
});

test("take the window's size from the shell over the app's own", async () => {
    // read its own size, then the ones the shell tells
    const { channel, pageWindow } = await connect(new ActionRegistry());
    expect([pageWindow.size(), pageWindow.isInspecting()]).toEqual(["compact", false]);
    channel.notify("window.set", { size: "expanded", bottom: 34, isInspecting: true });
    await vi.waitFor(() => expect(pageWindow.size()).toBe("expanded"));
    channel.notify("window.set", { size: "medium", bottom: 34, isInspecting: true });
    await vi.waitFor(() => expect(pageWindow.size()).toBe("medium"));
    expect([pageWindow.bottom(), pageWindow.isInspecting()]).toEqual([34, true]);
});

test("show the app's failure at the shell", async () => {
    const { shell, failed } = await connect(new ActionRegistry());

    // fail the app as an ended session does
    const failure = Failure.http(
        "UNAUTHORIZED",
        "authentication required: the person's session ended",
    );
    shell.fail(failure);
    await vi.waitFor(() => expect(failed).toEqual([failure]));
});

test("pass an app's revoked session up to its shell", async () => {
    const { shell } = await connect(new ActionRegistry());

    // fail with a revoked session and a missing object
    const revoked = Failure.http(
        "UNAUTHORIZED",
        "authentication required: the person's session revoked",
    );
    const missing = Failure.http("NOT_FOUND", "cannot read page 'page-1': not found");
    const shown = [revoked, missing].map((failure) => {
        const passed: string[] = [];
        const Failing = () => {
            throw Failure.error(failure);
        };
        const { container } = render(() => (
            <ShellContext value={shell}>
                <Errored
                    fallback={(thrown) => {
                        passed.push(Failure.of(thrown()).code);

                        return null;
                    }}
                >
                    <ViewErroredContext value={(properties) => <p>{properties.failure.code}</p>}>
                        <ViewBoundary>
                            <Failing />
                        </ViewBoundary>
                    </ViewErroredContext>
                </Errored>
            </ShellContext>
        ));

        return [passed, container.textContent];
    });

    // expect each at its owner
    expect(shown).toEqual([
        [["UNAUTHORIZED"], ""],
        [[], "NOT_FOUND"],
    ]);
});

test("show and dismiss the app's toasts at the shell", async () => {
    const { shell, toasted } = await connect(new ActionRegistry());

    // show a toast whose button the person presses, then dismiss it
    const toast: FrameToast = {
        id: "run-1",
        type: "default",
        icon: "move",
        title: "Task moved",
        description: null,
        button: undo.title,
        isLasting: false,
    };
    const outcome = await shell.toast(toast);
    shell.dismiss("run-1");
    await vi.waitFor(() => expect(toasted).toHaveLength(2));

    expect({ outcome, toasted }).toEqual({ outcome: "pressed", toasted: [toast, "run-1"] });
});

test("ask the shell for each move, and show each entry it sends", async () => {
    const { shell, channel, navigated, traversed } = await connect(new ActionRegistry());

    // move below the view's name and below its base, then back, then follow the entries sent
    const { navigation } = shell;
    const shown: string[] = [];
    const following = navigation.on(({ entry }) => void shown.push(entry.url));
    onTestFinished(() => following[Symbol.dispose]());
    navigation.navigate("/main/task-1?tab=activity");
    navigation.navigate("/main/task-2", {
        history: "replace",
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
    navigation.back();
    channel.notify("navigation.entry", {
        key: "entry-2",
        path: "/task-1",
        index: 1,
        state: null,
        previous: null,
        type: "traverse",
    });
    channel.notify("navigation.entry", {
        key: "entry-2",
        path: "/task-1",
        index: 1,
        state: null,
        previous: null,
        type: "traverse",
    });
    await vi.waitFor(() => expect(traversed).toHaveLength(1));
    await vi.waitFor(() => expect(shown).toHaveLength(1));

    // ask for each move as a path below the view, and show the entry sent once
    expect({ navigated, traversed, shown, canGoBack: navigation.canGoBack }).toEqual({
        navigated: [
            { path: "/task-1?tab=activity", history: "push", state: null },
            {
                path: "/task-2",
                history: "replace",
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
        traversed: [-1],
        shown: ["https://tasks.example.test/main/task-1"],
        canGoBack: true,
    });
});

test("peek the one object the person is on", async () => {
    // select across lists and a page
    const one = document.createElement("div");
    const both = document.createElement("div");
    const page = document.createElement("div");
    document.body.append(one, both, page);
    onTestFinished(() => void [one.remove(), both.remove(), page.remove()]);
    const actions = new ActionRegistry();
    actions.place(() => Place.selected([TASK]), one);
    actions.place(() => Place.selected([TASK, NOTE]), both);
    actions.place(() => Place.current(NOTE), page);
    const { opened, isOpened } = await connect(actions);

    // peek the one selected
    const refused = await actions.run(peek, both).catch(String);
    await actions.run(peek, one);
    await isOpened;

    // peek the page's object
    await actions.run(peek, page);
    await vi.waitFor(() => expect(opened).toHaveLength(2));

    expect({ refused, opened }).toEqual({
        refused: `TypeError: the page runs no action '${DeclarationReference.key(peek.reference)}' now`,
        opened: [
            { object: TASK, placement: PEEKED },
            { object: NOTE, placement: PEEKED },
        ],
    });
});

test("run the shell's keys in the shell after the app's own", async () => {
    // bind mod+k in the app, and mod+k and g i in the shell
    const bound = defineAction({
        name: "mark",
        title: t`Mark`,
        icon: "circle",
        keybinding: "mod+k",
    });
    const marked: string[] = [];
    const actions = new ActionRegistry();
    actions.handle(bound, { run: () => void marked.push("mark") });
    const { shell, channel, ran } = await connect(actions);
    const inbox = shellKey("g i", "inbox");
    channel.notify("keybindings.forward", { keybindings: [shellKey("mod+k", "palette"), inbox] });
    await vi.waitFor(() => expect(shell.keybindings()).toHaveLength(2));

    // press mod+k, then g and i
    const keyboard = actions.keyboard();
    const taken = ["mod+k", "g", "i"].map((stroke) =>
        actions.press(
            new KeyboardEvent("keydown", { ...keyboard.press(stroke), cancelable: true }),
        ),
    );
    await vi.waitFor(() => expect(ran).toHaveLength(1));

    // expect the app's own mod+k, and the shell's g i run in the shell
    expect({ taken, marked, ran }).toEqual({
        taken: [true, true, true],
        marked: ["mark"],
        ran: [{ action: inbox.action, input: inbox.input }],
    });
});

test("open the shell's palette from the app, forwarding the keys typed until focus leaves", async () => {
    // open the palette, then type before and after a blur
    const actions = new ActionRegistry();
    const { ran, forwarded } = await connect(actions);
    await actions.run(palette, null);
    const taken = ["o", "f", "Enter"].map(type);
    window.dispatchEvent(new FocusEvent("blur"));
    type("x");
    await vi.waitFor(() => expect(forwarded).toHaveLength(2));

    // forward printable keys until the blur
    expect({ ran, forwarded, taken }).toEqual({
        ran: [{ action: palette.reference, input: {} }],
        forwarded: ["o", "f"],
        taken: [false, false, true],
    });
});

test("run the page's actions from its panel", async () => {
    // handle one of the page's actions in the panel too
    const actions = new ActionRegistry();
    const own: string[] = [];
    actions.handle(mark, { run: () => void own.push(mark.name) });
    const { channel, ran, asked } = await connect(actions, "navigation");
    const states = () => [mark, write, inspect].map((action) => actions.has(action, null));
    const before = states();

    // run an action of the panel, the page and neither
    const dispose = createRoot((stop) => {
        createEffect(states, () => {});

        return stop;
    });
    onTestFinished(dispose);
    flush();
    await vi.waitFor(() => expect(asked).toEqual(["write", "inspect"]));
    channel.notify("action.set", {
        action: write.reference,
        status: { isEnabled: true, isOn: true, values: { title: ["Draft"] } },
    });
    await vi.waitFor(() => expect(actions.has(write, null, { title: "Plan" })).toBe(true));
    const enabled = states();
    const [title] = write.inputs;
    const told = {
        isOn: actions.isOn(write, null),
        title: actions.current(write, present(title, "the title"), null),
    };
    await actions.run(mark, null);
    await actions.run(write, null, { title: "Plan" });
    await expect(actions.run(inspect, null)).rejects.toThrow(
        `the page runs no action '${DeclarationReference.key(inspect.reference)}' now`,
    );
    await vi.waitFor(() => expect(ran).toHaveLength(1));

    // disable it again once the page does not run it
    channel.notify("action.set", { action: write.reference, status: ActionStatus.none });
    await vi.waitFor(() => expect(actions.has(write, null)).toBe(false));

    expect({ before, enabled, told, own, ran }).toEqual({
        before: [true, false, false],
        enabled: [true, true, false],
        told: { isOn: true, title: ["Draft"] },
        own: ["mark"],
        ran: [{ action: write.reference, input: { title: "Plan" } }],
    });
});

test("prompt in the shell from a framed panel, running the action with the answer", async () => {
    // run an action missing its title in a panel
    const actions = new ActionRegistry();
    const written: unknown[] = [];
    actions.handle(write, { run: ({ values }) => void written.push(values) });
    const { prompted } = await connect(actions, "navigation");
    await actions.run(write, null);

    expect({ prompted, written }).toEqual({
        prompted: [
            {
                action: write.reference,
                values: {},
                title: null,
                asked: ["title"],
                anchor: null,
                isAgain: false,
            },
        ],
        written: [{ title: "Plan" }],
    });
});

test("answer the shell's prompt through the page's own, beside its trigger", async () => {
    // prompt for a title the page answers
    const actions = new ActionRegistry();
    actions.offer(write);
    const questions: ActionQuestion[] = [];
    actions.prompt(async (question) => {
        questions.push(question);

        return ANSWER;
    });
    const { channel } = await connect(actions);
    const answer = await channel.request("action.prompt", {
        action: write.reference,
        values: { title: "Draft" },
        title: null,
        asked: ["title"],
        anchor: { x: 10, y: 20, width: 30, height: 8 },
        isAgain: true,
    });

    expect({ answer, questions }).toEqual({
        answer: ANSWER,
        questions: [
            {
                action: write,
                values: { title: "Draft" },
                initial: Promise.resolve({}),
                title: null,
                asked: write.inputs,
                element: null,
                anchor: { x: 10, y: 20, width: 30, height: 8 },
                isAgain: true,
            },
        ],
    });
});

test("show a mounted panel the entry its frame kept, and the objects kept in it later", async () => {
    // connect a mounted panel to the tab's kept entry
    const element = document.createElement("div");
    document.body.append(element);
    const closing = new AbortController();
    onTestFinished(() => void [closing.abort(), element.remove()]);
    const { port1, port2 } = new MessageChannel();
    const frame = new Frame({
        isOwn: false,
        path: () => undefined,
        send: () => undefined,
        add: async () => await Promise.resolve(false),
        page: null,
        navigate: ignore,
        update: ignore,
        traverse: ignore,
        leave: ignore,
        open: ignore,
        show: ignore,
        run: ignore,
        blur: ignore,
        prompt: async () => null,
        actions: async () => ({ actions: [], objects: [] }),
        principals: async () => [],
        start: ignore,
        toast: async () => "dismissed",
        dismiss: ignore,
        close: ignore,
        type: ignore,
    });
    frame.show({
        key: "entry-2",
        path: "/task-1",
        index: 1,
        state: null,
        previous: null,
        type: "push",
    });
    frame.connect(
        port1,
        element,
        closing.signal,
        TelemetryScope.of(import.meta.destack.package, testHost().telemetry).log,
    );
    const shell = new Shell(
        {
            kind: "mount",
            origin: "https://home.example.test",
            port: port2,
            element,
            url: "https://tasks.example.test/main?category=main&panel=inspector",
            category: "main",
            panel: "inspector",
        },
        { root: "/main" },
        new ActionRegistry(),
        new SettingPreview(),
        new PageWindow(
            () => "expanded",
            () => 0,
        ),
        { navigation: new MemoryNavigation("https://home.example.test/tasks") },
        closing.signal,
    );

    // follow the kept entry
    await vi.waitFor(() => expect(shell.navigation.currentEntry.key).toBe("entry-2"));

    // follow the objects the tab's route keeps later
    const changes: unknown[] = [];
    using _listening = shell.navigation.on((change) => void changes.push(change.entry.state));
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
        type: "replace",
    });
    await vi.waitFor(() => expect(changes).toHaveLength(1));

    expect({ changes, url: shell.navigation.currentEntry.url }).toEqual({
        changes: [
            {
                objects: { task: TASK },
                selection: [],
                focus: null,
                list: null,
                scroll: null,
                sections: [],
                details: null,
            },
        ],
        url: "https://tasks.example.test/main/task-1?category=main&panel=inspector",
    });
});

test("connect a mounted app to its frame over a port, focus staying in its element", async () => {
    // mount an app beside a button
    const element = document.createElement("div");
    const inside = document.createElement("button");
    const outside = document.createElement("button");
    element.ariaLabel = "Tasks";
    element.append(inside);
    document.body.append(outside, element);
    const closing = new AbortController();
    onTestFinished(() => void [closing.abort(), element.remove(), outside.remove()]);
    const { port1, port2 } = new MessageChannel();
    const opened: { readonly object: ObjectReference; readonly placement: FramePlacement }[] = [];
    const isOpened = Promise.withResolvers<void>();
    const forwarded: string[] = [];
    const actions = new ActionRegistry();
    const frame = new Frame({
        isOwn: false,
        path: () => undefined,
        send: () => undefined,
        add: async () => await Promise.resolve(false),
        page: null,
        navigate: ignore,
        update: ignore,
        traverse: ignore,
        leave: ignore,
        open: (object, placement) => void [opened.push({ object, placement }), isOpened.resolve()],
        show: ignore,
        run: ignore,
        blur: ignore,
        prompt: async () => null,
        actions: async () => ({ actions: [], objects: [] }),
        principals: async () => [],
        start: ignore,
        toast: async () => "dismissed",
        dismiss: ignore,
        close: ignore,
        type: (text) => void forwarded.push(text),
    });
    const { log } = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);
    const logged = vi.spyOn(log, "info");
    frame.connect(port1, element, closing.signal, log);
    const shell = new Shell(
        {
            kind: "mount",
            origin: "https://home.example.test",
            port: port2,
            element,
            url: "https://tasks.example.test/main",
            category: "main",
            panel: null,
        },
        { root: "/main" },
        actions,
        new SettingPreview(),
        new PageWindow(
            () => "expanded",
            () => 0,
        ),
        { navigation: new MemoryNavigation("https://home.example.test/tasks") },
        closing.signal,
    );

    // open and focus
    shell.open(NOTE, BESIDE);
    await isOpened.promise;
    shell.showContent();
    await expect.poll(() => frame.isShown()).toBe(true);
    frame.focus("first");
    await expect.poll(() => document.activeElement).toBe(inside);

    // log the opened channel as a mount, without its title
    expect({ opened, logged: logged.mock.calls[0] }).toEqual({
        opened: [{ object: NOTE, placement: BESIDE }],
        logged: ["destack.frame.opened", { "destack.frame.kind": "mount" }],
    });

    // focus an element that shows after the frame asked, unless focus moved meanwhile
    const show = async (isMoved: boolean) => {
        inside.remove();
        frame.focus("first");
        await vi.waitFor(() => expect(entered).toHaveBeenCalled());
        entered.mockClear();
        if (isMoved) {
            outside.focus();
        }
        element.append(inside);
        await testHost().clock.sleep(0);

        return document.activeElement === inside;
    };
    const entered = vi.spyOn(window, "focus").mockImplementation(ignore);
    onTestFinished(() => entered.mockRestore());
    expect([await show(false), await show(true)]).toEqual([true, false]);
    inside.focus();

    // forward the keys typed after opening the palette until focus leaves the element
    await actions.run(palette, null);
    const taken = [type("o")];
    outside.focus();
    taken.push(type("x"));
    await expect.poll(() => forwarded).toEqual(["o"]);
    expect(taken).toEqual([false, true]);

    // type into the next focused field
    const field = document.createElement("input");
    element.append(field);
    frame.type("off");
    const focused = () => {
        field.blur();
        field.focus();

        return field.value;
    };
    await expect.poll(focused).toBe("off");
});
