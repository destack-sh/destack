import { Keyboard, Localization, SOURCE_LOCALE, t } from "@destack/locale";
import { Failure } from "@destack/error";
import { MemoryNavigation } from "@destack/environment/browser";
import { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { expect, onTestFinished, test } from "@destack/test";
import { defineAction, Place } from "@destack/object";
import { ActionRegistry } from "../page/action.ts";
import { undo } from "../declare/action.ts";
import { createMemo, createRoot, createSignal, flush } from "../solid/reactive.ts";
import { Palette } from "./palette.ts";

/** The package serving the page. */
const NOTES = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");

/** The turns a waiting press takes at most through its promises. */
const TURNS = 10;

/** The note the person selected in the page. */
const NOTE = {
    packageId: NOTES,
    type: "note",
    scope: "space-019f7480-0000-7000-8000-000000000002",
    id: "note-019f7480-0000-7000-8000-000000000003",
};

/** Copy a link to the page. */
const copyLink = defineAction({
    name: "copy-link",
    title: t`Copy Link`,
    icon: "link",
    keybinding: "mod+shift+c",
});

/** Zoom into the page. */
const zoom = defineAction({
    name: "zoom",
    title: t`Zoom In`,
    icon: "zoom-in",
    category: t`View`,
    keybinding: "mod+shift+i",
});

/** Send the page's draft, from its field too. */
const send = defineAction({
    name: "send",
    title: t`Send`,
    icon: "send",
    keybinding: "mod+shift+s",
    focus: "any",
});

/** Archive a note, which the package declares. */
const archive = defineAction({
    name: "archive",
    title: t`Archive`,
    icon: "circle",
    keybinding: "mod+shift+a",
});

/** Bold the text of an editor. */
const bold = defineAction({ name: "bold", title: t`Bold`, icon: "letter-b" });

/** Write in the view. */
const write = defineAction({ name: "write", title: t`Write`, icon: "pencil", keybinding: "w" });

/** Drop an object, which its key does only at the focus. */
const drop = defineAction({
    name: "drop",
    title: t`Drop`,
    icon: "circle",
    keybinding: "d",
    isDestructive: true,
});

/** Open a palette over a page with a selected note, three handled actions and an archive. */
function palette(overrides: Readonly<Record<string, string | null>> = {}) {
    // handle the actions and listen on the page
    const ran: string[] = [];
    const actions = new ActionRegistry({ shortcuts: () => overrides });
    actions.handle(copyLink, { run: () => void ran.push("copy") });
    actions.handle(zoom, { run: () => void ran.push("zoom") });
    actions.handle(send, { run: () => void ran.push("send") });
    actions.place(() => Place.selected([NOTE]));
    const navigation = new MemoryNavigation("https://notes.example.test/");
    const shown = new Palette({
        actions,
        navigation,
        declared: [{ ...archive.reference, description: archive.describe() }],
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
    });
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    shown.listen(stopping.signal);

    return { shown, actions, navigation, ran, stop: () => stopping.abort() };
}

/** Choose undo in the desktop's Edit menu, which dispatches it to the focused page. */
function chooseUndo(): void {
    window.dispatchEvent(new CustomEvent("destack:action", { detail: "undo" }));
}

test("read and start actions at a focus, closing the palette", async () => {
    // open the palette over the page, read its actions, and start one
    const { shown, ran } = palette();
    shown.open(null);
    const read = await shown.actions(null);
    shown.start(copyLink.reference, null);
    flush();
    const closed = shown.opening();

    // expect the actions with their keys and the selected objects, and the run once it closed
    const listed = (name: string, title: string, icon: string, keybinding: string) => ({
        packageId: copyLink.package.id,
        name,
        title,
        icon,
        category: null,
        keybindings: [{ input: {}, title, shortcut: keybinding }],
        creates: null,
    });
    expect({ read, closed, ran }).toEqual({
        read: {
            actions: [
                listed("copy-link", "Copy Link", "link", "mod+shift+c"),
                { ...listed("zoom", "Zoom In", "zoom-in", "mod+shift+i"), category: "View" },
                listed("send", "Send", "send", "mod+shift+s"),
            ],
            objects: [NOTE],
        },
        closed: null,
        ran: ["copy"],
    });
});

test("read and run at the focus", async () => {
    // handle bold in an editor
    const { shown, actions, ran } = palette();
    const editor = document.createElement("textarea");
    document.body.append(editor);
    onTestFinished(() => editor.remove());
    actions.handle(bold, { run: () => void ran.push("bold") }, editor);
    const names = async (focus: Element | null) =>
        (await shown.actions(focus)).actions.map((action) => action.name);

    // list from the page, then list from the editor and run bold from it
    const atPage = await names(null);
    const atEditor = await names(editor);
    shown.start(bold.reference, editor);

    expect({ atPage, atEditor, ran }).toEqual({
        atPage: ["copy-link", "zoom", "send"],
        // the innermost element's actions first
        atEditor: ["bold", "copy-link", "zoom", "send"],
        ran: ["bold"],
    });
});

test("run keys and open actions", () => {
    // press keys on a target as the platform's mod key
    const { isCommand } = Keyboard.of(navigator.userAgent);
    const press = (key: string, target: EventTarget = window) =>
        target.dispatchEvent(
            new KeyboardEvent("keydown", {
                key,
                ctrlKey: !isCommand,
                metaKey: isCommand,
                shiftKey: true,
                bubbles: true,
            }),
        );
    const field = document.createElement("input");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    const readonly = document.createElement("div");
    readonly.role = "textbox";
    document.body.append(field, editable, readonly);
    onTestFinished(() => {
        field.remove();
        editable.remove();
        readonly.remove();
    });

    // press the page's keys, then the person's over a page where they rebound copy
    const first = palette();
    press("c");
    press("c", field);
    press("c", editable);
    press("c", readonly);
    press("s", field);
    first.stop();
    const rebound = palette({ [DeclarationReference.key(copyLink.reference)]: "mod+shift+l" });
    press("l");
    const ranBefore = [...first.ran];

    // open the palette at the archive action
    press("a");
    flush();
    const action = rebound.shown.opening()?.action;

    expect({ first: ranBefore, rebound: rebound.ran, action }).toEqual({
        first: ["copy", "send"],
        rebound: ["copy"],
        action: archive.reference,
    });
});

test("leave the page's keys to an open palette", () => {
    // open the palette, then press the page's copy keys under it
    const { isCommand } = Keyboard.of(navigator.userAgent);
    const press = () =>
        window.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "c",
                ctrlKey: !isCommand,
                metaKey: isCommand,
                shiftKey: true,
                bubbles: true,
            }),
        );
    const { shown, ran } = palette();
    shown.open(null);
    flush();
    press();

    // run them again once the palette closes
    shown.close();
    flush();
    press();

    expect(ran).toEqual(["copy"]);
});

test("run a destroying key on the focus, not under the pointer", () => {
    // handle a destroying action on a row of the page
    const { actions, ran } = palette();
    const row = document.createElement("button");
    document.body.append(row);
    onTestFinished(() => row.remove());
    actions.handle(drop, { run: () => void ran.push("drop") }, row);

    // press its key with only the pointer on the row, then with the focus on it
    row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
    const spared = [...ran];
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));

    expect({ spared, ran }).toEqual({ spared: [], ran: ["drop"] });
});

test("offer the page's actions around a mounted view's", async () => {
    // mount a view that handles bold and its own zoom
    const { shown, actions, ran } = palette();
    const mounted = document.createElement("div");
    document.body.append(mounted);
    onTestFinished(() => mounted.remove());
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const view = actions.adopt(mounted, { keys: {} }, stopping.signal);
    view.handle(bold, { run: () => void ran.push("bold") });
    view.handle(zoom, { run: () => void ran.push("view zoom") });

    // list them at the view, then start one of the page's and one both handle
    const { actions: listed } = await shown.actions(mounted);
    shown.start(copyLink.reference, mounted);
    shown.start(zoom.reference, mounted);

    // expect the view's before the page's, each once, and the view's zoom
    expect({ names: listed.map(({ name }) => name), ran }).toEqual({
        names: ["bold", "zoom", "copy-link", "send"],
        ran: ["copy", "view zoom"],
    });
});

test("offer the focused app's actions outside it, except what destroys", async () => {
    // mount a view beside a rail of the page
    const { shown, actions, ran } = palette();
    const mounted = document.createElement("div");
    const rail = document.createElement("button");
    document.body.append(mounted, rail);
    onTestFinished(() => void [mounted.remove(), rail.remove()]);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const view = actions.adopt(mounted, { keys: {} }, stopping.signal);
    view.handle(bold, { run: () => void ran.push("bold") });
    view.handle(drop, { run: () => void ran.push("drop") });
    actions.setFrame(() => ({
        isShown: () => true,
        failure: () => null,
        element: mounted,
        document: () => null,
        actions: () => [],
        run: async () => {},
    }));

    // list them at the rail, and press the destroying one's key there and in the view
    const { actions: listed } = await shown.actions(rail);
    rail.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
    const spared = [...ran];
    mounted.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));

    // expect the view's before the page's
    expect({ names: listed.map(({ name }) => name), spared, ran }).toEqual({
        names: ["bold", "drop", "copy-link", "zoom", "send"],
        spared: [],
        ran: ["drop"],
    });
});

test("run the page's action where the focused app's own is disabled", async () => {
    // mount a view over the page, whose own zoom starts disabled
    const { shown, actions, ran } = palette();
    const mounted = document.createElement("div");
    document.body.append(mounted);
    onTestFinished(() => mounted.remove());
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const view = actions.adopt(mounted, { keys: {} }, stopping.signal);
    let isEnabled = false;
    view.handle(zoom, { isEnabled: () => isEnabled, run: () => void ran.push("view zoom") });

    // list the actions and press the key, then again with the view's own enabled
    const { actions: listed } = await shown.actions(mounted);
    const { isCommand } = Keyboard.of(navigator.userAgent);
    const press = () =>
        mounted.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "i",
                ctrlKey: !isCommand,
                metaKey: isCommand,
                shiftKey: true,
                bubbles: true,
            }),
        );
    press();
    isEnabled = true;
    press();

    expect({ names: listed.map(({ name }) => name), ran }).toEqual({
        names: ["copy-link", "zoom", "send"],
        ran: ["zoom", "view zoom"],
    });
});

test("offer and run what a framed app lists before the page's actions", async () => {
    // focus a framed app, which copies a link itself and shows a note
    const { shown, actions, ran } = palette();
    const element = document.createElement("iframe");
    const rail = document.createElement("button");
    const dialog = document.createElement("dialog");
    document.body.append(element, rail, dialog);
    onTestFinished(() => void [element.remove(), rail.remove(), dialog.remove()]);
    const listed = [bold, copyLink].map((action) =>
        actions.paletteEntry(action, null, Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" })),
    );
    actions.setFrame(() => ({
        isShown: () => true,
        failure: () => null,
        element,
        document: () => ({ title: "Plan", icon: null, object: NOTE, creation: null }),
        actions: () => listed,
        run: async ({ name }, input) => void ran.push(`app ${name} ${JSON.stringify(input)}`),
    }));

    // list them at the rail and in a dialog over the app, then run one of each
    const atRail = await shown.actions(rail);
    const inDialog = await shown.actions(dialog);
    shown.start(copyLink.reference, rail);
    shown.start(bold.reference, rail, { size: 2 });
    shown.start(zoom.reference, rail);
    shown.start(copyLink.reference, dialog);

    const names = [atRail, inDialog].map((read) => read.actions.map(({ name }) => name));
    expect({ names, objects: atRail.objects, ran }).toEqual({
        names: [
            ["bold", "copy-link", "zoom", "send"],
            ["copy-link", "zoom", "send"],
        ],
        objects: [NOTE],
        ran: ["app copy-link {}", 'app bold {"size":2}', "zoom", "copy"],
    });
});

test("route Edit menu undo", () => {
    // handle the standard undo on the page, around a mounted view without its own
    const ran: string[] = [];
    const actions = new ActionRegistry();
    actions.handle(undo, { run: () => void ran.push("undo") });
    const shown = new Palette({
        actions,
        navigation: new MemoryNavigation("https://notes.example.test/"),
        declared: [],
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
    });
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    shown.listen(stopping.signal);

    const mounted = document.createElement("button");
    document.body.append(mounted);
    onTestFinished(() => mounted.remove());
    actions.adopt(mounted, { keys: {} }, stopping.signal);

    // choose undo with the page focused, with the view focused, then with a field focused
    chooseUndo();
    mounted.focus();
    chooseUndo();
    const field = document.createElement("textarea");
    document.body.append(field);
    onTestFinished(() => field.remove());
    field.focus();
    chooseUndo();

    expect(ran).toEqual(["undo", "undo"]);
});

/** Press a key on the page, or on an element of it. */
function pressKey(
    key: string,
    options: KeyboardEventInit = {},
    target: Element = document.body,
): void {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...options }));
}

/** Open a page whose focused app loads until it arrives, handling writing on the page. */
function loadingApp() {
    const { actions, ran } = palette();
    actions.handle(write, { run: () => void ran.push("write") });
    const loading = Promise.withResolvers<null>();
    const frame = createRoot((dispose) => {
        onTestFinished(dispose);

        return createMemo(async () => await loading.promise);
    });
    actions.setFrame(frame);

    // let the app arrive, and a waiting press run
    const load = async (): Promise<void> => {
        loading.resolve(null);
        for (let turn = 0; turn < TURNS; turn += 1) {
            await Promise.resolve();
            flush();
        }
    };

    return { ran, load };
}

/** Focus an opening view over a page, which handles writing and dropping once it shows. */
function openingView(start: "opening" | "unknown" = "opening") {
    // open a view whose frame shows nothing yet
    const { shown, actions, navigation, ran } = palette();
    const mounted = document.createElement("div");
    const field = document.createElement("input");
    document.body.append(mounted, field);
    onTestFinished(() => void [mounted.remove(), field.remove()]);
    const [isShown, setShown] = createSignal(false);
    const [failure, setFailure] = createSignal<Failure | null>(null);
    const [isKnown, setKnown] = createSignal(start === "opening");
    const frame = {
        element: mounted,
        isShown,
        failure,
        document: () => null,
        actions: () => [],
        run: async () => {},
    };
    actions.setFrame(() => (isKnown() ? frame : undefined));

    // show the view with its actions, and let a waiting press run
    const show = async (): Promise<void> => {
        const stopping = new AbortController();
        onTestFinished(() => stopping.abort());
        const view = actions.adopt(mounted, { keys: {} }, stopping.signal);
        view.handle(write, { run: () => void ran.push("write") });
        view.handle(drop, { run: () => void ran.push("drop") });
        setKnown(true);
        flush();
        setShown(true);
        flush();
        for (let turn = 0; turn < TURNS; turn += 1) {
            await Promise.resolve();
        }
    };

    return {
        shown,
        ran,
        field,
        navigation,
        show,
        fail: () => setFailure(Failure.of(new Error("gone"))),
    };
}

test.each(["opening", "unknown"] as const)("run a press once an %s view shows", async (start) => {
    // press the view's key twice, an earlier one giving way, before it shows
    const { ran, show } = openingView(start);
    pressKey("w");
    pressKey("w");
    const early = [...ran];
    await show();

    expect({ early, ran }).toEqual({ early: [], ran: ["write"] });
});

test("run a press once the focused app loads", async () => {
    // press the key while the page cannot tell which view it acts in
    const { ran, load } = loadingApp();
    pressKey("w");
    const early = [...ran];
    await load();

    expect({ early, ran }).toEqual({ early: [], ran: ["write"] });
});

test.each([
    { name: "a click", move: () => window.dispatchEvent(new Event("pointerdown")) },
    { name: "another key", move: () => pressKey("x") },
    { name: "a navigation", move: ({ navigation }) => navigation.navigate("/drafts") },
    { name: "a failed view", move: ({ fail }) => fail() },
    { name: "the focus in a field", move: ({ field }) => field.focus() },
    { name: "the open palette", move: ({ shown }) => shown.open(null) },
] satisfies readonly {
    readonly name: string;
    readonly move: (opened: ReturnType<typeof openingView>) => unknown;
}[])("forget a waiting press after $name", async ({ move }) => {
    // press the view's key, then move on before it shows
    const opened = openingView();
    pressKey("w");
    move(opened);
    flush();
    await opened.show();

    expect(opened.ran).toEqual([]);
});

test("let no repeated, typed or destroying press wait for a view", async () => {
    // press each before the view shows, the destroying one last
    const repeated = openingView();
    pressKey("w", { repeat: true });
    await repeated.show();
    const typed = openingView();
    pressKey("w", {}, typed.field);
    await typed.show();
    const destroying = openingView();
    pressKey("d");
    await destroying.show();

    expect([repeated.ran, typed.ran, destroying.ran]).toEqual([[], [], []]);
});
