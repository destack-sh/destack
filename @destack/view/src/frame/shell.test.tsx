import { ObjectReference } from "@destack/sync";
import { t } from "@destack/locale";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { defineAction, Place } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { ActionRegistry } from "../page/action.ts";
import type { Keybinding } from "@destack/object";
import { FrameChannel } from "./channel.ts";
import { Frame } from "./frame.ts";
import type { FrameLocation, FramePlacement } from "./method.ts";
import { createRoot, createSignal } from "../solid/reactive.ts";
import { peek, Shell } from "./shell.tsx";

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

/** Ignore a call the test does not follow. */
function ignore(): undefined {
    return undefined;
}

/** Open an app's shell on a page's actions, taking its connect as the page framing it does. */
async function connect(actions: ActionRegistry) {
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
    const shell = new Shell(
        { kind: "frame", origin: "https://home.example.test", category: "main" },
        actions,
        signal,
    );

    // answer as the shell, following the objects the app opens and the keybindings it runs there
    const opened: { readonly object: ObjectReference; readonly placement: FramePlacement }[] = [];
    const ran: Keybinding[] = [];
    const located: FrameLocation[] = [];
    const isOpened = Promise.withResolvers<void>();
    const channel = new FrameChannel<"shell">(
        await connected.promise,
        {
            "location.set": (location) => void located.push(location),
            "document.set": ignore,
            "object.open": (open) => {
                opened.push(open);
                isOpened.resolve();
            },
            "actions.set": ignore,
            "keybinding.run": (keybinding) => void ran.push(keybinding),
            "focus.leave": ignore,
            "size.set": ignore,
            "status.show": ignore,
            "status.hide": ignore,
            "sync.set": ignore,
            "content.show": ignore,
        },
        signal,
    );

    return { shell, channel, opened, ran, located, isOpened: isOpened.promise };
}

test("move the app once its outlet routes, waiting for it before", async () => {
    const { shell, channel } = await connect(new ActionRegistry());

    // move before an outlet routes, then route through one, then through the next
    const navigated: string[] = [];
    const first = channel.request("location.navigate", { object: TASK });
    const stop = shell.route((object) => void navigated.push(`first ${object.id}`));
    await first;
    stop();
    const second = channel.request("location.navigate", { object: TASK });
    shell.route((object) => void navigated.push(`second ${object.id}`));
    await second;

    expect(navigated).toEqual([`first ${TASK.id}`, `second ${TASK.id}`]);
});

test("tell each location, and move where the shell asks", async () => {
    const { shell, channel, located } = await connect(new ActionRegistry());

    // follow a location that moves where the shell asks
    const [location, setLocation] = createSignal<FrameLocation>({ path: "/", objects: {} });
    const moved = Promise.withResolvers<FrameLocation>();
    createRoot((dispose) => {
        onTestFinished(dispose);
        shell.follow(location, (at) => {
            setLocation(at);
            moved.resolve(at);
        });
    });
    channel.notify("location.follow", { path: "/task", objects: { task: TASK } });
    await moved.promise;
    await vi.waitFor(() => expect(located).toHaveLength(2));

    // tell the first location, then the one the shell moved the app to
    expect(located).toEqual([
        { path: "/", objects: {} },
        { path: "/task", objects: { task: TASK } },
    ]);
});

test("peek the one object the person is on", async () => {
    // select the task in one list, and the task and a note in another
    const one = document.createElement("div");
    const both = document.createElement("div");
    document.body.append(one, both);
    onTestFinished(() => void [one.remove(), both.remove()]);
    const actions = new ActionRegistry();
    actions.place(() => Place.selected([TASK]), one);
    actions.place(() => Place.selected([TASK, NOTE]), both);
    const { opened, isOpened } = await connect(actions);

    // refuse to peek two objects, then peek the one
    const refused = await actions.run(peek, both).catch(String);
    await actions.run(peek, one);
    await isOpened;

    expect({ refused, opened }).toEqual({
        refused: `TypeError: the page runs no action '${DeclarationReference.key(peek.reference)}' now`,
        opened: [{ object: TASK, placement: PEEKED }],
    });
});

test("run the shell's keys in the shell after the app's own", async () => {
    // bind mod+k in the app, and mod+k and g i in the shell
    const mark = defineAction({ name: "mark", title: t`Mark`, keybinding: "mod+k" });
    const marked: string[] = [];
    const actions = new ActionRegistry();
    actions.handle(mark, { run: () => void marked.push("mark") });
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
        ran: [inbox],
    });
});

test("connect a mounted app to its frame over a port, focus staying in its element", async () => {
    // mount an app beside a button
    const element = document.createElement("div");
    const inside = document.createElement("button");
    const outside = document.createElement("button");
    element.append(inside);
    document.body.append(outside, element);
    const closing = new AbortController();
    onTestFinished(() => void [closing.abort(), element.remove(), outside.remove()]);
    const { port1, port2 } = new MessageChannel();
    const opened: { readonly object: ObjectReference; readonly placement: FramePlacement }[] = [];
    const isOpened = Promise.withResolvers<void>();
    const frame = new Frame({
        open: (object, placement) => void [opened.push({ object, placement }), isOpened.resolve()],
        run: ignore,
        blur: ignore,
    });
    frame.connect(port1, closing.signal);
    const shell = new Shell(
        {
            kind: "mount",
            origin: "https://home.example.test",
            port: port2,
            element,
            category: "main",
        },
        new ActionRegistry(),
        closing.signal,
    );

    // move, open and focus
    const navigated: ObjectReference[] = [];
    shell.route((object) => void navigated.push(object));
    await frame.navigate(TASK);
    shell.open(NOTE, BESIDE);
    await isOpened.promise;
    frame.focus("first");
    await expect.poll(() => document.activeElement).toBe(inside);

    expect({ navigated, opened }).toEqual({
        navigated: [TASK],
        opened: [{ object: NOTE, placement: BESIDE }],
    });
});
