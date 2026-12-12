import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import { ObjectReference } from "@destack/sync";
import { Failure } from "@destack/error";
import { present } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { flush } from "../solid/reactive.ts";
import { render, renderHook } from "../test/dom.ts";
import { MountRoot } from "../page/mount.ts";
import { ActionRegistry } from "../page/action.ts";
import { useSync, type ViewSync } from "../scope/sync.ts";
import { defineStatus } from "../status/status.ts";
import type { Keybinding } from "@destack/object";
import { FrameChannel } from "./channel.ts";
import { Frame, FrameRegistry, useFrames } from "./frame.ts";
import { framedMount } from "../test/frame.ts";
import {
    FRAME_FORMAT,
    type FrameDirection,
    FrameRefusal,
    type FrameLifecycle,
    type FramePlacement,
} from "./method.ts";

/** A refused mutation the shell dismisses. */
const REFUSED = "01996ab0-0000-7000-8000-00000000000a";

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
    const keys: string[][] = [];
    const lifecycles: FrameLifecycle[] = [];
    const navigated: ObjectReference[] = [];
    const dismissed: string[] = [];
    const called = { keys, lifecycles, navigated, dismissed };
    const channel = new FrameChannel<"frame">(
        port1,
        {
            "keybindings.forward": (set) =>
                void keys.push(set.keybindings.flatMap(({ key }) => key)),
            "location.navigate": ({ object }) => {
                called.navigated.push(object);

                return null;
            },
            "location.follow": () => undefined,
            "action.run": () => null,
            "focus.enter": () => undefined,
            "lifecycle.set": ({ state }) => void called.lifecycles.push(state),
            "sync.dismiss": ({ id }) => {
                called.dismissed.push(id);

                return null;
            },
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
    app.channel.notify("location.set", { path: "/task", objects: { task: TASK } });
    app.channel.notify("document.set", { title: "Ship v2", icon: null });
    app.channel.notify("actions.set", { actions: [action] });
    app.channel.notify("status.show", item);
    app.channel.notify("sync.set", { connection: "offline", waiting: 2, refusals: [] });
    app.channel.notify("size.set", { height: 480 });
    app.channel.notify("object.open", { object: TASK, placement: BESIDE });
    app.channel.notify("keybinding.run", PALETTE);
    app.channel.notify("focus.leave", { direction: "forward" });
    other.channel.notify("sync.set", { connection: "online", waiting: 0, refusals: [] });
    await frame.dismiss(REFUSED);

    // follow only the frame's own app, and tell it the shell's keybindings and its lifecycle
    await expect
        .poll(() => {
            flush();

            return {
                location: frame.location(),
                document: frame.document(),
                actions: frame.actions(),
                items: frame.statuses.entries(),
                sync: frame.sync(),
                size: frame.size(),
                shell,
                called: app.called,
            };
        })
        .toEqual({
            location: { path: "/task", objects: { task: TASK } },
            document: { title: "Ship v2", icon: null },
            actions: [action],
            items: [item],
            sync: { connection: "offline", waiting: 2, refusals: [] },
            size: 480,
            shell: {
                opened: [{ object: TASK, placement: BESIDE }],
                ran: [PALETTE],
                blurred: ["forward"],
            },
            called: {
                keys: [["mod+k"]],
                lifecycles: ["active"],
                navigated: [],
                dismissed: [REFUSED],
            },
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
    expect({ errors, refusal: frame.refusal()?.message }).toEqual({
        errors: [refused],
        refusal: refused,
    });
});

test("refuse a connect in a format the shell does not speak", async () => {
    // connect the app in the format before the shell's oldest
    const { element, frame, closing } = frameApp();
    const errors = reported();
    const older = `destack.view.frame/${FRAME_FORMAT.oldest - 1}`;
    connect(element.contentWindow, APP_ORIGIN, closing.signal, older);

    // expect the refusal reported and shown on the frame, until the app connects in the shell's format
    const refused = `frame connect is invalid: format '${older}' is not supported: this reads 'destack.view.frame/${FRAME_FORMAT.oldest}' to '${FRAME_FORMAT.tag}'`;
    flush();
    const shown = frame.refusal()?.message;
    connect(element.contentWindow, APP_ORIGIN, closing.signal);
    flush();
    expect({ errors, shown, cleared: frame.refusal() }).toEqual({
        errors: [refused],
        shown: refused,
        cleared: null,
    });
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
        .toEqual({
            keys: [["mod+k"]],
            lifecycles: ["hidden", "active"],
            navigated: [TASK],
            dismissed: [],
        });
});

test("list a view's frames until they go", () => {
    // adopt two frames, then let the first go
    const registry = new FrameRegistry(new ActionRegistry());
    const { frame: going } = frameApp();
    const { frame: staying } = frameApp();
    const leaving = new AbortController();
    renderHook(() => {
        registry.adopt(going, leaving.signal);
        registry.adopt(staying, new AbortController().signal);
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

test("join a framed app's sync with its view's, and dismiss its refusal in the app", async () => {
    // follow the sync of a view framing an app
    const { element, frame, closing } = frameApp();
    let sync: ViewSync | undefined;
    const Framing = () => {
        useFrames()().adopt(frame, closing.signal);
        sync = useSync();

        return null;
    };
    render(() => (
        <MountRoot mount={{ ...framedMount("main"), host: null }}>
            <Framing />
        </MountRoot>
    ));

    // let the app tell of a change waiting and one its home refused
    const refusal = FrameRefusal.parse({
        id: REFUSED,
        calls: [],
        error: {
            code: "NOT_FOUND",
            reason: "OBJECT_NOT_FOUND",
            domain: "@destack/object",
            message: "task not found",
        },
        title: "Rename task",
    });
    const app = connect(element.contentWindow, APP_ORIGIN, closing.signal);
    app.channel.notify("sync.set", { connection: "offline", waiting: 1, refusals: [refusal] });
    const joined = present(sync, "the view's sync");
    await expect
        .poll(() => ({
            connection: joined.connection(),
            waiting: joined.waiting(),
            refusals: joined.refusals(),
        }))
        .toEqual({ connection: "offline", waiting: 1, refusals: [refusal] });

    // dismiss the refusal in the app that made it
    await joined.dismiss(REFUSED);
    expect(app.called.dismissed).toEqual([REFUSED]);
});
