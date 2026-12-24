import { Keyboard, Localization, Shortcut, SOURCE_LOCALE, t } from "@destack/locale";
import { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { expect, onTestFinished, test } from "@destack/test";
import { defineAction, Keybinding, Place } from "@destack/object";
import { ActionRegistry } from "../page/action.ts";
import { undo } from "../declare/action.ts";
import { flush } from "../solid/reactive.ts";
import { Palette } from "./palette.ts";

/** The package serving the page. */
const NOTES = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");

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
    const shown = new Palette({
        actions,
        declared: [{ ...archive.reference, description: archive.describe() }],
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
    });
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    shown.listen(stopping.signal);

    return { shown, actions, ran, stop: () => stopping.abort() };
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
    document.body.append(field, editable);
    onTestFinished(() => {
        field.remove();
        editable.remove();
    });

    // press the page's keys, then the person's over a page where they rebound copy
    const first = palette();
    press("c");
    press("c", field);
    press("c", editable);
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

test("run a mounted view's keys where the pointer rests", () => {
    // mount a view under the pointer that binds b to bold
    const { actions, ran } = palette();
    const mounted = document.createElement("div");
    const line = document.createElement("p");
    mounted.append(line);
    document.body.append(mounted);
    onTestFinished(() => mounted.remove());
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const bindings = [{ keys: [Shortcut.parse("b")], input: {} }];
    const keys = {
        [DeclarationReference.key(bold.reference)]: Keybinding.of(bold.reference, "page", bindings),
    };
    const view = actions.adopt(mounted, { keys }, stopping.signal);
    view.handle(bold, { run: () => void ran.push("bold") });

    // point at the view's line with nothing focused, and press its key on the page
    line.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));

    expect({ ran, isOpen: document.querySelector("dialog") !== null }).toEqual({
        ran: ["bold"],
        isOpen: false,
    });
});

test("spare what a destroying key would act on under the pointer", () => {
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

test("offer the front view's actions outside it, sparing what destroys", async () => {
    // mount a view in front of the page, beside a rail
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
    actions.setFront(() => ({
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

test("offer and run what a framed app lists before the page's actions", async () => {
    // put a framed app in front, which copies a link itself and shows a note
    const { shown, actions, ran } = palette();
    const element = document.createElement("iframe");
    const rail = document.createElement("button");
    const dialog = document.createElement("dialog");
    document.body.append(element, rail, dialog);
    onTestFinished(() => void [element.remove(), rail.remove(), dialog.remove()]);
    const listed = [bold, copyLink].map((action) =>
        actions.paletteEntry(action, null, Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" })),
    );
    actions.setFront(() => ({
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
