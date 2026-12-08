import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import { ObjectReference } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { flush } from "../solid/reactive.ts";
import { defineStatus } from "../status/status.ts";
import type { Keybinding } from "@destack/object";
import { FrameChannel } from "./channel.ts";
import { Frame } from "./frame.ts";
import {
    FRAME_VERSION,
    type FrameDirection,
    type FrameLifecycle,
    type FramePlacement,
} from "./method.ts";

/** Where the test opens an object: in the pane beside, taking focus. */
const BESIDE: FramePlacement = "beside";

/** The status the framed app shows. */
const cursor = defineStatus({ name: "cursor", title: t`Cursor`, priority: 100 });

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

/** The task the app shows. */
const TASK = ObjectReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-000000000009",
    type: "task",
    scope: "space-01996ab0-0000-7000-8000-000000000001",
    id: "task-01996ab0-0000-7000-8000-000000000002",
});

/** Frame an app, recording what the shell does for it, until the test ends. */
function frameApp() {
    const element = document.createElement("iframe");
    document.body.append(element);
    const closing = new AbortController();
    onTestFinished(() => {
        closing.abort();
        element.remove();
    });
    const opened: { object: ObjectReference; placement: FramePlacement }[] = [];
    const ran: Keybinding[] = [];
    const blurred: FrameDirection[] = [];
    const shell = { opened, ran, blurred };
    const frame = new Frame({
        open: (object, placement) => void shell.opened.push({ object, placement }),
        run: (keybinding) => void shell.ran.push(keybinding),
        blur: (direction) => void shell.blurred.push(direction),
    });
    frame.forward([PALETTE]);
    frame.attach(element, closing.signal);

    return { element, frame, shell, closing };
}

/** Open an app's channel to its shell from a window and origin, recording the shell's calls. */
function connect(source: Window | null, origin: string, signal: AbortSignal) {
    const { port1, port2 } = new MessageChannel();
    const data = { destack: "frame.connect", version: FRAME_VERSION };
    window.dispatchEvent(new MessageEvent("message", { data, source, origin, ports: [port2] }));
    const keys: string[][] = [];
    const lifecycles: FrameLifecycle[] = [];
    const navigated: ObjectReference[] = [];
    const called = { keys, lifecycles, navigated };
    const channel = new FrameChannel<"frame">(
        port1,
        {
            "keybindings.forward": (set) =>
                void keys.push(set.keybindings.flatMap(({ key }) => key)),
            "location.navigate": ({ object }) => {
                called.navigated.push(object);

                return null;
            },
            "action.run": () => null,
            "focus.enter": () => undefined,
            "lifecycle.set": ({ state }) => void called.lifecycles.push(state),
        },
        signal,
    );

    return { channel, called };
}

test("follow what a frame's own app says, and do what it asks of the shell", async () => {
    // connect the frame's app, and another window's
    const { element, frame, shell, closing } = frameApp();
    const app = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    const other = connect(window, APP_ORIGIN, closing.signal);

    // say where the app is, what it shows, runs and needs, from both
    const item = {
        status: DeclarationReference.of(cursor),
        title: "Cursor",
        priority: 100,
        content: { text: "Ln 4" },
    };
    const action = {
        action: DeclarationReference.of(cursor),
        title: "Go",
        icon: null,
        shortcut: null,
    };
    app.channel.notify("location.set", { path: "/task", object: TASK });
    app.channel.notify("document.set", { title: "Ship v2", icon: null });
    app.channel.notify("actions.set", { actions: [action] });
    app.channel.notify("status.show", item);
    app.channel.notify("sync.set", { connection: "offline", waiting: 2 });
    app.channel.notify("size.set", { height: 480 });
    app.channel.notify("object.open", { object: TASK, placement: BESIDE });
    app.channel.notify("keybinding.run", PALETTE);
    app.channel.notify("focus.leave", { direction: "forward" });
    other.channel.notify("sync.set", { connection: "online", waiting: 0 });

    // follow only the frame's own app, and tell it the shell's keybindings and its lifecycle
    await expect
        .poll(() => {
            flush();

            return {
                location: frame.location(),
                document: frame.document(),
                actions: frame.actions(),
                items: frame.statuses.items(),
                sync: frame.sync(),
                size: frame.size(),
                shell,
                called: app.called,
            };
        })
        .toEqual({
            location: { path: "/task", object: TASK },
            document: { title: "Ship v2", icon: null },
            actions: [action],
            items: [item],
            sync: { connection: "offline", waiting: 2 },
            size: 480,
            shell: {
                opened: [{ object: TASK, placement: BESIDE }],
                ran: [PALETTE],
                blurred: ["forward"],
            },
            called: { keys: [["mod+k"]], lifecycles: ["active"], navigated: [] },
        });
});

test("refuse a connect from another origin than the app's first", async () => {
    // connect the app, then its window again from another origin
    const { element, closing } = frameApp();
    connect(element.contentWindow, APP_ORIGIN, closing.signal);
    const errors: string[] = [];
    window.addEventListener(
        "error",
        (event) => {
            errors.push(event.message);
            event.preventDefault();
        },
        { signal: closing.signal },
    );
    connect(element.contentWindow, "https://elsewhere.example.test", closing.signal);

    expect(errors).toEqual([
        "frame connect is invalid: 'https://elsewhere.example.test' is not the app's origin",
    ]);
});

test("move the app and set its lifecycle once it opens a channel", async () => {
    // ask before the app connects, then connect it
    const { element, frame, closing } = frameApp();
    const navigated = frame.navigate(TASK);
    frame.setLifecycle("hidden");
    const app = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    await navigated;
    frame.setLifecycle("active");

    await expect
        .poll(() => app.called)
        .toEqual({ keys: [["mod+k"]], lifecycles: ["hidden", "active"], navigated: [TASK] });
});
