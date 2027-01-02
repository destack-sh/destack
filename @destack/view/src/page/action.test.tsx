import { ObjectPath } from "../declare/address.ts";
import { Localization, type Message, t, argument, plural } from "@destack/locale";
import { expect, expectTypeOf, onTestFinished, test, vi } from "@destack/test";
import { Failure } from "@destack/error";
import {
    createMemo,
    createRoot,
    createSignal,
    Errored,
    flush,
    Loading,
    onCleanup,
    Show,
    untrack,
} from "solid-js";
import { createEffect } from "../solid/effect.ts";
import {
    Undoable,
    archivable,
    templated,
    type Action,
    creating,
    Keybinding,
    defineAction,
    currentObject,
    definePlaceKey,
    ObjectConnectionState,
    ObjectError,
    ObjectSync,
    Place,
    type Choice,
    defineObject,
    definePackage,
    field,
    nested,
    relationship,
    shareable,
    picked,
    searchable,
    selected,
    timed,
    trashable,
    type ObjectType,
    presentable,
} from "@destack/object";
import { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { schema, type JsonObject, JsonValue, present, TimeZone } from "@destack/schema";
import {
    type ActionHandler,
    type ActionPage,
    ActionStatus,
    ActionHost,
    type ActionQuestion,
    ActionRegistry,
    type ActionResult,
    place,
} from "./action.ts";
import { reload, undo } from "../declare/action.ts";
import { none, principal, relation, through } from "@destack/access";
import type { JsonCondition } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { TestObjectStore, testIdentity } from "@destack/object/test";
import { Observable, type SearchResult, Submission, Subscription } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { type ObjectReference, Scope } from "@destack/sync";
import { testWorld } from "../test/browser.ts";
import { frame, stubPopovers } from "../test/dom.ts";
import { LOADING_DELAY } from "../solid/loading.ts";
import { render, wait } from "../test/index.ts";
import { type SearchAccessor, useSearch } from "../scope/index.ts";
import { PageMenu } from "./menu.ts";
import { useAction } from "./state.ts";

/** Bold the selected text of an editor. */
const bold = defineAction({
    name: "bold",
    title: t`Bold`,
    icon: "circle",
    category: t`Format`,
    keybinding: "mod+b",
});

test("press and show the key a person chose", () => {
    // bind bold to another key than its declared one
    const actions = new ActionRegistry();
    const chosen = "mod+shift+x";
    const name = Keybinding.key(DeclarationReference.key(bold.reference), {});
    actions.setShortcuts(() => ({ [name]: chosen }));
    const runs: string[] = [];
    onTestFinished(actions.handle(bold, { run: () => void runs.push("bold") }));

    // press the declared key, then the chosen one
    const press = (key: string, shiftKey: boolean) =>
        actions.press(new KeyboardEvent("keydown", { key, shiftKey, ctrlKey: true }));

    expect([
        press("b", false),
        press("x", true),
        runs,
        actions.shortcut(bold),
        actions.shortcutOf(bold.describe()),
    ]).toEqual([false, true, ["bold"], chosen, chosen]);
});

test("run by the nearest handler", async () => {
    // handle bold in two editors, the inner one only with a selection, and on the page
    const ran: string[] = [];
    const [hasSelection, setSelection] = createSignal(false);
    const outer = document.createElement("section");
    const inner = document.createElement("textarea");
    const other = document.createElement("textarea");
    outer.append(inner);
    document.body.append(outer, other);
    onTestFinished(() => {
        outer.remove();
        other.remove();
    });
    const actions = new ActionRegistry();
    actions.handle(bold, { run: () => void ran.push("page") });
    actions.handle(bold, { run: () => void ran.push("outer") }, outer);
    const stopInner = actions.handle(
        bold,
        {
            run: () => void ran.push("inner"),
            isEnabled: hasSelection,
        },
        inner,
    );

    // run with focus outside both, in the inner editor without and with a selection, then once it stops
    const press = async (focused: HTMLElement) => {
        await actions.run(bold, focused);
    };
    await press(other);
    await press(inner);
    setSelection(true);
    flush();
    await press(inner);
    stopInner();
    await press(inner);

    expect(ran).toEqual(["page", "outer", "inner", "outer"]);
});

test("list runnable actions", async () => {
    // handle bold on the page while enabled
    const [isEnabled, setEnabled] = createSignal(true);
    const actions = new ActionRegistry();
    actions.handle(bold, { run: () => {}, isEnabled });

    // read it enabled, then disabled
    const listed = actions.actions(null).map((action) => action.name);
    setEnabled(false);
    flush();
    const refused = await actions.run(bold, null).catch((error: unknown) => String(error));

    expect({
        listed,
        has: actions.has(bold, null),
        after: actions.actions(null),
        refused,
    }).toEqual({
        listed: ["bold"],
        has: false,
        after: [],
        refused: `TypeError: the page runs no action '${bold.package.id}/bold' now`,
    });
});

test("follow handlers as they change", async () => {
    // handle bold within an editor while it stays handled
    const ran: (Element | null)[] = [];
    const editor = document.createElement("textarea");
    document.body.append(editor);
    onTestFinished(() => editor.remove());
    const actions = new ActionRegistry();
    const listed = createMemo(() => actions.actions(editor).map((action) => action.name));
    const before = listed();
    const stop = actions.handle(
        bold,
        {
            run: ({ element }) => void ran.push(element),
        },
        editor,
    );
    flush();
    const during = listed();

    // run it in the editor, then stop handling it
    await actions.run(bold, editor);
    stop();
    flush();

    expect({
        before,
        during,
        after: listed(),
        ran,
        handled: actions.has(bold, editor),
    }).toEqual({
        before: [],
        during: ["bold"],
        after: [],
        ran: [editor],
        handled: false,
    });
});

/** The week a calendar shows. */
const visibleWeek = definePlaceKey({ name: "visible-week", schema: schema.number() });

/** Plan the week around, under a given title. */
const plan = defineAction({
    name: "plan",
    title: t`Plan this week`,
    icon: "circle",
    keybinding: "p",
    input: { week: visibleWeek, title: schema.string().default("Plan") },
});

/** Read a place showing a week. */
function at(week: number): () => Place {
    return () => new Place().with(visibleWeek, () => week);
}

/** Press a key on an element, taken before when asked, reporting whether it is taken. */
function pressOn(target: HTMLElement, key: string, isTaken = false): boolean {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    if (isTaken) {
        event.preventDefault();
    }
    target.dispatchEvent(event);

    return event.defaultPrevented;
}

/** Lay out a page with a calendar in it and a day in that, and a note beside the calendar. */
function layOut() {
    const calendar = document.createElement("section");
    const day = document.createElement("button");
    const note = document.createElement("button");
    calendar.append(day);
    document.body.append(calendar, note);
    onTestFinished(() => {
        calendar.remove();
        note.remove();
    });

    return { calendar, day, note };
}

test("fill values from places", async () => {
    // give the page's week, the calendar's and the day's
    const { calendar, day, note } = layOut();
    const actions = new ActionRegistry();
    const ran: unknown[] = [];
    actions.handle(plan, { run: ({ element, values }) => void ran.push([element, values]) });
    const stopPage = actions.place(at(1));
    actions.place(at(2), calendar);
    const stopDay = actions.place(at(3), day);

    // run it in the day, beside the calendar, with a week of one's own, and without any
    await actions.run(plan, day);
    await actions.run(plan, note);
    stopDay();
    await actions.run(plan, day, { week: 9, title: "Own" });
    await actions.run(plan, day);
    stopPage();

    // run each with the title's default where none is given
    expect(ran).toEqual([
        [day, { week: 3, title: "Plan" }],
        [note, { week: 1, title: "Plan" }],
        [day, { week: 9, title: "Own" }],
        [day, { week: 2, title: "Plan" }],
    ]);
    await expect(actions.run(plan, note)).rejects.toThrow(
        new TypeError(
            `input 'week' of action '${plan.package.id}/plan' is missing, and no part of the page asks for it`,
        ),
    );
});

test("read a detached element's places once it joins the page", async () => {
    // give a calendar in the page its week, and draw a day apart from it
    const calendar = document.createElement("section");
    const day = document.createElement("button");
    document.body.append(calendar);
    onTestFinished(() => calendar.remove());
    const actions = new ActionRegistry();
    actions.handle(plan, { run: () => undefined });
    actions.place(at(2), calendar);

    // follow the plan's places before and after it joins the calendar
    const { runs, stop } = createRoot((dispose) => ({
        runs: createMemo(() => actions.has(plan, day)),
        stop: dispose,
    }));
    onTestFinished(stop);
    flush();
    const before = runs();
    calendar.append(day);
    await Promise.resolve();
    flush();

    // expect the calendar's places once the day joins
    expect([before, runs()]).toEqual([false, true]);
});

test("run a field's own action over the page's on one key", () => {
    // bind one key to the page's sidebar and to an editor's bold, which runs in fields
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    const outside = document.createElement("button");
    document.body.append(editor, outside);
    onTestFinished(() => void [editor.remove(), outside.remove()]);
    const sidebar = defineAction({
        name: "start.toggle",
        title: t`Toggle sidebar`,
        icon: "panel-left",
        keybinding: "b",
    });
    const strong = defineAction({
        name: "text.bold",
        title: t`Bold`,
        icon: "letter-b",
        keybinding: "b",
        focus: "any",
    });
    const actions = new ActionRegistry();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    actions.listen(closing.signal);
    const ran: string[] = [];
    actions.handle(sidebar, { run: () => void ran.push("sidebar") });
    actions.handle(strong, { run: () => void ran.push("bold") }, editor);

    // press in the editor, then beside it
    pressOn(editor, "b");
    pressOn(outside, "b");

    expect(ran).toEqual(["bold", "sidebar"]);
});

test("leave a disabled field action's key to the page's", () => {
    // bind one key to the page's palette and to an editor's link, which needs a selection
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    document.body.append(editor);
    onTestFinished(() => editor.remove());
    const palette = defineAction({
        name: "palette.open",
        title: t`Open palette`,
        icon: "search",
        keybinding: "k",
        focus: "any",
    });
    const link = defineAction({
        name: "text.link",
        title: t`Link`,
        icon: "link",
        keybinding: "k",
        focus: "any",
    });
    const actions = new ActionRegistry();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    actions.listen(closing.signal);
    const ran: string[] = [];
    let isSelected = false;
    actions.handle(palette, { run: () => void ran.push("palette") });
    actions.handle(link, { run: () => void ran.push("link"), isEnabled: () => isSelected }, editor);

    // press without a selection, then with one
    pressOn(editor, "k");
    isSelected = true;
    pressOn(editor, "k");

    expect(ran).toEqual(["palette", "link"]);
});

test("return to the place before a dialog", () => {
    // open a dialog from a button beside a field
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const actions = new ActionRegistry();
    actions.listen(closing.signal);
    const [origin, input] = [document.createElement("input"), document.createElement("input")];
    const [button, dialog] = [document.createElement("button"), document.createElement("dialog")];
    button.dataset["action"] = "open";
    dialog.append(input);
    document.body.append(origin, button, dialog);
    onTestFinished(() => [origin, button, dialog].forEach((element) => element.remove()));

    // move the focus through the dialog and back to the button
    const path = [origin, button, dialog, input, button];
    const last = path.map((target, index) => {
        const relatedTarget = path[index - 1] ?? null;
        target.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget }));
        flush();

        return actions.last();
    });

    expect(last).toEqual([origin, origin, dialog, input, origin]);
});

test("run a mounted view's keys in its own registry", () => {
    // handle the same key on the page and in a view mounted beside it
    const mounted = document.createElement("div");
    const button = document.createElement("button");
    const outside = document.createElement("button");
    mounted.append(button);
    document.body.append(outside, mounted);
    onTestFinished(() => void [mounted.remove(), outside.remove()]);
    const pick = defineAction({ name: "pick", title: t`Pick`, icon: "circle", keybinding: "p" });
    const page = new ActionRegistry();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    page.listen(closing.signal);
    const view = page.adopt(mounted, {}, closing.signal);
    const ran: string[] = [];
    page.handle(pick, { run: () => void ran.push("page") });
    view.handle(pick, { run: () => void ran.push("view") });

    // focus and press in the view, then beside it
    button.focus();
    flush();
    const last = [view.last(), page.last()];
    pressOn(button, "p");
    pressOn(outside, "p");

    expect({ ran, last }).toEqual({ ran: ["view", "page"], last: [button, null] });
});

test("run the focused app's keys from outside it, except what destroys", () => {
    // mount a view beside a rail and a dialog of the page
    const mounted = document.createElement("div");
    const rail = document.createElement("button");
    const dialog = document.createElement("dialog");
    const inside = document.createElement("button");
    dialog.append(inside);
    document.body.append(mounted, rail, dialog);
    onTestFinished(() => void [mounted.remove(), rail.remove(), dialog.remove()]);
    const pick = defineAction({ name: "pick", title: t`Pick`, icon: "circle", keybinding: "p" });
    const drop = defineAction({
        name: "drop",
        title: t`Drop`,
        icon: "circle",
        keybinding: "d",
        isDestructive: true,
    });
    const page = new ActionRegistry();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    page.listen(closing.signal);
    const view = page.adopt(mounted, {}, closing.signal);
    const ran: string[] = [];
    page.handle(pick, { run: () => void ran.push("page") });
    view.handle(pick, { run: () => void ran.push("view") });
    view.handle(drop, { run: () => void ran.push("drop") });

    // press on the rail before the view is focused, then after, then in the dialog
    pressOn(rail, "p");
    page.setFrame(() => ({
        isShown: () => true,
        failure: () => null,
        element: mounted,
        document: () => null,
        actions: () => [],
        run: async () => {},
    }));
    pressOn(rail, "p");
    pressOn(rail, "d");
    pressOn(inside, "p");
    pressOn(mounted, "d");

    // expect the rail to stay the page's own, and the view to have its own element alone
    const contained = [page, view].map((each) => [each.isIn(rail), each.isIn(mounted)]);
    expect({ ran, contained }).toEqual({
        ran: ["page", "view", "page", "drop"],
        contained: [
            [true, false],
            [false, true],
        ],
    });
});

test("run keys in the focused one of two open apps", () => {
    // mount two apps side by side, beside a rail of the page
    const [left, right, rail] = ["div", "div", "button"].map((name) => {
        const element = document.createElement(name);
        document.body.append(element);
        onTestFinished(() => element.remove());

        return element;
    });
    const pick = defineAction({ name: "pick", title: t`Pick`, icon: "circle", keybinding: "p" });
    const page = new ActionRegistry();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    page.listen(closing.signal);
    const ran: string[] = [];
    const apps = { left, right };
    for (const [name, element] of Object.entries(apps)) {
        const app = page.adopt(present(element, "an app's element"), {}, closing.signal);
        app.handle(pick, { run: () => void ran.push(name) });
    }

    // focus the right app, press on the rail and in the left one, then focus the left one
    let focused: "left" | "right" = "right";
    page.setFrame(() => ({
        isShown: () => true,
        failure: () => null,
        element: present(apps[focused], "the focused app's element"),
        document: () => null,
        actions: () => [],
        run: async () => {},
    }));
    pressOn(present(rail, "the rail"), "p");
    pressOn(present(left, "the left app"), "p");
    focused = "left";
    pressOn(present(rail, "the rail"), "p");

    expect(ran).toEqual(["right", "left", "left"]);
});

test("run what is around the focused app from outside it", () => {
    // mount a view in a pane, beside a rail of the page
    const pane = document.createElement("div");
    const mounted = document.createElement("div");
    const rail = document.createElement("button");
    pane.append(mounted);
    document.body.append(pane, rail);
    onTestFinished(() => void [pane.remove(), rail.remove()]);
    const shut = defineAction({ name: "shut", title: t`Shut`, icon: "circle", keybinding: "s" });
    const page = new ActionRegistry();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    page.listen(closing.signal);
    page.adopt(mounted, {}, closing.signal);

    // handle the action at the pane, then at the rail too
    const ran: string[] = [];
    page.handle(shut, { run: () => void ran.push("pane") }, pane);
    pressOn(rail, "s");
    page.setFrame(() => ({
        isShown: () => true,
        failure: () => null,
        element: mounted,
        document: () => null,
        actions: () => [],
        run: async () => {},
    }));
    pressOn(rail, "s");
    pressOn(document.body, "s");
    page.handle(shut, { run: () => void ran.push("rail") }, rail);
    pressOn(rail, "s");

    expect(ran).toEqual(["pane", "pane", "rail"]);
});

test("run a mounted view's keys where the pointer rests, as nothing has the focus", () => {
    // handle one key on the page and in a mounted view
    const mounted = document.createElement("div");
    const inside = document.createElement("span");
    const outside = document.createElement("span");
    mounted.append(inside);
    document.body.append(outside, mounted);
    onTestFinished(() => void [mounted.remove(), outside.remove()]);
    const pick = defineAction({ name: "pick", title: t`Pick`, icon: "circle", keybinding: "p" });
    const page = new ActionRegistry();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    page.listen(closing.signal);
    const view = page.adopt(mounted, {}, closing.signal);
    const ran: string[] = [];
    page.handle(pick, { run: () => void ran.push("page") });
    view.handle(pick, { run: () => void ran.push("view") });

    // point into the view and press, then point beside it and press
    inside.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    pressOn(document.body, "p");
    outside.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    pressOn(document.body, "p");

    expect(ran).toEqual(["view", "page"]);
});

test("run by the person's keys", async () => {
    // handle two actions on the same key, one in the calendar, and bind a third to the person's
    const { calendar, day, note } = layOut();
    const input = document.createElement("input");
    calendar.append(input);
    const pick = defineAction({ name: "pick", title: t`Pick`, icon: "circle", keybinding: "p" });
    const [keys, setKeys] = createSignal<Readonly<Record<string, string | null>>>({});
    const actions = new ActionRegistry({ shortcuts: keys });
    const ran: string[] = [];
    actions.handle(pick, { run: () => void ran.push("page") });
    actions.handle(plan, { run: () => void ran.push("calendar") }, calendar);
    actions.place(at(1));
    const closing = new AbortController();
    actions.listen(closing.signal);

    // press in the day, beside the calendar, in a field, and one something took
    const pressed = [
        pressOn(day, "p"),
        pressOn(note, "p"),
        pressOn(input, "p"),
        pressOn(day, "p", true),
    ];
    setKeys({ [DeclarationReference.key(plan.reference)]: "q" });
    flush();
    pressed.push(pressOn(day, "p"), pressOn(day, "q"));
    closing.abort();
    pressed.push(pressOn(day, "q"));
    await Promise.resolve();

    expect({
        pressed,
        ran,
        keys: [actions.keybindings(plan), actions.keybindings(pick)].map((bindings) =>
            bindings.flatMap(({ key }) => key),
        ),
    }).toEqual({
        pressed: [true, true, false, true, true, true, false],
        ran: ["calendar", "page", "page", "calendar"],
        keys: [["q"], ["p"]],
    });
});

test("override view keys", () => {
    // bind pick to v in the view, then to w for the person
    const pick = defineAction({ name: "pick", title: t`Pick`, icon: "circle", keybinding: "p" });
    const other = defineAction({ name: "other", title: t`Other`, icon: "circle", keybinding: "o" });
    const [keys, setKeys] = createSignal<Readonly<Record<string, string | null>>>({});
    const actions = new ActionRegistry({
        shortcuts: keys,
        keys: {
            [DeclarationReference.key(pick.reference)]: Keybinding.of(
                pick.reference,
                pick.focus,
                "v",
            ),
        },
    });
    const keysOf = (action: Action) => actions.keybindings(action).flatMap(({ key }) => key);
    const viewed = [keysOf(pick), keysOf(other)];
    setKeys({ [DeclarationReference.key(pick.reference)]: "w" });
    flush();

    expect([...viewed, keysOf(pick)]).toEqual([["v"], ["o"], ["w"]]);
});

test("offer and find the choices and keys a handler accepts", async () => {
    // move a day up or down in the calendar, which takes no move to the left
    const step = defineAction({
        name: "step",
        title: t`Move`,
        icon: "circle",
        input: {
            direction: field.enum({
                up: { title: t`Up` },
                down: { title: t`Down` },
                left: { title: t`Left` },
            }),
        },
        keybinding: [
            { keys: "u", input: { direction: "up" } },
            { keys: "l", input: { direction: "left" } },
        ],
    });
    const { calendar, day } = layOut();
    const actions = new ActionRegistry();
    const ran: unknown[] = [];
    actions.handle(
        step,
        {
            accepts: ({ direction }) => direction !== "left",
            run: ({ values }) => void ran.push(values.direction),
        },
        calendar,
    );
    const closing = new AbortController();
    actions.listen(closing.signal);
    onTestFinished(() => closing.abort());

    // list the directions, then press both keys in the day
    const [input] = actions.asked(step, day);
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const direction = present(input, "the direction");
    const listed = await actions.choices(step, direction, day, {}, "", localization);
    const found = await actions.choices(step, direction, day, {}, "do", localization);
    const pressed = [pressOn(day, "u"), pressOn(day, "l")];
    await Promise.resolve();

    // expect the accepted directions, down alone for a search, and the key of the accepted one
    expect({ listed: [...listed, ...found].map(({ value }) => value), pressed, ran }).toEqual({
        listed: ["up", "down", "down"],
        pressed: [true, false],
        ran: ["up"],
    });
});

test("list only the inputs whose handler gives them choices", () => {
    // rename a day in the calendar, which suggests its names and fails to suggest colors
    const rename = defineAction({
        name: "rename",
        title: t`Rename`,
        icon: "circle",
        input: {
            title: field.string(schema.string()).labeled(t`Title`),
            note: field.string(schema.string()).labeled(t`Note`),
            color: field.string(schema.string()).labeled(t`Color`),
        },
    });
    const { calendar, day, note } = layOut();
    const actions = new ActionRegistry();
    actions.handle(
        rename,
        {
            choices: (input) => {
                if (input === "color") {
                    throw new TypeError("the colors are out of reach");
                }

                return input === "title" ? [{ value: "rest", title: "Rest" }] : [];
            },
            run: () => undefined,
        },
        calendar,
    );
    const listedAt = (element: Element) =>
        rename.inputs
            .filter((input) => actions.isListed(rename, input, element))
            .map(({ name }) => name);

    // list the colors too, whose list then shows its failure
    expect([listedAt(day), listedAt(note)]).toEqual([["title", "color"], []]);
});

test("describe actions as menu entries at an element", () => {
    // run, turn on, pick a direction, and enter a day, each handled in the calendar
    const step = defineAction({
        name: "step",
        title: t`Move`,
        icon: "circle",
        input: { direction: field.enum({ up: { title: t`Up` }, down: { title: t`Down` } }) },
        keybinding: "mod+m",
    });
    const due = defineAction({
        name: "due",
        title: t`Set due date`,
        icon: "circle",
        input: { day: field.date() },
    });
    const pin = defineAction({ name: "pin", title: t`Pin`, icon: "circle" });
    const remove = defineAction({
        name: "remove",
        title: t`Remove`,
        icon: "circle",
        isDestructive: true,
    });
    const { calendar, day, note } = layOut();
    const actions = new ActionRegistry();
    for (const action of [step, due, remove]) {
        actions.handle(action, { run: () => undefined }, calendar);
    }
    actions.handle(pin, { run: () => undefined, isOn: () => true }, calendar);

    // describe each in the day, and none outside the calendar
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const entries = [step, due, pin, remove].map((action) =>
        actions.entry(action, day, localization),
    );
    const outside = actions.entry(pin, note, localization);

    // expect a pick, an enter, a check and a destructive run, each with its input described
    const [direction] = actions.asked(step, day);
    const [date] = actions.asked(due, day);
    expect({ entries, outside }).toEqual({
        entries: [
            {
                action: step.reference,
                title: "Move",
                icon: "circle",
                shortcut: actions.shortcut(step) ?? null,
                isDestructive: false,
                isRemoval: false,
                isRestoration: false,
                isMain: false,
                origin: { kind: "engine" },
                isEnabled: true,
                state: {
                    kind: "pick",
                    input: present(direction, "the direction").describe(),
                    isRepeated: false,
                    creation: null,
                },
            },
            {
                action: due.reference,
                title: "Set due date",
                icon: "circle",
                shortcut: null,
                isDestructive: false,
                isRemoval: false,
                isRestoration: false,
                isMain: false,
                origin: { kind: "engine" },
                isEnabled: true,
                state: { kind: "enter", input: present(date, "the day").describe() },
            },
            {
                action: pin.reference,
                title: "Pin",
                icon: "circle",
                shortcut: null,
                isDestructive: false,
                isRemoval: false,
                isRestoration: false,
                isMain: false,
                origin: { kind: "engine" },
                isEnabled: true,
                state: { kind: "check", isOn: true },
            },
            {
                action: remove.reference,
                title: "Remove",
                icon: "circle",
                shortcut: null,
                isDestructive: true,
                isRemoval: true,
                isRestoration: false,
                isMain: false,
                origin: { kind: "engine" },
                isEnabled: true,
                state: { kind: "run" },
            },
        ],
        outside: undefined,
    });
});

test("run keys on the hovered item", async () => {
    // handle an action and a destructive one in the calendar
    const { calendar, day } = layOut();
    const remove = defineAction({
        name: "remove",
        title: t`Remove`,
        icon: "circle",
        keybinding: "x",
        isDestructive: true,
    });
    const actions = new ActionRegistry();
    const ran: string[] = [];
    actions.handle(plan, { run: () => void ran.push("plan") }, calendar);
    actions.handle(remove, { run: () => void ran.push("remove") }, calendar);
    actions.place(at(1));
    const closing = new AbortController();
    actions.listen(closing.signal);
    onTestFinished(() => closing.abort());

    // press on the page, then with the pointer on the day, then with the focus in the day
    const before = pressOn(document.body, "p");
    day.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    const pointed = [pressOn(document.body, "p"), pressOn(document.body, "x")];
    const focused = pressOn(day, "x");
    await Promise.resolve();

    expect({ before, pointed, focused, ran }).toEqual({
        before: false,
        pointed: [true, false],
        focused: true,
        ran: ["plan", "remove"],
    });
});

test("read inputs from the handler", async () => {
    // handle a move on the page without either, and in a task with both
    const move = defineAction({
        name: "move",
        title: t`Move`,
        icon: "circle",
        input: { to: schema.string() },
    });
    const task = document.createElement("article");
    document.body.append(task);
    onTestFinished(() => task.remove());
    const actions = new ActionRegistry();
    actions.handle(move, { run: () => undefined });
    actions.handle(
        move,
        {
            run: () => undefined,
            current: (input, element) => [input, element === task ? "task" : "page"],
            target: () => "Pack",
        },
        task,
    );
    const [input] = move.inputs;
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const read = async (element: Element | null) =>
        input === undefined
            ? undefined
            : [
                  actions.current(move, input, element),
                  await actions.targetTitle(move, element, localization),
              ];

    expect([await read(task), await read(null)]).toEqual([
        [["to", "task"], "Pack"],
        [undefined, undefined],
    ]);
});

test("title a set value and leave out an unset one", async () => {
    // size a task by a listed size
    const size = defineAction({
        name: "size",
        title: t`Size`,
        icon: "circle",
        input: { size: field.enum(["small", "large"]).labeled(t`size`) },
    });
    const [set, setSet] = createSignal<JsonValue>("large");
    const actions = new ActionRegistry();
    actions.handle(size, { run: () => undefined, current: () => [set()] });
    const { container } = render(
        () => {
            const own = useAction(() => ({ action: size, element: null }));

            return (
                <Loading fallback="">
                    <output>{titlesOf(own.current())}</output>
                </Loading>
            );
        },
        { actions },
    );
    const shows = async (text: string) => {
        await expect
            .poll(() => {
                flush();

                return container.textContent;
            })
            .toBe(text);
    };

    // expect the listed title, then none once unset
    await shows("large");
    setSet(null);
    await shows("");
});

test("run stroke sequences", async () => {
    // bind a sequence, and the first key of another by itself
    const ran: string[] = [];
    const go = defineAction({ name: "go", title: t`Go`, icon: "circle", keybinding: "g m" });
    const mark = defineAction({ name: "mark", title: t`Mark`, icon: "circle", keybinding: "m" });
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const actions = new ActionRegistry();
    actions.handle(go, { run: () => void ran.push("go") });
    actions.handle(mark, { run: () => void ran.push("mark") });
    actions.listen(closing.signal);
    const taken = ["g", "m", "g", "Escape", "m", "g", "x", "g", "Shift", "m"].map((key) => {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        document.body.dispatchEvent(event);

        return event.defaultPrevented;
    });
    await Promise.resolve();

    expect({ ran, taken }).toEqual({
        ran: ["go", "mark", "go"],
        taken: [true, true, true, true, true, true, false, true, false, true],
    });
});

test("leave Escape to an open popover", async () => {
    // bind Escape on the page, around an open popover with a button
    stubPopovers();
    const ran: string[] = [];
    const clear = defineAction({
        name: "clear",
        title: t`Clear`,
        icon: "circle",
        keybinding: "escape",
    });
    const closing = new AbortController();
    const actions = new ActionRegistry();
    actions.handle(clear, { run: () => void ran.push("clear") });
    actions.listen(closing.signal);
    const popover = document.createElement("div");
    const button = document.createElement("button");
    popover.append(button);
    document.body.append(popover);
    popover.showPopover();
    onTestFinished(() => {
        closing.abort();
        popover.remove();
    });

    // press it in the popover, then on the page
    const isPrevented = [button, document.body].map((target) => {
        const event = new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
        });
        target.dispatchEvent(event);

        return event.defaultPrevented;
    });
    await Promise.resolve();

    expect({ ran, isPrevented }).toEqual({ ran: ["clear"], isPrevented: [false, true] });
});

test("list actions once their handlers load", async () => {
    // enable an action by the size of a list that loads
    const next = defineAction({ name: "next", title: t`Next`, icon: "circle" });
    const loading = Promise.withResolvers<number>();
    const size = createRoot((dispose) => {
        onTestFinished(dispose);

        return createMemo(() => loading.promise);
    });
    const actions = new ActionRegistry();
    actions.handle(next, { isEnabled: () => untrack(size) > 0, run: () => undefined });

    // ask for the actions from an effect before the list loads
    const asked = Promise.withResolvers<Action[][]>();
    createRoot((dispose) => {
        onTestFinished(dispose);
        createEffect(
            () => null,
            () => {
                Promise.all([actions.at(null), actions.on(null)]).then(asked.resolve, asked.reject);
            },
        );
    });
    flush();
    loading.resolve(1);
    const [listed, nearest] = await asked.promise;

    expect([listed?.map(({ name }) => name), nearest]).toEqual([["next"], []]);
});

test("list nearest actions", async () => {
    // handle actions on tabs and on notes in the page, with a tab in a note
    const tabs = definePlaceKey({ name: "tabs", schema: schema.array(schema.string()) });
    const notes = definePlaceKey({ name: "notes", schema: schema.array(schema.string()) });
    const search = defineAction({ name: "search", title: t`Search`, icon: "circle" });
    const close = defineAction({ name: "close", title: t`Close`, icon: "circle", input: { tabs } });
    const next = defineAction({
        name: "next",
        title: t`Next`,
        icon: "circle",
        input: { tabs: tabs.exactOptional() },
    });
    const archive = defineAction({
        name: "archive",
        title: t`Archive`,
        icon: "circle",
        input: { notes },
    });
    const note = document.createElement("article");
    const tab = document.createElement("div");
    note.append(tab);
    document.body.append(note);
    onTestFinished(() => note.remove());
    const actions = new ActionRegistry();
    for (const each of [search, close, next, archive]) {
        actions.handle(each, { run: () => undefined });
    }
    actions.place(() => new Place().with(notes, () => ["note"]), note);
    actions.place((on) => (on === tab ? new Place().with(tabs, () => ["tab"]) : new Place()), tab);
    const on = async (element: Element | null) =>
        (await actions.on(element)).map(({ name }) => name);

    expect({
        tab: [await on(tab), actions.targetAt(tab)?.element === tab],
        note: [await on(note), actions.targetAt(note)?.element === note],
        page: [await on(null), actions.targetAt(null)],
        running: [tab, note, null].map((each) => actions.actions(each).map(({ name }) => name)),
    }).toEqual({
        tab: [["close", "next"], true],
        note: [["archive"], true],
        page: [[], undefined],
        running: [
            ["search", "close", "next", "archive"],
            ["search", "next", "archive"],
            ["search", "next"],
        ],
    });
});

test("run an action on any object", async () => {
    // handle an action on any object, on a page of one note and on lists of selected notes
    const note = {
        packageId: PackageId.parse("package-019f7480-0000-7000-8000-000000000001"),
        type: "note",
        scope: "space-019f7480-0000-7000-8000-000000000002",
    };
    const shown = { ...note, id: "note-019f7480-0000-7000-8000-000000000003" };
    const one = { ...note, id: "note-019f7480-0000-7000-8000-000000000004" };
    const other = { ...note, id: "note-019f7480-0000-7000-8000-000000000005" };
    const copy = defineAction({
        name: "copy",
        title: t`Copy`,
        icon: "link",
        input: { object: currentObject },
    });
    const page = document.createElement("article");
    const single = document.createElement("div");
    const several = document.createElement("div");
    page.append(single, several);
    document.body.append(page);
    onTestFinished(() => page.remove());
    const actions = new ActionRegistry();
    const ran: string[] = [];
    actions.handle(copy, { run: ({ values }) => void ran.push(values.object.id) });
    actions.place(() => Place.current(shown), page);
    actions.place(() => Place.selected([one]), single);
    actions.place(() => Place.selected([one, other]), several);

    // list it on each, then run it on those it lists on
    const elements = [page, single, several, null];
    const listed = await Promise.all(
        elements.map(async (element) => (await actions.on(element)).map(({ name }) => name)),
    );
    await actions.run(copy, page, {});
    await actions.run(copy, single, {});

    expect({ listed, ran }).toEqual({
        listed: [["copy"], ["copy"], [], []],
        ran: [shown.id, one.id],
    });
});

test("act on the object of a link, unless selected around it", () => {
    // link a note from a row that selects it, and another from the same row
    const note = {
        packageId: PackageId.parse("package-019f7480-0000-7000-8000-000000000001"),
        type: "note",
        scope: "space-019f7480-0000-7000-8000-000000000002",
    };
    const one = { ...note, id: "note-019f7480-0000-7000-8000-000000000003" };
    const two = { ...note, id: "note-019f7480-0000-7000-8000-000000000004" };
    const other = { ...note, id: "note-019f7480-0000-7000-8000-000000000005" };
    const row = document.createElement("div");
    document.body.append(row);
    onTestFinished(() => row.remove());
    const actions = new ActionRegistry();
    actions.place(() => Place.selected([one, two]), row);
    const read = (linked: ObjectReference) => {
        const link = document.createElement("a");
        link.setAttribute(ObjectPath.attribute, ObjectPath.of(linked));
        row.append(link);
        const places = actions.places(link);

        return { places: places.map((each) => each.toJSON()), one: Place.one(places) };
    };

    // expect the selection for its own note, and the other note before it
    const both = Place.selected([one, two]).toJSON();
    expect([read(one), read(other)]).toEqual([
        { places: [both], one: undefined },
        { places: [Place.current(other).toJSON(), both], one: other },
    ]);
});

test("press a key on a link for the object around it", () => {
    // link a note in the row of another, and handle a key on the row's
    const note = {
        packageId: PackageId.parse("package-019f7480-0000-7000-8000-000000000001"),
        type: "note",
        scope: "space-019f7480-0000-7000-8000-000000000002",
    };
    const own = { ...note, id: "note-019f7480-0000-7000-8000-000000000003" };
    const linked = { ...note, id: "note-019f7480-0000-7000-8000-000000000004" };
    const row = document.createElement("div");
    const link = document.createElement("a");
    link.href = "#note";
    link.setAttribute(ObjectPath.attribute, ObjectPath.of(linked));
    row.append(link);
    document.body.append(row);
    onTestFinished(() => row.remove());
    const pick = defineAction({ name: "pick", title: t`Pick`, icon: "circle", keybinding: "p" });
    const actions = new ActionRegistry();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    actions.listen(closing.signal);
    actions.place(() => Place.current(own), row);
    const ran: unknown[] = [];
    actions.handle(pick, { run: ({ element }) => void ran.push(actions.object(element)) });

    // press with the focus on the link, then with the pointer on it, and run it from a menu
    pressOn(link, "p");
    link.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    pressOn(document.body, "p");
    actions.start(pick, link);

    expect(ran).toEqual([own, own, linked]);
});

test("list selected objects", () => {
    const note = {
        packageId: PackageId.parse("package-019f7480-0000-7000-8000-000000000001"),
        type: "note",
        scope: "space-019f7480-0000-7000-8000-000000000002",
        id: "note-019f7480-0000-7000-8000-000000000003",
    };
    const list = document.createElement("div");
    document.body.append(list);
    onTestFinished(() => list.remove());
    const actions = new ActionRegistry();
    actions.place(() => Place.selected([note]), list);

    expect([actions.selection(list), actions.selection(null)]).toEqual([[note], []]);
});

test("type action values", () => {
    type Values = Parameters<Parameters<typeof handlePlan>[0]["run"]>[0]["values"];

    // type the defaulted title as given, since the run fills it
    expectTypeOf<Values["week"]>().toEqualTypeOf<number>();
    expectTypeOf<Values["title"]>().toEqualTypeOf<string>();
    expectTypeOf<{ readonly week: string }>().not.toExtend<Values>();
});

/** Handle planning the week, typed by its inputs. */
function handlePlan(handler: ActionHandler<PlanInputs>): void {
    new ActionRegistry().handle(plan, handler);
}

/** The inputs of planning the week. */
type PlanInputs = typeof plan extends Action<infer Inputs> ? Inputs : never;

test("read where actions run in a computation", () => {
    // attach a host, then read its context
    const actions = new ActionRegistry();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const space = principal.space.reference(
        Scope.universe.id,
        "space-01996ab0-0000-7000-8000-000000000002",
    );
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: space.id,
            installation: "installation-1",
            person: PERSON,
        },
        closing.signal,
    );
    const { tab } = testWorld();
    const read = createRoot(() => createMemo(() => actions.context(tab).scope));

    expect(read()).toEqual(space.id);
});

test("refuse a value the action does not take", async () => {
    // give a wrong name past the types, as an action of any inputs lets through
    const actions = new ActionRegistry();
    const loose: Action = bold;
    const ran = actions.run(loose, null, { parent: "note-1" });

    await expect(ran).rejects.toEqual(
        new TypeError(`value 'parent' of action '${bold.package.id}/bold' is unknown`),
    );
});

test("report failed actions", async () => {
    // run an action whose error is declared, then one whose error is not
    const told: Omit<ActionResult, "message">[] = [];
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => report.mockRestore());
    const actions = new ActionRegistry();
    const broken = new TypeError("broken");
    const refused = ObjectError.of("CALL_BLOCKED", "cannot bold: locked");
    const failures: Error[] = [refused, broken];
    actions.handle(bold, {
        run: () => {
            throw failures.shift() ?? broken;
        },
    });
    const stop = actions.report(({ message: _message, ...result }) => void told.push(result));
    actions.start(bold, null);
    actions.start(bold, null);
    await Promise.resolve();
    stop();

    // tell nobody once the part goes, reporting instead
    failures.push(refused);
    actions.start(bold, null);
    await Promise.resolve();

    expect({ told, reported }).toEqual({
        told: [
            {
                kind: "failed",
                key: `action-${bold.package.id}/bold`,
                description: ObjectError.reasons.CALL_BLOCKED.description,
                arguments: {},
            },
            {
                kind: "failed",
                key: `action-${bold.package.id}/bold`,
                description: null,
                arguments: {},
            },
        ],
        reported: [broken, refused],
    });
});

test("ask the person to lift a refusal they can lift", async () => {
    // refuse a run twice under a missing grant
    const told: Omit<ActionResult, "message">[] = [];
    const asked: string[] = [];
    const leaves = [true, false];
    const consent = (refusal: Failure) => {
        asked.push(refusal.reason);

        return leaves.shift() ?? false;
    };
    const actions = new ActionRegistry({ consent });
    const permission = { packageId: bold.package.id, type: "note", name: "write" };
    const grant = "grant-00000000-0000-7000-8000-000000000001";
    const denied = ObjectError.of("GRANT_DENIED", "'write' on note is forbidden: outside grant", {
        data: { permission, scope: "space-1", objectId: null, grant },
    });
    actions.handle(bold, {
        run: () => {
            throw denied;
        },
    });
    actions.report(({ message: _message, ...result }) => void told.push(result));
    actions.start(bold, null);
    actions.start(bold, null);
    await Promise.resolve();

    // tell the failure only where the page stays
    expect({ asked, told }).toEqual({
        asked: ["GRANT_DENIED", "GRANT_DENIED"],
        told: [
            {
                kind: "failed",
                key: `action-${bold.package.id}/bold`,
                description: ObjectError.reasons.GRANT_DENIED.description,
                arguments: { permission, scope: "space-1", objectId: null, grant },
            },
        ],
    });
});

test("tell a background refusal without leaving the page", () => {
    // refuse a background call under a missing grant, on a page that would leave to ask
    const told: Omit<ActionResult, "message">[] = [];
    const asked: string[] = [];
    const actions = new ActionRegistry({ consent: (refusal) => asked.push(refusal.reason) > 0 });
    const permission = { packageId: bold.package.id, type: "note", name: "create" };
    const grant = "grant-00000000-0000-7000-8000-000000000001";
    const denied = ObjectError.of("GRANT_DENIED", "'create' on note is forbidden: outside grant", {
        data: { permission, scope: "space-1", objectId: null, grant },
    });
    actions.report(({ message: _message, ...result }) => void told.push(result));
    actions.refuse({ key: "call-note.create", message: () => t`Create note` }, denied);

    // expect the page to stay, with the refusal told
    expect({ asked, told }).toEqual({
        asked: [],
        told: [
            {
                kind: "failed",
                key: "call-note.create",
                description: ObjectError.reasons.GRANT_DENIED.description,
                arguments: { permission, scope: "space-1", objectId: null, grant },
            },
        ],
    });
});

test("leave a revoked session's failed changes to the page", () => {
    // fail two changes with a revoked session
    const told: Omit<ActionResult, "message">[] = [];
    const actions = new ActionRegistry();
    actions.report(({ message: _message, ...result }) => void told.push(result));
    const revoked = Failure.error(
        Failure.http("UNAUTHORIZED", "authentication required: the person's session revoked"),
    );
    actions.fail({ key: "call-presence.create", message: () => t`Create presence` }, revoked);
    actions.refuse({ key: "call-receipt.create", message: () => t`Create receipt` }, revoked);

    // expect no part told
    expect(told).toEqual([]);
});

test("span a run to the frame painting its result", async () => {
    // run a handled action on a page spanning its actions
    const { simulation, tab } = testWorld();
    const actions = new ActionRegistry({ environment: tab });
    actions.handle(bold, { run: () => undefined });
    await actions.run(bold, null);
    const spanned = () =>
        simulation.telemetry.spans
            .filter((span) => span.name === "destack.view.action")
            .map((span) => span.attributes["destack.action.key"]);

    // expect the span open until the next frame paints, then one ended with the action's key
    const before = spanned();
    await frame();
    expect({ before, after: spanned() }).toEqual({
        before: [],
        after: [DeclarationReference.key(bold.reference)],
    });
});

/** A board with cards. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: [principal.space],
        fields: {},
        container: "scope",
        access: {
            relations: { owner: { subjects: [principal.space] } },
            permissions: { read: none(), manage: relation("owner") },
        },
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

/** Cards of a board, each open or done. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: board,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(schema.string()).labeled(t`title`),
            status: field
                .enum(["open", "done"])
                .default("open")
                .labeled(t`status`, "contrast"),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
        traits: [searchable({ text: ["title"] })],
    },
    (method) => ({
        list: method.list(),
        create: method.create(),
        update: method.update(),
        delete: method.delete(),
    }),
);

/** Finish the selected open cards. */
const finish = defineAction({
    name: "card.finish",
    title: t`Finish`,
    icon: "circle",
    keybinding: "f",
    input: { cards: selected(card, { status: "open" }) },
    call: ({ cards }) => cards.prepare("update", { status: "done" }),
});

/** Put cards after another. */
const follow = defineAction({
    name: "card.follow",
    title: t`Put after…`,
    icon: "circle",
    input: { cards: selected(card), after: picked(card) },
    call: ({ cards, after }) => cards.prepare("update", { title: after.title }),
});

/** Add a card to the board. */
const add = defineAction({
    name: "card.add",
    title: t`New card`,
    icon: "circle",
    keybinding: "c",
    input: { title: field.string(schema.string()).labeled(t`title`) },
    call: ({ title }) => card.prepare("create", { title }),
});

/** Add a card to the board, done or open as the person may choose. */
const addMarked = defineAction({
    name: "card.addMarked",
    title: t`New marked card`,
    icon: "circle",
    input: {
        title: field.string(schema.string()).labeled(t`title`),
        status: field.enum(["open", "done"]).optional(),
    },
    call: ({ title, status }) => card.prepare("create", { title, status: status ?? "open" }),
});

/** Set where cards stand. */
const markCard = defineAction({
    name: "card.mark",
    title: t`Mark`,
    icon: "circle",
    input: { cards: selected(card), state: field.enum(["open", "done"]) },
    call: ({ cards, state }) => cards.prepare("update", { status: state }),
});

/** The person at the page. */
const PERSON = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000003",
);

/** Another person. */
const OTHER = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000004",
);

/** Open two boards of a space on the person's device. */
async function openBoards<const Objects extends Readonly<Record<string, ObjectType>>>(
    objects: Objects,
    others: readonly ObjectType[] = [],
) {
    // serve the package's types in a public space, others at the home alone
    const { simulation } = testWorld();
    const own = Object.values(objects).filter((each) => each.package.id === board.package.id);
    const served = definePackage({ ...testIdentity, objects: [board, ...own, ...others] });
    const home = await TestObjectStore.open({ simulation, packages: [served] });
    onTestFinished(() => home[Symbol.asyncDispose]());

    // create two boards as the space
    const space = home.as(principal.space.reference(Scope.universe.id, home.scope)).client(served);
    const [first, second] = [
        await space.board.create({ scope: home.scope }),
        await space.board.create({ scope: home.scope }),
    ];
    const environment = simulation.environment("view");
    const open = async (scope: string) => {
        // open the board on the device
        const storage = await TestDatabase.create(DeviceReplica.tables(objects), { environment });
        await DeviceReplica.migrate(storage.database, scope, objects);
        const client = await DeviceReplica.open({
            environment,
            database: storage.database,
            objects,
            scope,
            caller: PERSON,
            remote: home.as(PERSON).connect(served, { scope }),
        });

        // run the device, and wait for its access
        const running = new AbortController();
        const run = client.$run(running.signal);
        onTestFinished(async () => {
            running.abort();
            await run.catch((error: unknown) => {
                // fail on any failure but the abort
                if (error !== running.signal.reason) {
                    throw error;
                }
            });
            await client.$close();
            await storage.close();
        });
        await client.$ready;

        // subscribe to the objects of each type
        for (const type of Object.values(objects)) {
            const subscribed = client.$collection(type).findMany().subscribe();
            onTestFinished(() => subscribed.close());
        }

        return client;
    };

    return [await open(first.id), await open(second.id), open, home.scope, home] as const;
}

/** Open a page with two boards and some cards on them, answering questions from a list. */
async function openPage() {
    // open both boards, and attach them to the page's actions
    const [first, second] = await openBoards({ card });
    const actions = new ActionRegistry();

    // end the first board's client when the test does
    const ending = new AbortController();
    Object.defineProperty(first, "$end", { value: ending.signal });

    // stop following the undo with the test
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([
                [first.$scope, first],
                [second.$scope, second],
            ]),
            scope: first.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    for (const action of [finish, follow, add]) {
        actions.offer(action);
    }

    // add cards, and read the cards of both boards by title
    const cards: ObjectReference[] = [];
    for (const [client, title] of [
        [first, "Apples"],
        [first, "Bread"],
        [second, "Cheese"],
    ] as const) {
        const { id } = await client.card.create({ title });
        cards.push(card.policy.reference(client.$scope, id));
    }
    const state = async () =>
        (
            await Promise.all(
                [first, second].map(async (client) => {
                    const live = client
                        .$collection(card)
                        .findMany({ orderBy: { title: "asc" } })
                        .subscribe();
                    const rows = await live.read();
                    await live.close();

                    return rows;
                }),
            )
        ).map((rows) => rows.map((row) => `${row.title} ${row.status}`));

    return { actions, cards, clients: [first, second] as const, ending, state };
}

test("follow whether the person may run an action", async () => {
    // answer each permission when the test does
    const { actions, cards, clients } = await openPage();
    const [client] = clients;
    const apples = present(cards[0], "the first card");
    const asked: unknown[] = [];
    const answers = new Map<string | null, WritableStreamDefaultWriter<boolean>>();
    vi.spyOn(client.$source, "permissions").mockImplementation((object, { id }) => {
        // record the question, and answer it from a stream
        asked.push([object.name, id]);
        const method = id === null ? "create" : "update";
        const { permission } = card.method(method);
        const { readable, writable } = new TransformStream<boolean, boolean>();
        answers.set(id, writable.getWriter());

        return Subscription.from({
            ready: Promise.resolve(),
            read: () => new Promise(() => {}),
            latest: () => undefined,
            watch: async function* () {
                for await (const isPermitted of readable) {
                    const position = { log: "board", epoch: "first", sequence: 0 };
                    const permissions = isPermitted ? [permission] : [];
                    const value = { permissions, phase: "live" as const, manager: null };
                    yield { value, position, isComplete: true };
                }
            },
            close: async () => {},
        });
    });

    // follow a creation, a change of a card, and an action without a call
    const states: (() => boolean | undefined)[] = [];
    const Followed = () => {
        states.push(
            useAction(() => ({ action: add, element: null })).isPermitted,
            useAction(() => ({ action: finish, element: null, given: finish.on([apples]) }))
                .isPermitted,
            useAction(() => ({ action: bold, element: null })).isPermitted,
        );

        return (
            <p>
                {states.map((state) => (
                    <span>{`${String(state())} `}</span>
                ))}
            </p>
        );
    };
    const { container } = render(
        () => (
            <Loading fallback="undecided">
                <Followed />
            </Loading>
        ),
        { actions },
    );
    flush();
    const shown = () => container.textContent;
    await expect.poll(() => answers.size).toBe(2);
    const undecided = shown();

    // show both undecided once the decision takes long
    await wait(LOADING_DELAY);
    await expect.poll(shown).toBe("undefined undefined true ");

    // allow one and refuse the other, then the reverse as the access changes
    const answer = async (creation: boolean, change: boolean) => {
        await answers.get(null)?.write(creation);
        await answers.get(apples.id)?.write(change);
    };
    await answer(true, false);
    await expect.poll(shown).toBe("true false true ");
    await answer(false, true);
    await expect.poll(shown).toBe("false true true ");

    expect({ undecided, asked }).toEqual({
        undecided: "undecided",
        asked: [
            ["card", null],
            ["card", apples.id],
        ],
    });
});

test("ask a board, which decides its own access, instead of the space with its row", async () => {
    // open the space alone, and the board beside it, neither giving the person a permission on it
    const [client, , open, scope] = await openBoards({ card });
    const outside = await open(scope);
    const options = {
        open: async () => client,
        scope,
        installation: "installation-1",
        person: PERSON,
    };
    const hosts = [
        new ActionHost({ ...options, clients: new Map([[scope, outside]]) }),
        new ActionHost({
            ...options,
            clients: new Map([
                [scope, outside],
                [client.$scope, client],
            ]),
        }),
    ];

    // answer from the board, whose scope the space's device does not keep
    const check = { ...board.reference(scope, client.$scope), permission: "manage" };
    const { signal } = new AbortController();
    const answers = await Promise.all(
        hosts.map(async (host) => (await host.permits(check, signal).next()).value === true),
    );
    expect(answers).toEqual([false, false]);
});

test("show an action without a decision", async () => {
    // refuse one page its scope, and end the connection of the other
    const refusal = ObjectError.of(
        "CHAIN_REPLICAS_DENIED",
        "scope 'board' is forbidden: ada cannot read it",
    );
    const outage = ObjectError.of(
        "CONNECTION_BLOCKED",
        "cannot read card: the connection is offline",
    );
    const shown = [];
    for (const failure of [refusal, outage]) {
        const actions = new ActionRegistry();
        const attaching = new AbortController();
        onTestFinished(() => attaching.abort());
        actions.attach(
            {
                open: () => Promise.reject(failure),
                clients: new Map(),
                scope: "board",
                installation: "installation-1",
                person: PERSON,
            },
            attaching.signal,
        );

        // read it in a page beside a text, and once
        const { container } = render(
            () => {
                const own = useAction(() => ({ action: card.action("create"), element: null }));

                return <Loading>{`Cards ${String(own.isPermitted())}`}</Loading>;
            },
            { actions },
        );
        await expect.poll(() => (flush(), container.textContent)).not.toBe("");
        shown.push([container.textContent, await actions.isPermitted(card.action("create"), null)]);
    }

    expect(shown).toEqual([
        ["Cards false", false],
        ["Cards undefined", undefined],
    ]);
});

test("run no change once a client ends", async () => {
    // attach a client that ends later
    const [client] = await openBoards({ card });
    const ending = new AbortController();
    Object.defineProperty(client, "$end", { value: ending.signal });
    const registry = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    registry.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    registry.offer(add);
    await client.card.create({ title: "Apples" });
    await expect.poll(() => registry.undo().canUndo()).toBe(true);
    const read = () => {
        flush();

        return {
            isEnded: registry.isEnded(),
            has: [add, undo, reload].map((action) => registry.has(action, null)),
            isListed: registry.actions(null).includes(add),
        };
    };
    const before = read();
    ending.abort(new Error("a later page leads"));
    expect([before, read()]).toEqual([
        { isEnded: false, has: [true, true, true], isListed: true },
        { isEnded: true, has: [false, false, true], isListed: false },
    ]);
});

test("list actions once a client ends", async () => {
    // select a card
    const { actions, cards, clients, ending } = await openPage();
    const [apples] = cards;
    actions.place(() => Place.selected(apples === undefined ? [] : [apples]));
    const read = async () => (await actions.at(null)).map(({ name }) => name);
    const before = await read();
    ending.abort(new Error("a later page leads"));
    flush();
    vi.spyOn(clients[0], "$collection").mockImplementation(() => {
        throw new Error("the client ended");
    });
    const after = await read();

    expect({ before, after }).toEqual({
        before: [
            "undo",
            "reload",
            "card.add",
            "card.finish",
            "card.follow",
            "card.delete",
            "card.setTitle",
            "card.setStatus",
        ],
        after: ["reload"],
    });
});

test("skip failed changes once a client ends", async () => {
    // fail changes before and after the client ends
    const { actions, ending } = await openPage();
    const reports: string[] = [];
    actions.report(({ kind, key }) => void reports.push(`${kind} ${key}`));
    const refused = ObjectError.of("BUILD_CONFLICT", "cannot lead device: a later page runs");
    const fail = (time: string) => {
        actions.fail({ key: `${time}.fail`, message: () => t`Create card` }, refused);
        actions.refuse({ key: `${time}.refuse`, message: () => t`Create card` }, refused);
    };
    fail("early");
    ending.abort(new Error("a later page leads"));
    flush();
    fail("late");

    // expect only the changes before the end
    expect(reports).toEqual(["failed early.fail", "failed early.refuse"]);
});

test("follow an action's values once a client ends", async () => {
    // show the state of a card
    const { actions, cards, ending } = await openPage();
    const [apples] = cards;
    actions.place(() => Place.selected(apples === undefined ? [] : [apples]));
    actions.offer(markCard);
    const { container } = render(
        () => {
            const own = useAction(() => ({ action: markCard, element: null }));

            return <output>{`${String(own.isEnabled())} ${titlesOf(own.current())}`}</output>;
        },
        { actions },
    );
    const read = () => {
        flush();

        return container.textContent;
    };
    await expect.poll(read).toBe("true open");

    // end the client
    ending.abort(new Error("a later page leads"));

    expect(read()).toBe("false open");
});

test("close each check once its reader stops", async () => {
    // count the checks open at the board
    const [client, , , scope] = await openBoards({ card });
    const { $source: source } = client;
    const permissions = source.permissions.bind(source);
    let open = 0;
    vi.spyOn(source, "permissions").mockImplementation((...asked) => {
        const live = permissions(...asked);
        open += 1;

        return {
            ...live,
            close: async () => {
                open -= 1;
                await live.close();
            },
        };
    });
    const registry = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    registry.attach(
        {
            open: async () => client,
            clients: new Map([[client.$scope, client]]),
            scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // follow two checks to their first answer, then stop
    const reading = new AbortController();
    const checks = ["read", "manage"].map((permission) => ({
        ...board.reference(scope, client.$scope),
        permission,
    }));
    const opened: number[] = [];
    for await (const isPermitted of registry.permits(checks, reading.signal)) {
        expect(isPermitted).toBe(false);
        opened.push(open);
        break;
    }
    reading.abort();
    await expect.poll(() => [opened, open]).toEqual([[2], 0]);
});

/** Open a page that lacks two types: leaflets a person writes, and posters nobody does. */
async function openSheets() {
    // declare the two types
    const [leaflet, poster] = (["leaflet", "poster"] as const).map((name) =>
        defineObject(
            {
                name,
                plural: `${name}s`,
                title: t`${plural(argument("count"), { one: "sheet", other: "sheets" })}`,
                scope: board,
                fields: { owner: field.reference(principal.user).caller() },
                access: {
                    permissions: {
                        read: relation("owner"),
                        write: name === "leaflet" ? relation("owner") : none(),
                    },
                },
                traits: [templated({ by: "write" })],
            },
            (method) => ({
                create: method.create({ title: t`New sheet` }),
                clear: method.mutation({
                    title: t`Clear`,
                    permission: "write",
                    target: "scope",
                    output: schema.null(),
                }),
            }),
        ),
    );
    const [leaflets, posters] = [present(leaflet, "leaflets"), present(poster, "posters")];
    const [client, , open] = await openBoards({ card }, [leaflets, posters]);

    // attach the page once a test does
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    const attach = () =>
        actions.attach(
            {
                open,
                clients: new Map([[client.$scope, client]]),
                scope: client.$scope,
                installation: "installation-1",
                person: PERSON,
            },
            attaching.signal,
        );

    return { leaflets, posters, actions, attach };
}

test("check creating a missing type", async () => {
    const { leaflets, posters, actions, attach } = await openSheets();
    attach();

    // decide a creation and a template of each, and a method on the scope alone
    const decided = [];
    for (const type of [leaflets, posters]) {
        decided.push([
            type.name,
            await actions.isPermitted(type.action("create"), null),
            await actions.isPermitted(type.action("createTemplate"), null),
            await actions.isPermitted(type.action("clear"), null),
        ]);
    }
    expect(decided).toEqual([
        ["leaflet", true, true, true],
        ["poster", false, false, true],
    ]);
});

test("check a required action", async () => {
    // lead to a creation of each type
    const { leaflets, posters, actions, attach } = await openSheets();
    const [leaflet, poster] = [leaflets, posters].map((type) =>
        defineAction({
            name: `add-${type.name}`,
            title: t`Add`,
            icon: "circle",
            requires: type.action("create"),
        }),
    );
    const adding = [present(leaflet, "adding a leaflet"), present(poster, "adding a poster")];

    // decide nothing before the page attaches, then each as its creation
    const undecided = adding.map((action) => actions.checks(action, null));
    attach();
    const decided = await Promise.all(adding.map((action) => actions.isPermitted(action, null)));
    expect({ undecided, decided }).toEqual({
        undecided: [undefined, undefined],
        decided: [true, false],
    });
});

test("offer to add what the home alone attaches to a memo", async () => {
    // let bulletins go on archivable objects, and leave them out of the page's types
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: board,
            fields: { owner: field.reference(principal.user).caller().hidden() },
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
            traits: [archivable({ by: "write" })],
        },
        (method) => ({ create: method.create() }),
    );
    const bulletin = defineObject(
        {
            name: "bulletin",
            plural: "bulletins",
            title: t`${plural(argument("count"), { one: "bulletin", other: "bulletins" })}`,
            scope: board,
            fields: {},
            access: { permissions: { read: through("parent", "read") } },
            on: [{ trait: "archivable", by: "read" }],
            traits: [nested({ in: "any", add: "announce" })],
        },
        (method) => ({ list: method.list() }),
    );
    const [client, , open, scope] = await openBoards({ memo }, [bulletin]);
    const host = new ActionHost({
        open,
        clients: new Map([[client.$scope, client]]),
        scope,
        installation: "installation-1",
        person: PERSON,
    });

    // ask to add a bulletin to a memo
    const { id } = await client.memo.create({});
    const check = bulletin.creationCheck(client.$scope, memo.reference(client.$scope, id));
    const asking = new AbortController();
    onTestFinished(() => asking.abort());

    expect((await host.permits(check, asking.signal).next()).value).toBe(true);
});

test("list actions of attachments in declared order", async () => {
    // declare memos with marks, then flags
    const [mark, flag] = (["mark", "flag"] as const).map((name) =>
        defineObject(
            {
                name,
                plural: `${name}s`,
                title: t`${plural(argument("count"), { one: "mark", other: "marks" })}`,
                scope: board,
                fields: { tone: field.enum(["calm", "urgent"]).labeled(t`tone`) },
                access: {
                    permissions: {
                        read: through("parent", "read"),
                        write: through("parent", "write"),
                    },
                },
                traits: [nested({ in: "any", add: "write" })],
            },
            (method) => ({ create: method.create({ title: t`Add mark` }) }),
        ),
    );
    const [marks, flags] = [present(mark, "the marks"), present(flag, "the flags")];
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: board,
            fields: { owner: field.reference(principal.user).caller() },
            attachments: [marks.attach({ by: "write" }), flags.attach({ by: "write" })],
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ list: method.list(), create: method.create({ permission: "read" }) }),
    );
    const [client] = await openBoards({ memo }, [marks, flags]);
    await client.$declare([marks.typeReference, flags.typeReference]);
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // stand on a memo
    const { id } = await client.memo.create({});
    const element = document.createElement("section");
    document.body.append(element);
    onTestFinished(() => element.remove());
    const reference = memo.policy.reference(client.$scope, id);
    actions.place(() => new Place().with(selected(memo), () => [reference]), element);

    // list them before and after the page offers those of the flags
    const list = async () => (await actions.on(element)).map(({ name }) => name);
    const before = await list();
    actions.offer(flags.action("create", memo));

    expect([before, await list()]).toEqual([
        ["memo.mark.create", "memo.flag.create"],
        ["memo.mark.create", "memo.flag.create"],
    ]);
});

test("enable an action once home has one to pick", async () => {
    // declare memos with marks, which the device does not follow
    const mark = defineObject(
        {
            name: "mark",
            plural: "marks",
            title: t`${plural(argument("count"), { one: "mark", other: "marks" })}`,
            scope: board,
            fields: { tone: field.enum(["calm", "urgent"]).labeled(t`tone`) },
            constraints: { once: { kind: "unique", on: ["parent", "tone"] } },
            access: {
                permissions: { read: through("parent", "read"), write: through("parent", "write") },
            },
            traits: [nested({ in: "any", add: "write" })],
        },
        (method) => ({
            create: method.create({ title: t`Add mark` }),
            unmark: method.delete({ key: ["parent", "tone"], title: t`Remove mark` }),
        }),
    );
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: board,
            fields: { owner: field.reference(principal.user).caller() },
            attachments: [mark.attach({ by: "write" })],
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ list: method.list(), create: method.create({ permission: "read" }) }),
    );
    const [client, , , , home] = await openBoards({ memo }, [mark]);
    await client.$declare([mark.typeReference]);
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // create a memo with a mark at home, and one without
    const person = home
        .as(PERSON)
        .client(definePackage({ ...testIdentity, objects: [board, memo, mark] }));
    const marked = await client.memo.create({});
    const bare = await client.memo.create({});
    await person.mark.create({
        boardId: client.$scope,
        parent: memo.policy.reference(client.$scope, marked.id),
        tone: "calm",
    });

    // open a menu on the marked memo
    const [first, second] = [marked, bare].map(({ id }) => {
        const part = document.createElement("section");
        document.body.append(part);
        onTestFinished(() => part.remove());
        const reference = memo.policy.reference(client.$scope, id);
        actions.place(() => new Place().with(selected(memo), () => [reference]), part);

        return part;
    });
    const [element, setElement] = createSignal(present(first, "the marked memo's part"));
    const found = await actions.on(untrack(element));
    const shown: unknown[] = [];
    const opened = createRoot((dispose) => {
        // record each state the menu shows
        onTestFinished(dispose);
        const menu = new PageMenu(actions, element, () => found);
        createEffect(menu.entries, (entries) => {
            shown.push(entries.map(({ title, isEnabled }) => ({ title, isEnabled })));
        });

        return untrack(menu.entries).map(({ title, isEnabled }) => ({ title, isEnabled }));
    });
    const create = { title: "Add mark", isEnabled: true };
    const disabled = [create, { title: "Remove mark", isEnabled: false }];
    const enabled = [create, { title: "Remove mark", isEnabled: true }];

    // list the entries at once
    expect(opened).toEqual(disabled);

    // enable the removal once home answers with the mark, also after losing home
    await vi.waitFor(() => expect(shown).toEqual([disabled, enabled]));
    client.$source.connection.set(ObjectConnectionState.offline(new Error("network is down")));
    await testWorld().simulation.sleep(100);
    expect(shown).toEqual([disabled, enabled]);

    // turn to the memo without a mark
    setElement(present(second, "the bare memo's part"));
    await vi.waitFor(() => expect(shown).toEqual([disabled, enabled, disabled]));
    await testWorld().simulation.sleep(100);
    expect(shown).toEqual([disabled, enabled, disabled]);
});

test("check a nested object by its parent, any possible one until it is chosen", async () => {
    // offer a step, which goes under a card alone
    const step = defineObject(
        {
            name: "step",
            plural: "steps",
            title: t`${plural(argument("count"), { one: "step", other: "steps" })}`,
            scope: board,
            fields: {},
            access: {
                permissions: { read: through("parent", "read"), write: through("parent", "write") },
            },
            traits: [nested({ in: card, add: "write" })],
        },
        (method) => ({ list: method.list(), create: method.create({ title: t`New step` }) }),
    );
    const [client] = await openBoards({ card, step });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    const { id } = await client.card.create({ title: "Apples" });
    const apples = card.policy.reference(client.$scope, id);
    const create = step.action("create");

    // choose no card, then one
    const possible = actions.checks(create, null);
    if (possible === undefined || possible === false) {
        throw new Error("a step has no checks without a card");
    }
    expect([possible, actions.checks(create, null, { parent: JsonValue.object(apples) })]).toEqual([
        [
            {
                ...card.typeReference,
                scope: client.$scope,
                id: null,
                permission: "write",
                child: step.typeReference,
            },
        ],
        [
            {
                ...card.typeReference,
                scope: client.$scope,
                id: apples.id,
                permission: "write",
                child: step.typeReference,
            },
        ],
    ]);

    // permit it while the board has a card
    const asking = new AbortController();
    onTestFinished(() => asking.abort());
    const permitted = actions.permits(possible, asking.signal);
    expect((await permitted.next()).value).toBe(true);
    await client.card.delete({ id });
    for await (const isPermitted of permitted) {
        // stop once the board has none
        if (!isPermitted) {
            break;
        }
    }
});

test("create in the space a type whose field alone is called parent", async () => {
    // keep folders that refer to another, without being nested in it
    const folder = defineObject(
        {
            name: "folder",
            plural: "folders",
            title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                parent: field.reference(card).optional(),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ list: method.list(), create: method.create({ title: t`New folder` }) }),
    );
    const [client] = await openBoards({ card, folder });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // give the field a card of the board
    const { id } = await client.card.create({ title: "Apples" });
    const parent = JsonValue.object(card.reference(client.$scope, id));

    expect(actions.checks(folder.action("create"), null, { parent })).toEqual([
        {
            ...folder.typeReference,
            scope: client.$scope,
            id: null,
            permission: folder.method("create").permission,
        },
    ]);
});

test("tell a person who may not create, asking nothing", async () => {
    // refuse every new card
    const { actions, clients, state } = await openPage();
    vi.spyOn(clients[0].$source, "permissions").mockImplementation(() =>
        Subscription.from({
            ready: Promise.resolve(),
            read: async () => ({ permissions: [], phase: "live" as const, manager: null }),
            latest: () => undefined,
            watch: async function* () {
                const position = { log: "board", epoch: "first", sequence: 0 };
                const value = { permissions: [], phase: "live" as const, manager: null };
                yield { value, position, isComplete: true };
            },
            close: async () => {},
        }),
    );
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const told: unknown[] = [];
    onTestFinished(
        actions.report((result) => {
            const { kind, message } = result;
            const description = kind === "failed" ? result.description : null;
            told.push([
                kind,
                localization.render(message("failure")),
                description === null ? null : localization.render(description),
            ]);
        }),
    );

    // press the creation's key, whose question nobody would answer
    const closing = new AbortController();
    actions.listen(closing.signal);
    onTestFinished(() => closing.abort());
    document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true }),
    );
    await expect.poll(() => told.length).toBe(1);

    expect({ told, state: await state() }).toEqual({
        told: [
            [
                "failed",
                "Could not create \u2068card\u2069",
                "You cannot create \u2068cards\u2069 here.",
            ],
        ],
        state: [["Apples open", "Bread open"], ["Cheese open"]],
    });
});

test("title a lone target and count several", async () => {
    // select two cards in one part, and one in another
    const { actions, cards } = await openPage();
    const apples = present(cards[0], "the first card");
    const bread = present(cards[1], "the second card");
    const [both, one] = [document.createElement("section"), document.createElement("section")];
    document.body.append(both, one);
    onTestFinished(() => [both, one].forEach((each) => each.remove()));
    actions.place(() => new Place().with(selected(card), () => [apples, bread]), both);
    actions.place(() => new Place().with(selected(card), () => [apples]), one);
    const localization = Localization.of("en", [], { timeZone: "UTC" });

    expect([
        await actions.targetTitle(finish, both, localization),
        await actions.targetTitle(finish, one, localization),
    ]).toEqual(["2 cards", "Apples"]);
});

test("change an object before its title is read", async () => {
    // leave each read of an object by reference without an answer
    const { actions, cards, clients, state } = await openPage();
    vi.spyOn(clients[0].$source, "get").mockImplementation(() => new Promise(() => {}));

    // give a card another title
    const id = present(cards[0], "the first card");
    await actions.run(card.setter("title"), null, { id, title: "Apricots" });

    expect(await state()).toEqual([["Apricots open", "Bread open"], ["Cheese open"]]);
});

test("preview the last value of a setter", async () => {
    // relay to a page around the panel
    const { actions, cards } = await openPage();
    const page = {
        status: () => ActionStatus.none,
        run: vi.fn(),
        setPreview: vi.fn<ActionPage["setPreview"]>(),
    };
    const relaying = new AbortController();
    onTestFinished(() => relaying.abort());
    actions.relay(page, relaying.signal);

    // preview two titles in turn
    const card1 = present(cards[0], "the first card");
    const setter = card.setter("title");
    const rows = [{ id: card1.id, title: "Apples" }];
    const read = () => {
        flush();

        return actions.previews.over(card, rows);
    };
    const stopFirst = actions.preview(setter, null, { id: card1, title: "Avocados" });
    const stop = actions.preview(setter, null, { id: card1, title: "Apricots" });
    stopFirst?.();
    const shown = read();
    stop?.();

    expect({ shown, left: read(), page: page.setPreview.mock.calls }).toEqual({
        shown: [{ id: card1.id, title: "Apricots" }],
        left: rows,
        page: [
            [setter.reference, { id: card1, title: "Avocados" }],
            [setter.reference, { id: card1, title: "Apricots" }],
            [setter.reference, null],
        ],
    });
});

test("create on the page around a panel, with the values an element gives", async () => {
    // relay to a page around the panel, whose list gives a title
    const { actions } = await openPage();
    const page = {
        status: () => ({ ...ActionStatus.none, isEnabled: true }),
        run: vi.fn<ActionPage["run"]>(),
        setPreview: vi.fn(),
    };
    const relaying = new AbortController();
    onTestFinished(() => relaying.abort());
    actions.relay(page, relaying.signal);
    const [bare, list] = [document.createElement("section"), document.createElement("section")];
    document.body.append(bare, list);
    onTestFinished(() => [bare, list].forEach((each) => each.remove()));
    actions.place(() => new Place().with(creating(card), () => ({ title: "Dates" })), list);

    // create where nothing gives values, then in the list
    const create = card.action("create");
    await actions.run(create, bare);
    await actions.run(create, list);

    expect(page.run.mock.calls).toEqual([
        [create.reference, {}],
        [create.reference, { title: "Dates" }],
    ]);
});

test("preview nothing for an action the page lacks", async () => {
    // preview a setter, then one of another page
    const { actions, cards } = await openPage();
    const card1 = present(cards[0], "the first card");
    const { reference } = card.setter("title");
    const rows = [{ id: card1.id, title: "Apples" }];
    actions.setPreview(reference, { id: card1, title: "Apricots" });
    actions.setPreview({ ...reference, name: "card.setColor" }, { id: card1, color: "red" });
    flush();

    expect(actions.previews.over(card, rows) === rows).toBe(true);
});

test("tell a refusal before the title is read", async () => {
    // refuse a predicted change, and read each object only later
    const { actions, cards, clients } = await openPage();
    const denied = ObjectError.of("CALL_BLOCKED", "cannot update card 'Apples': closed");
    const refused = Promise.reject(denied);
    refused.catch(() => undefined);
    const source = clients[0].$source;
    const get = source.get.bind(source);
    const later = Promise.withResolvers<void>();
    vi.spyOn(source, "get").mockImplementation(async (...given) => {
        await later.promise;

        return await get(...given);
    });
    vi.spyOn(clients[0], "$perform").mockImplementation(
        () => new Submission(Promise.resolve([]), refused),
    );
    const told: string[] = [];
    actions.report(({ kind }) => void told.push(kind));

    // give a card another title
    const id = present(cards[0], "the first card");
    await actions.run(card.setter("title"), null, { id, title: "Apricots" });
    await testWorld().simulation.sleep(100);
    const before = [...told];

    // read the title after the refusal
    later.resolve();
    await testWorld().simulation.sleep(100);
    expect({ before, after: told }).toEqual({ before: ["failed"], after: ["failed"] });
});

test("call across spaces", async () => {
    // select a card of each board in a part of the page
    const { actions, cards, clients, state } = await openPage();
    const [first] = clients;
    const [apples, bread, cheese] = cards;
    const part = document.createElement("section");
    document.body.append(part);
    onTestFinished(() => part.remove());
    const several = [apples, cheese].filter((each) => each !== undefined);
    const stop = actions.place(() => new Place().with(selected(card), () => several), part);

    // finish them by the key, then once more, and nowhere
    const closing = new AbortController();
    actions.listen(closing.signal);
    onTestFinished(() => closing.abort());
    const names = actions.actions(part).map(({ name }) => name);
    part.dispatchEvent(new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true }));
    await expect.poll(state).toEqual([["Apples done", "Bread open"], ["Cheese done"]]);
    const again = await actions.run(finish, part).catch((error: unknown) => String(error));
    const listed = (await actions.at(part)).map(({ name }) => name);
    stop();

    expect({
        names,
        listed,
        again,
        nowhere: actions.actions(part).map(({ name }) => name),
        bread: bread?.scope,
    }).toEqual({
        // the page undoes the cards' creation everywhere
        names: ["undo", "reload", "card.finish", "card.follow", "card.add"],
        // the finished cards offer no finish, and their setters cover the edit, beside the declared action
        listed: ["undo", "reload", "card.add", "card.follow", "card.delete", "card.setStatus"],
        again: `FamilyError: cannot call 'card.update': does not apply to card '${apples?.id}'`,
        nowhere: ["undo", "reload", "card.add"],
        bread: first.$scope,
    });
});

test("ask an input of a listed action", async () => {
    // select a card, as the page of its inspector does
    const { actions, cards } = await openPage();
    const apples = present(cards[0], "the first card");
    const part = document.createElement("section");
    document.body.append(part);
    onTestFinished(() => part.remove());
    onTestFinished(actions.place(() => new Place().with(selected(card), () => [apples]), part));

    // answer with another title
    const answer = { values: { title: "Apricots" }, again: null };
    onTestFinished(actions.prompt(async () => answer));

    // ask the title by the reference alone
    const { reference } = card.setter("title");
    const answered = await actions.ask({
        action: reference,
        asked: ["title"],
        values: { id: apples },
        title: null,
        anchor: null,
        isAgain: false,
    });

    // find every action the menu lists, and no other
    const listed = await actions.at(part);
    const other = { ...reference, name: "card.setColor" };
    expect({
        found: listed.map((action) => actions.find(action.reference)?.name),
        other: actions.find(other),
        answered,
    }).toEqual({ found: listed.map(({ name }) => name), other: undefined, answered: answer });
});

test("go on to a creation of the person's own, never to one made inside a question", async () => {
    // keep blank notes, and titled cards whose title the person is asked for
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: board,
            fields: { owner: field.reference(principal.user).caller() },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ list: method.list(), create: method.create({ title: t`New note` }) }),
    );
    const titled = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                title: field.string(schema.string()).labeled(t`Title`),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ list: method.list(), create: method.create({ title: t`New card` }) }),
    );
    const [client] = await openBoards({ note, card: titled });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // answer the card's question after creating a note inside it, as a picker creates a tag
    const told: { key: string; next: ObjectReference | null }[] = [];
    onTestFinished(
        actions.report((result) => {
            if (result.kind === "succeeded") {
                told.push({ key: result.key, next: result.next });
            }
        }),
    );
    onTestFinished(
        actions.prompt(async () => {
            await actions.run(note.action("create"), null);

            return { values: { title: "Launch" }, again: null };
        }),
    );

    // create a note of the person's own, then a card whose question creates another note
    await actions.run(note.action("create"), null);
    await actions.run(titled.action("create"), null);

    // create a note for a caller, which goes on with the note itself
    await actions.create(note.action("create"), null, {});

    // answer a framed app's question the same way, as Home answers one through its frame
    onTestFinished(actions.offer(titled.action("create")));
    await actions.ask({
        action: titled.action("create").reference,
        asked: ["title"],
        values: {},
        title: null,
        anchor: null,
        isAgain: false,
    });
    await expect.poll(() => told.length).toBe(5);
    const notes = await client.note.findMany({ orderBy: { id: "asc" } });
    const [first] = notes;

    expect({ notes: notes.length, told }).toEqual({
        notes: 4,
        told: [
            {
                key: `action-${note.package.id}/note.create`,
                next: note.reference(client.$scope, present(first, "the first note").id),
            },
            { key: `action-${note.package.id}/note.create`, next: null },
            { key: `action-${titled.package.id}/card.create`, next: null },
            { key: `action-${note.package.id}/note.create`, next: null },
            { key: `action-${note.package.id}/note.create`, next: null },
        ],
    });
});

test("tell a deletion, then undo it", async () => {
    // keep notes in a trash, on a board the person opens
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                title: field.string(schema.string()).labeled(t`title`),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
            traits: [trashable({ by: "write" })],
        },
        (method) => ({ list: method.list(), create: method.create() }),
    );
    const [client] = await openBoards({ note });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    const host = {
        open: ActionHost.closed,
        clients: new Map([[client.$scope, client]]),
        scope: client.$scope,
        installation: "installation-1",
        person: PERSON,
    };
    actions.attach(host, attaching.signal);

    // select a note in a part of the page, telling the person of results
    const { id } = await client.note.create({ title: "Groceries" });
    const part = document.createElement("section");
    document.body.append(part);
    onTestFinished(() => part.remove());
    const selection = [note.policy.reference(client.$scope, id)];
    const stop = actions.place(() => new Place().with(selected(note), () => selection), part);
    const told: Omit<ActionResult, "message">[] = [];
    const titles: string[] = [];
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const stopTelling = actions.report(({ message, ...result }) => {
        told.push(result);
        titles.push(localization.render(message("success")));
    });

    // delete it through its offered action
    const deletion = present(
        (await actions.at(part)).find(({ name }) => name === "note.delete"),
        "the note's deletion",
    );
    const noteTitles = async () => {
        const live = client.$collection(note).findMany({}).subscribe();
        const rows = await live.read();
        await live.close();

        return rows.map((row) => row.title);
    };
    await actions.run(deletion, part);
    await expect.poll(() => told.length).toBe(1);
    const deleted = await noteTitles();

    // undo it as the toast's button does, bringing the note back
    await actions.run(undo, part);
    await expect.poll(noteTitles).toEqual(["Groceries"]);
    stop();
    stopTelling();

    // tell the deletion once under the action's key, as moved to the trash
    expect({ deleted, told, titles }).toEqual({
        deleted: [],
        told: [
            {
                kind: "succeeded",
                key: `action-${note.package.id}/note.delete`,
                run: { action: deletion, place: part },
                next: null,
            },
        ],
        titles: ["⁨“⁨Groceries⁩”⁩ moved to trash"],
    });
});

test("confirm a final delete by title", async () => {
    // declare notes without a trash
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                title: field.string(schema.string()).labeled(t`title`),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ list: method.list(), create: method.create(), delete: method.delete() }),
    );
    const [client] = await openBoards({ note });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // select a note
    const { id } = await client.note.create({ title: "Groceries" });
    const part = document.createElement("section");
    document.body.append(part);
    onTestFinished(() => part.remove());
    const stop = actions.place(
        () => new Place().with(selected(note), () => [note.policy.reference(client.$scope, id)]),
        part,
    );
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const asked: string[] = [];
    const stopPrompting = actions.prompt(async ({ title }: ActionQuestion) => {
        asked.push(title === null ? "" : localization.render(title));

        return { values: {}, again: null };
    });

    // delete it
    const deletion = present(
        (await actions.at(part)).find(({ name }) => name === "note.delete"),
        "the note's deletion",
    );
    const noteTitles = async () => {
        const live = client.$collection(note).findMany({}).subscribe();
        const rows = await live.read();
        await live.close();

        return rows.map((row) => row.title);
    };
    await actions.run(deletion, part);
    await expect.poll(noteTitles).toEqual([]);
    stop();
    stopPrompting();

    // expect one question and the creation as newest
    await expect.poll(() => actions.undo().newest()).toBe(null);
    expect({
        asked,
        isDestructive: deletion.isDestructive,
        canUndo: actions.undo().canUndo(),
    }).toEqual({ asked: ["Groceries"], isDestructive: true, canUndo: true });
});

test("run a press while scopes open", async () => {
    // attach a page whose scopes open later
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: board,
            fields: { owner: field.reference(principal.user).caller() },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
            traits: [trashable({ by: "write" })],
        },
        (method) => ({ create: method.create() }),
    );
    const [client] = await openBoards({ note });
    const page = {
        open: ActionHost.closed,
        scope: client.$scope,
        installation: "installation-1",
        person: PERSON,
    };
    const clients = new Map([[client.$scope, client]]);
    const create = note.action("create");
    const press = (actions: ActionRegistry) => {
        const button = document.createElement("button");
        document.body.append(button);
        onTestFinished(() => button.remove());
        const ran = actions.attempt(create, null, {}, button);

        return { button, ran };
    };
    const attachPage = (opening: PromiseWithResolvers<void>) => {
        const actions = new ActionRegistry();
        const attaching = new AbortController();
        onTestFinished(() => attaching.abort());
        const open = async () => {
            await opening.promise;

            return client;
        };
        actions.attach({ ...page, clients: new Map(), open }, attaching.signal);
        const told: string[] = [];
        onTestFinished(actions.report(({ kind }) => void told.push(kind)));

        return { actions, told, signal: attaching.signal };
    };

    // press twice while they open, and remove one of the buttons
    const opening = Promise.withResolvers<void>();
    const { actions, signal } = attachPage(opening);
    const isOffered = actions.has(create, null);
    const [pressed, left] = [press(actions), press(actions)];
    flush();
    const isRunning = actions.isRunning(pressed.button);
    left.button.remove();
    actions.attach({ ...page, clients }, signal);
    opening.resolve();
    const results = [(await pressed.ran)?.length, await left.ran];
    const live = client.$collection(note).findMany({}).subscribe();
    const count = (await live.read()).length;
    await live.close();

    // press on a page whose scopes fail to open
    const failing = Promise.withResolvers<void>();
    const failed = attachPage(failing);
    const { ran } = press(failed.actions);
    failing.reject(ObjectError.of("SERVER_UNAVAILABLE", "space is unavailable: it is off"));
    await ran;

    // create one note, and tell the person of the failure
    expect({ isOffered, isRunning, results, count, told: failed.told }).toEqual({
        isOffered: true,
        isRunning: true,
        results: [1, undefined],
        count: 1,
        told: ["failed"],
    });
});

test("offer the actions the caller may run", async () => {
    // keep a memo its writer may read and delete, yet nobody may edit
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                title: field.string(schema.string()).labeled(t`title`),
            },
            access: { permissions: { read: relation("owner"), write: none() }, reserved: ["read"] },
        },
        (method) => ({
            list: method.list(),
            create: method.create({ permission: "read" }),
            update: method.update(),
            delete: method.delete({ permission: "read" }),
            seal: method.mutation({
                title: t`Seal`,
                permission: "write",
                isPredicted: false,
                output: schema.object({}),
            }),
        }),
    ).implement({ methods: { seal: async () => await Promise.resolve({}) } });
    const [client] = await openBoards({ memo });
    const { id } = await client.memo.create({ title: "Plan" }).predicted;

    // select it in a part of the page, and list what it offers
    const actions = new ActionRegistry();
    // stop following the undo with the test
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    const part = document.createElement("section");
    document.body.append(part);
    onTestFinished(() => part.remove());
    actions.place(
        () => new Place().with(selected(memo), () => [memo.policy.reference(client.$scope, id)]),
        part,
    );

    // handle an action named for the method the caller may not call, and one of its own
    for (const name of ["memo.seal", "memo.print"]) {
        const input = { memo: selected(memo) };
        const action = defineAction({ name, title: t`Go`, icon: "circle", input });
        onTestFinished(actions.handle(action, { run: () => undefined }));
    }
    const listed = (await actions.at(part)).map(({ name }) => name);

    // leave out editing and sealing, which need a permission the caller lacks
    expect(listed).toEqual(["reload", "memo.print", "memo.delete"]);
});

test("delete a selected object by its key", async () => {
    // keep notes in a trash, on a board the person opens
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: board,
            fields: { owner: field.reference(principal.user).caller() },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
            traits: [trashable({ by: "write" })],
        },
        (method) => ({ create: method.create() }),
    );
    const [client] = await openBoards({ note });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // open one note as the page's own, and select another in a part
    const first = await client.note.create({});
    const second = await client.note.create({});
    const give = (id: string, placed: (reference: ObjectReference) => Place) => {
        const part = document.createElement("section");
        document.body.append(part);
        onTestFinished(() => part.remove());
        const reference = note.policy.reference(client.$scope, id);
        actions.place(() => placed(reference), part);

        return part;
    };
    const open = give(first.id, (reference) => Place.current(reference));
    const row = give(second.id, (reference) => Place.selected([reference]));

    // press the key on each
    const press = (target: Element) => {
        const event = new KeyboardEvent("keydown", { key: "Delete", bubbles: true });
        Object.defineProperty(event, "target", { value: target });

        return actions.press(event);
    };
    const taken = { open: press(open), row: press(row) };
    const left = async () => {
        const live = client.$collection(note).findMany({}).subscribe();
        const rows = await live.read();
        await live.close();

        return rows.map(({ id }) => id);
    };

    // expect the selected note deleted, and the open one left
    expect(taken).toEqual({ open: false, row: true });
    await expect.poll(left).toEqual([first.id]);
});

test("ask for the fields the caller may write", async () => {
    // keep a memo its owner edits, but whose level a permission nobody has guards
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                stage: field
                    .enum(["idea", "draft"])
                    .default("idea")
                    .labeled(t`stage`, "contrast"),
                level: field
                    .enum(["low", "high"])
                    .optional()
                    .labeled(t`level`)
                    .guardWrite("seal"),
                body: field
                    .json(schema.json())
                    .optional()
                    .labeled(t`body`),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner"), seal: none() },
                reserved: ["read", "write"],
            },
        },
        (method) => ({
            list: method.list(),
            create: method.create({ permission: "read" }),
            update: method.update({ fields: ["stage", "level", "body"] }),
        }),
    );
    const [client] = await openBoards({ memo });
    const { id } = await client.memo.create({}).predicted;

    // select it in a part of the page, list what it offers, and edit it
    const actions = new ActionRegistry();
    // stop following the undo with the test
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    const part = document.createElement("section");
    document.body.append(part);
    onTestFinished(() => part.remove());
    actions.place(
        () => new Place().with(selected(memo), () => [memo.policy.reference(client.$scope, id)]),
        part,
    );
    const listed = await actions.at(part);
    const asked: string[] = [];
    actions.prompt(async ({ asked: inputs }: ActionQuestion) => {
        asked.push(...inputs.map(({ name }) => name));

        return undefined;
    });
    await actions.run(
        present(
            listed.find(({ name }) => name === "memo.update"),
            "memo.update",
        ),
        part,
    );

    // offer the edit, which writes a body no setter does, and ask it for the stage alone
    expect({ listed: listed.map(({ name }) => name), asked }).toEqual({
        listed: ["reload", "memo.update", "memo.setStage"],
        asked: ["stage"],
    });
});

test("list an attached creation to those who may create it", async () => {
    // declare memos people remark on
    const remark = defineObject(
        {
            name: "remark",
            plural: "remarks",
            title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
            scope: board,
            fields: { tone: field.enum(["calm", "urgent"]).labeled(t`tone`) },
            access: { permissions: { read: through("parent", "read") } },
            traits: [nested({ in: "any", add: "write" })],
        },
        (method) => ({
            create: method.create({ permission: "read", fields: ["tone"], title: t`Remark` }),
            list: method.list(),
        }),
    );
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                stage: field
                    .enum(["idea", "draft"])
                    .default("idea")
                    .labeled(t`stage`, "contrast"),
            },
            attachments: [remark.attach({ by: "write" })],
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({
            list: method.list(),
            create: method.create({ permission: "read" }),
            update: method.update({ fields: ["stage"] }),
        }),
    );
    const [client] = await openBoards({ memo, remark });
    const first = await client.memo.create({}).predicted;
    const second = await client.memo.create({}).predicted;

    // select both memos in a part of the page
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    const part = document.createElement("section");
    document.body.append(part);
    onTestFinished(() => part.remove());
    const references = [first, second].map(({ id }) => memo.policy.reference(client.$scope, id));
    actions.place(() => new Place().with(selected(memo), () => references), part);

    // refuse what the person asks for, after listing with their own access
    const creations = async () =>
        [await actions.on(part), await actions.at(part)].map((listed) =>
            listed.filter(({ call }) => call?.isCreation === true).map(({ name }) => name),
        );
    const allowed = await creations();
    vi.spyOn(client.$source, "permissions").mockImplementation(() =>
        Subscription.from({
            ready: Promise.resolve(),
            read: async () => ({ permissions: [], phase: "live" as const, manager: null }),
            latest: () => undefined,
            watch: async function* () {
                const position = { log: "board", epoch: "first", sequence: 0 };
                const value = { permissions: [], phase: "live" as const, manager: null };
                yield { value, position, isComplete: true };
            },
            close: async () => {},
        }),
    );

    expect({ allowed, refused: await creations() }).toEqual({
        allowed: [["memo.remark.create"], ["memo.remark.create"]],
        refused: [[], []],
    });
});

test("check sharing an object by the permission its type shares by", async () => {
    // offer sharing a memo, which its host's permission decides
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: board,
            fields: { title: field.string().labeled(t.context("label")`title`) },
            traits: [shareable({})],
        },
        (method) => ({ list: method.list(), create: method.create() }),
    );
    const [client] = await openBoards({ memo, relationship });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    const { id } = await client.memo.create({ title: "Groceries" }).predicted;
    const groceries = memo.policy.reference(client.$scope, id);
    const part = document.createElement("section");
    document.body.append(part);
    onTestFinished(() => part.remove());
    actions.place(() => new Place().with(selected(memo), () => [groceries]), part);
    const share = relationship.action("create", client.$type(memo.typeReference));

    expect(actions.checks(share, part)).toEqual([
        { ...groceries, permission: "share", child: relationship.typeReference },
    ]);
});

test("refuse an attachment on a type without it", async () => {
    // open a board of memos and remarks, where memos take no remarks
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: board,
            fields: { title: field.string().labeled(t.context("label")`title`) },
            traits: [shareable({})],
        },
        (method) => ({ list: method.list(), create: method.create() }),
    );
    const remark = defineObject(
        {
            name: "remark",
            plural: "remarks",
            title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
            scope: board,
            fields: { text: field.string().labeled(t.context("label")`text`) },
            access: {
                permissions: {
                    read: through("parent", "read"),
                    write: through("parent", "remark"),
                },
            },
            traits: [nested({ in: "any", add: "remark" })],
        },
        (method) => ({ list: method.list(), create: method.create() }),
    );
    const [client] = await openBoards({ memo, remark, relationship });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    const { id } = await client.memo.create({ title: "Groceries" }).predicted;
    const reference = memo.policy.reference(client.$scope, id);

    // refuse a memo of the page's scope, and one of a scope the page does not open
    const parents = [reference, { ...reference, scope: Scope.universe.id }];
    const checks = parents.map((parent) =>
        actions.checks(remark.action("create"), null, { parent: JsonValue.object(parent) }),
    );
    expect(checks).toEqual([false, false]);
});

test("write a command for each target or parent", async () => {
    // declare memos people remark on
    const remark = defineObject(
        {
            name: "remark",
            plural: "remarks",
            title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
            scope: board,
            fields: { tone: field.enum(["calm", "urgent"]).labeled(t`tone`) },
            access: { permissions: { read: through("parent", "read") } },
            traits: [nested({ in: "any", add: "read" })],
        },
        (method) => ({
            create: method.create({ permission: "read", fields: ["tone"], title: t`Remark` }),
            list: method.list(),
        }),
    );
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                stage: field
                    .enum(["idea", "draft"])
                    .default("idea")
                    .labeled(t`stage`, "contrast"),
            },
            attachments: [remark.attach({ by: "read" })],
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({
            list: method.list(),
            create: method.create({ permission: "read" }),
            update: method.update({ fields: ["stage"] }),
        }),
    );
    const [client] = await openBoards({ memo, remark });
    const first = await client.memo.create({}).predicted;
    const second = await client.memo.create({}).predicted;

    // select both memos in a part of the page
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    const part = document.createElement("section");
    document.body.append(part);
    onTestFinished(() => part.remove());
    const references = [first, second].map(({ id }) => memo.policy.reference(client.$scope, id));
    actions.place(() => new Place().with(selected(memo), () => references), part);

    // write the commands of a stage and of a remark
    const offered = await actions.at(part);
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const command = async (name: string, values: JsonObject) => {
        const action = present(
            offered.find((each) => each.name === name),
            name,
        );

        return await actions.command(action, part, values, localization);
    };
    const edited = await command("memo.setStage", { memos: references, stage: "draft" });
    const remarked = await command("memo.remark.create", { memos: references, tone: "calm" });

    expect({ edited, remarked }).toEqual({
        edited: [
            `destack memo ${first.id} set-stage --stage draft`,
            `destack memo ${second.id} set-stage --stage draft`,
        ].join("\n"),
        remarked: [
            `destack remark create --parent ${first.id} --tone calm`,
            `destack remark create --parent ${second.id} --tone calm`,
        ].join("\n"),
    });
});

test("offer the next states", async () => {
    // make a chore that starts before it finishes, set through an edit of its state
    const chore = defineObject(
        {
            name: "chore",
            plural: "chores",
            title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                state: field
                    .state({
                        initial: "todo",
                        final: ["done"],
                        transitions: {
                            start: { from: ["todo"], to: "started", permission: "write" },
                            finish: { from: ["started"], to: "done", permission: "write" },
                        },
                    })
                    .labeled(t`state`),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({
            list: method.list(),
            create: method.create({ permission: "read", title: t`New chore` }),
            update: method.update({ fields: ["state"] }),
        }),
    );
    const [client] = await openBoards({ chore });
    const { id } = await client.chore.create({}).predicted;

    // select the new chore, and list the states its setter and a new one offer
    const actions = new ActionRegistry();
    // stop following the undo with the test
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    const part = document.createElement("section");
    document.body.append(part);
    onTestFinished(() => part.remove());
    actions.place(
        () => new Place().with(selected(chore), () => [chore.policy.reference(client.$scope, id)]),
        part,
    );
    const statesOf = async (action: Action) => {
        const input = present(
            action.inputs.find(({ name }) => name === "state"),
            `the state input of '${action.name}'`,
        );
        const localization = Localization.of("en", [], { timeZone: "UTC" });
        const listed = await actions.choices(action, input, part, {}, "", localization);

        return listed.map(({ value }) => value);
    };

    // expect the first state and the one start enters, but not done, which no transition enters from it
    expect({
        moved: await statesOf(chore.setter("state")),
        created: await statesOf(chore.action("create")),
    }).toEqual({ moved: ["todo", "started"], created: ["todo", "started"] });
});

test("offer none first", async () => {
    // declare an optional folder and a nullable input
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                title: field.string(schema.string()).labeled(t`title`),
                folder: field
                    .enum({ inbox: { title: t`Inbox` }, later: { title: t`Later` } })
                    .optional()
                    .labeled(t`folder`)
                    .labeledNone(t`No folder`),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({
            create: method.create(),
            update: method.update(),
            close: method.mutation({
                title: t`Close`,
                permission: "write",
                input: {
                    next: field.enum({ other: { title: t`Other` } }).nullable(),
                },
            }),
        }),
    );
    const [client] = await openBoards({ note });
    const { id } = await client.note.create({ title: "Groceries" });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // list the values of both inputs
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const setter = note.setter("folder");
    const close = note.action("close");
    const list = async (action: Action, name: string, text: string) => {
        const input = present(
            action.inputs.find((each) => each.name === name),
            `input '${name}'`,
        );
        const listed = await actions.choices(action, input, null, {}, text, localization);

        return listed.map(({ title }) => title);
    };
    const listed = [
        await list(setter, "folder", ""),
        await list(setter, "folder", "la"),
        await list(close, "next", ""),
    ];

    // read the input the method requires
    const on = close.on([note.policy.reference(client.$scope, id)]);
    const asked = actions.asked(close, null, on);
    const call = present(close.call, "the call");
    const next = present(asked[0], "the next input");
    const values = call.values(next, [{ id, folder: null }], note);

    expect({ listed, asked: asked.map(({ name }) => name), values }).toEqual({
        listed: [["No folder", "Inbox", "Later"], ["Later"], ["None", "Other"]],
        asked: ["next"],
        values: undefined,
    });
});

test("move a state by its method", async () => {
    // make a trip that a method ends, which takes a reason
    const trip = defineObject(
        {
            name: "trip",
            plural: "trips",
            title: t`${plural(argument("count"), { one: "trip", other: "trips" })}`,
            scope: board,
            fields: {
                owner: field.reference(principal.user).caller(),
                state: field
                    .state({
                        initial: "planned",
                        final: ["ended"],
                        moves: "any",
                        states: {
                            planned: { title: t`Planned` },
                            running: { title: t`Running` },
                            paused: { title: t`Paused` },
                            ended: { title: t`Ended` },
                        },
                        transitions: {
                            finish: {
                                from: ["running"],
                                to: "ended",
                                permission: "write",
                                method: "end",
                                visibility: "package",
                            },
                            cancel: {
                                from: ["paused"],
                                to: "ended",
                                permission: "write",
                                method: "drop",
                                visibility: "package",
                            },
                        },
                    })
                    .labeled(t`state`),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({
            list: method.list(),
            create: method.create({ permission: "read", title: t`New trip` }),
            update: method.update({ fields: ["state"] }),
            end: method.mutation({
                title: t`End`,
                permission: "write",
                input: {
                    reason: field
                        .string()
                        .optional()
                        .labeled(t`reason`),
                },
                inverse: Undoable.nested,
                isPredicted: true,
            }),
            drop: method.mutation({
                title: t`Drop`,
                permission: "write",
                input: {
                    reason: field
                        .string()
                        .optional()
                        .labeled(t`reason`),
                },
                inverse: Undoable.nested,
                isPredicted: true,
            }),
        }),
    ).implement({
        methods: {
            end: async (call) => {
                const { id, scope } = call;
                await call.mutate(call.caller, [trip.record("finish", { id }, scope)]);

                return call.target;
            },
            drop: async (call) => {
                const { id, scope } = call;
                await call.mutate(call.caller, [trip.record("cancel", { id }, scope)]);

                return call.target;
            },
        },
    });
    const [client] = await openBoards({ trip });
    const trips = [
        await client.trip.create({}).predicted,
        await client.trip.create({}).predicted,
    ].map(({ id }) => trip.policy.reference(client.$scope, id));
    const [started, other] = trips;

    // answer the questions of a page, cancelling the first and the last
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    const asked: string[][] = [];
    const answers = [undefined, { reason: "Rain" }, { reason: "Snow" }, undefined];
    actions.prompt(async ({ action, asked: inputs }: ActionQuestion) => {
        asked.push([action.name, ...inputs.map(({ name }) => name)]);
        const values = answers.shift();

        return values === undefined ? undefined : { values, again: null };
    });
    const states = () =>
        Promise.all(
            trips.map(async ({ id }) => {
                const row = await client.trip.findFirst({ where: { id } });

                return row?.state;
            }),
        );

    // start one trip, then end both, whose planned one no method ends
    const setter = trip.setter("state");
    await actions.run(setter, null, {
        ...setter.on([present(started, "a trip")]),
        state: "running",
    });
    await actions.run(setter, null, { ...setter.on(trips), state: "ended" });
    const cancelled = await states();
    await actions.run(setter, null, { ...setter.on(trips), state: "ended" });

    const ended = await states();

    // run the first again, then undo it, back into the state the method moves to
    await actions.run(setter, null, {
        ...setter.on([present(started, "a trip")]),
        state: "running",
    });
    await client.$undoStack.undo();
    const undone = await states();

    // end one trip and cancel the question of the other, whose state another method moves
    for (const [reference, state] of [
        [started, "running"],
        [other, "paused"],
    ] as const) {
        await actions.run(setter, null, { ...setter.on([present(reference, "a trip")]), state });
    }
    await actions.run(setter, null, { ...setter.on(trips), state: "ended" });

    expect({ asked, cancelled, ended, undone, apart: await states() }).toEqual({
        asked: [
            ["trip.end", "reason"],
            ["trip.end", "reason"],
            ["trip.end", "reason"],
            ["trip.drop", "reason"],
        ],
        cancelled: ["running", "planned"],
        ended: ["ended", "ended"],
        undone: ["ended", "ended"],
        apart: ["ended", "paused"],
    });
});

test("ask for missing values", async () => {
    // answer each question in turn, cancelling the first
    const { actions, cards, state } = await openPage();
    const [apples, bread] = cards;
    actions.place(() => Place.current(apples ?? card.policy.reference("", "")));
    const asked: string[][] = [];
    const answers = [undefined, { after: bread ?? null }, { title: "Dates" }];
    actions.prompt(async ({ action, asked: inputs }: ActionQuestion) => {
        asked.push([action.name, ...inputs.map(({ name }) => name)]);

        const values = answers.shift();

        return values === undefined ? undefined : { values, again: null };
    });

    // put the page's card after another twice, then add one, asked and given
    await actions.run(follow, null);
    const cancelled = await state();
    await actions.run(follow, null);
    await actions.run(add, null);
    await actions.run(add, null, { title: "Eggs" });

    expect({ asked, cancelled, state: await state() }).toEqual({
        asked: [
            ["card.follow", "after"],
            ["card.follow", "after"],
            ["card.add", "title"],
        ],
        cancelled: [["Apples open", "Bread open"], ["Cheese open"]],
        state: [["Bread open", "Bread open", "Dates open", "Eggs open"], ["Cheese open"]],
    });
});

test("ask an action by its own prompt", async () => {
    // give adding a card its own form, before the form of every action
    const { actions } = await openPage();
    const asked: [string, string][] = [];
    const stop = actions.prompt(async ({ action }: ActionQuestion) => {
        asked.push(["own", action.name]);

        return await Promise.resolve(undefined);
    }, add);
    actions.prompt(async ({ action }: ActionQuestion) => {
        asked.push(["shared", action.name]);

        return await Promise.resolve(undefined);
    });

    // add a card and follow one, then add one without the form
    await actions.run(add, null);
    await actions.run(follow, null);
    stop();
    await actions.run(add, null);

    expect(asked).toEqual([
        ["own", "card.add"],
        ["shared", "card.follow"],
        ["shared", "card.add"],
    ]);
});

test("mark a control while its action runs", async () => {
    // handle bold by asking for a card's title, then by working until told
    const { actions } = await openPage();
    const question = Promise.withResolvers<{ values: { title: string }; again: null }>();
    const work = Promise.withResolvers<void>();
    actions.prompt(() => question.promise);
    actions.handle(bold, {
        run: async () => {
            await actions.run(add, null);
            await work.promise;
        },
    });
    const control = document.createElement("button");
    const other = document.createElement("button");
    const read = async () => {
        await wait(0);
        flush();

        return [control, other].map((each) => [actions.isRunning(each), actions.isBusy(each)]);
    };

    // read the state before the run, during the question and the work, and after
    const before = await read();
    actions.start(bold, null, {}, control);
    const asking = await read();
    question.resolve({ values: { title: "Dates" }, again: null });
    const working = await read();
    work.resolve();
    const after = await read();

    expect({ before, asking, working, after }).toEqual({
        before: [
            [false, false],
            [false, false],
        ],
        asking: [
            [true, false],
            [false, false],
        ],
        working: [
            [true, true],
            [false, false],
        ],
        after: [
            [false, false],
            [false, false],
        ],
    });
});

test("ask a run with given values only for missing required ones", async () => {
    // answer each question with a title
    const { actions, state } = await openPage();
    const asked: string[][] = [];
    actions.prompt(async ({ asked: inputs }: ActionQuestion) => {
        asked.push(inputs.map(({ name }) => name));

        return { values: { title: "Dates" }, again: null };
    });

    // add a card bare, given its status alone, and given its title alone
    await actions.run(addMarked, null);
    await actions.run(addMarked, null, { status: "done" });
    await actions.run(addMarked, null, { title: "Eggs" });

    // expect the bare run asked for every input, the status run for the title, the titled none
    expect({ asked, state: await state() }).toEqual({
        asked: [["title", "status"], ["title"]],
        state: [
            ["Apples open", "Bread open", "Dates open", "Dates done", "Eggs open"],
            ["Cheese open"],
        ],
    });
});

test("press a creation's key while what it starts with loads", async () => {
    // start cards in a list that loads their status
    const { actions, state } = await openPage();
    const list = Promise.withResolvers<"done">();
    const load = (status: Promise<"done">) => {
        const loaded = createRoot(() => createMemo(() => status));
        onTestFinished(
            actions.place(() => new Place().with(creating(card), () => ({ status: loaded() }))),
        );
    };
    load(list.promise);

    // answer the question with a title, while a nearer list loads
    const told: string[] = [];
    onTestFinished(actions.report(({ kind }) => void told.push(kind)));
    actions.prompt(async () => {
        load(frame().then(() => "done"));

        return await Promise.resolve({ values: { title: "Dates" }, again: null });
    });

    // press the key before the first list loads
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    actions.listen(closing.signal);
    const isTaken = pressOn(document.body, "c");
    list.resolve("done");
    await expect.poll(() => told.length).toBe(1);

    expect({ isTaken, told, state: await state() }).toEqual({
        isTaken: true,
        told: ["succeeded"],
        state: [["Apples open", "Bread open", "Dates done"], ["Cheese open"]],
    });
});

test("ask again while creating more", async () => {
    // add a card and ask for more, then cancel the next one
    const { actions, state } = await openPage();
    const questions: (readonly [string[], boolean])[] = [];
    const isCancelled = Promise.withResolvers<void>();
    actions.prompt(async ({ asked, isAgain }: ActionQuestion) => {
        questions.push([asked.map(({ name }) => name), isAgain]);
        if (isAgain) {
            isCancelled.resolve();

            return undefined;
        }

        return { values: { title: "Dates" }, again: {} };
    });
    await actions.run(add, null);
    await isCancelled.promise;

    // expect a second question for the title, asked again while creating more
    expect({ questions, state: await state() }).toEqual({
        questions: [
            [["title"], false],
            [["title"], true],
        ],
        state: [["Apples open", "Bread open", "Dates open"], ["Cheese open"]],
    });
});

test("create more from the first question inside an object of the same type", async () => {
    // nest chores, each asked for its title
    const chore = defineObject(
        {
            name: "chore",
            plural: "chores",
            title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
            scope: board,
            traits: [nested({ in: "self", optional: true, add: "write" })],
            fields: {
                owner: field.reference(principal.user).caller(),
                title: field.string(schema.string()).labeled(t`Title`),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ list: method.list(), create: method.create({ title: t`New chore` }) }),
    );
    const [client] = await openBoards({ chore });
    const { id } = await client.chore.create({ title: "Clean" }).predicted;
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // cancel the question of a chore on the board, then of one inside the first
    const questions: boolean[] = [];
    actions.prompt(async ({ isAgain }: ActionQuestion) => {
        questions.push(isAgain);

        return undefined;
    });
    await actions.run(chore.action("create"), null);
    await actions.run(chore.action("create"), null, {
        parent: chore.reference(client.$scope, id),
    });

    expect(questions).toEqual([false, true]);
});

test("start a creation in the only parent the person may add to", async () => {
    const owned = { owner: field.reference(principal.user).caller() };
    const title = field.string(schema.string()).labeled(t`Title`);

    // declare labels on any type that takes them
    const label = defineObject(
        {
            name: "label",
            plural: "labels",
            title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
            scope: board,
            traits: [nested({ in: "any", add: "write" })],
            fields: { title },
            access: {
                permissions: { read: through("parent", "read"), write: through("parent", "write") },
            },
        },
        (method) => ({ create: method.create({ title: t`New label` }) }),
    );

    // declare notes in books, each written in by its author
    const book = defineObject(
        {
            name: "book",
            plural: "books",
            title: t`${plural(argument("count"), { one: "book", other: "books" })}`,
            scope: board,
            fields: { ...owned, author: field.reference(principal.user), title },
            attachments: [label.attach({ by: "write" })],
            access: {
                permissions: { read: relation("owner"), write: relation("author") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ list: method.list(), create: method.create({ title: t`New book` }) }),
    );
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: board,
            traits: [nested({ in: book, add: "write" })],
            fields: { title },
            access: {
                permissions: { read: through("parent", "read"), write: through("parent", "write") },
            },
        },
        (method) => ({ list: method.list(), create: method.create({ title: t`New note` }) }),
    );
    const [client] = await openBoards({ book, note, label });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // ask nothing without a book and with another author's
    //  and cancel the question of a note and a label with one book, and of a note with two
    const questions: JsonObject[] = [];
    actions.prompt(async ({ values, initial }: ActionQuestion) => {
        questions.push({ values, initial: await initial });

        return undefined;
    });
    await actions.run(note.action("create"), null);
    await client.book.create({ title: "Almanac", author: OTHER }).predicted;
    await actions.run(note.action("create"), null);
    const { id } = await client.book.create({ title: "Log", author: PERSON }).predicted;
    await actions.run(note.action("create"), null);
    await actions.run(label.action("create"), null);
    await client.book.create({ title: "Plans", author: PERSON }).predicted;
    await actions.run(note.action("create"), null);

    // list the books the question offers
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const input = note.action("create").inputs.find(({ name }) => name === "parent");
    const objects = present(input?.objects, "the books of a new note");
    const offered = await actions.search(objects, "", client.$scope, localization);

    const parent = book.reference(client.$scope, id);
    expect({
        questions,
        offered: offered
            .map((choice) => choice.title)
            .toSorted((left, right) => left.localeCompare(right)),
    }).toEqual({
        questions: [
            { values: {}, initial: { parent } },
            { values: {}, initial: { parent } },
            { values: {}, initial: {} },
        ],
        offered: ["Log", "Plans"],
    });
});

test("start a creation that needs a time at the next half hour", async () => {
    // live a quarter hour off UTC's half hours
    testWorld({ timeZone: "Asia/Kathmandu" });

    // plan talks at a time, and errands with or without one
    const owner = field.reference(principal.user).caller();
    const startsAt = field.time().labeled(t`Start`);
    const endsAt = field.time().labeled(t`End`);
    const access = {
        permissions: { read: relation("owner"), write: relation("owner") },
        reserved: ["read", "write"],
    } as const;
    const talk = defineObject(
        {
            name: "talk",
            plural: "talks",
            title: t`${plural(argument("count"), { one: "talk", other: "talks" })}`,
            scope: board,
            traits: [timed({ start: "startsAt", end: "endsAt" })],
            fields: { owner, startsAt, endsAt },
            access,
        },
        (method) => ({ create: method.create({ title: t`New talk` }) }),
    );
    const errand = defineObject(
        {
            name: "errand",
            plural: "errands",
            title: t`${plural(argument("count"), { one: "errand", other: "errands" })}`,
            scope: board,
            traits: [timed({ start: "startsAt", end: "endsAt" })],
            fields: {
                owner,
                title: field.string(schema.string()).labeled(t`Title`),
                startsAt: field
                    .time()
                    .optional()
                    .labeled(t`Start`),
                endsAt: field
                    .time()
                    .optional()
                    .labeled(t`End`),
            },
            access,
        },
        (method) => ({ create: method.create({ title: t`New errand` }) }),
    );
    const [client] = await openBoards({ talk, errand });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // cancel the question of each
    const questions: JsonObject[] = [];
    actions.prompt(async ({ values }: ActionQuestion) => {
        questions.push(values);

        return undefined;
    });
    const { now } = client.$context().moment;
    await actions.run(talk.action("create"), null);
    await actions.run(errand.action("create"), null);

    // take an hour from the first quarter past or quarter to of UTC after now
    const quarter = 15 * 60 * 1000;
    const start = now + 2 * quarter - ((now + quarter) % (2 * quarter) || 2 * quarter);
    expect(questions).toEqual([{ startsAt: start, endsAt: start + 4 * quarter }, {}]);
});

test("ask again for a refused creation with what the person gave", async () => {
    // refuse a card, then cancel the second question
    const { actions, clients, state } = await openPage();
    const refused = ObjectError.of("CALL_BLOCKED", "cannot add card: the board is full");
    vi.spyOn(clients[0], "$perform").mockImplementationOnce(() => {
        const answered = Promise.reject<readonly unknown[]>(refused);
        answered.catch(() => undefined);

        return new Submission(answered, answered);
    });
    const told: string[] = [];
    onTestFinished(actions.report(({ kind }) => told.push(kind)));
    const questions: unknown[] = [];
    actions.prompt(async ({ values, isAgain }: ActionQuestion) => {
        questions.push([values, isAgain]);

        return questions.length === 1 ? { values: { title: "Dates" }, again: null } : undefined;
    });
    const result = await actions.run(add, null);

    // expect the title again and no card
    expect({ questions, told, result, state: await state() }).toEqual({
        questions: [
            [{}, false],
            [{ title: "Dates" }, false],
        ],
        told: ["failed"],
        result: undefined,
        state: [["Apples open", "Bread open"], ["Cheese open"]],
    });
});

test("confirm permanent removal", async () => {
    // remove the page's card by its own method, first with nobody to ask
    const { actions, cards, state } = await openPage();
    const [apples] = cards;
    actions.place(() => Place.current(apples ?? card.policy.reference("", "")));
    const remove = (await actions.at(null)).find(({ name }) => name === "card.delete");
    if (remove === undefined) {
        throw new TypeError("the page offers no delete");
    }
    const refused = await actions.run(remove, null).catch((error: unknown) => String(error));
    const titles: (string | Message | null)[] = [];
    actions.prompt(async (question) => {
        titles.push(question.title);

        return { values: {}, again: null };
    });
    await actions.run(remove, null);

    // expect the confirm to name the one card it removes
    expect({ refused, titles, state: await state() }).toEqual({
        refused: `TypeError: action '${card.package.id}/card.delete' removes for good, and no part of the page asks to confirm it`,
        titles: ["Apples"],
        state: [["Bread open"], ["Cheese open"]],
    });
});

test("confirm removing a given object by its title", async () => {
    // remove a card given by reference, with no place around
    const { actions, cards } = await openPage();
    const [apples] = cards;
    const remove = card.action("delete");
    const titles: (string | Message | null)[] = [];
    actions.prompt(async (question) => {
        titles.push(question.title);

        return { values: {}, again: null };
    });
    await actions.run(remove, null, JsonValue.object(remove.on([present(apples, "apples")])));

    // expect the confirm to name the card
    expect(titles).toEqual(["Apples"]);
});

test("follow shared target values", async () => {
    // select a card of each board, and follow where they stand
    const { actions, cards } = await openPage();
    const [apples, , cheese] = cards;
    const several = [apples, cheese].filter((each) => each !== undefined);
    actions.place(() => Place.selected(several));
    const [input] = actions.asked(markCard, null);
    const told: (readonly JsonValue[])[] = [];
    actions.offer(markCard);
    const { container } = render(
        () => {
            const values = useAction(() => ({ action: markCard, element: null })).values;

            return <output>{JSON.stringify(values())}</output>;
        },
        { actions },
    );
    const settle = async (expected: readonly JsonValue[]) => {
        await expect
            .poll(() => {
                flush();

                return container.textContent;
            })
            .toBe(JSON.stringify(expected));
        told.push(expected);
    };
    await settle(["open"]);

    // finish one through a narrower place, then both
    const narrow = actions.place(() => Place.selected(several.slice(0, 1)));
    await actions.run(finish, null);
    narrow();
    await settle([]);
    await actions.run(markCard, null, { state: "done" });
    await settle(["done"]);

    expect({ names: input?.name, told }).toEqual({
        names: "state",
        told: [["open"], [], ["done"]],
    });
});

test("title a chosen object by its row", async () => {
    // pick bread to put apples after
    const { actions, cards } = await openPage();
    const [apples, bread] = cards;
    actions.place(() => Place.selected([present(apples, "apples")]));
    const [after] = actions.asked(follow, null);
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const chosen = await actions.choice(
        follow,
        present(after, "the input 'after'"),
        present(bread, "bread"),
        [],
        localization,
        { now: 0, timeZone: "UTC" },
    );

    // expect the card's title and its card, read from its row
    expect(chosen).toEqual({
        value: bread,
        title: "Bread",
        isUntitled: false,
        card: { owner: PERSON, status: "open" },
    });
});

test("title a declared choice at once", async () => {
    // title the state a card is marked with
    const { actions } = await openPage();
    const state = present(
        markCard.inputs.find(({ name }) => name === "state"),
        "the input 'state'",
    );
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const moment = { now: 0, timeZone: "UTC" };
    const titled = actions.choice(markCard, state, "done", [], localization, moment);

    // expect its title without a promise
    expect(titled).toEqual(markCard.choice(state, "done", localization, moment));
});

test("decide an action on given objects once", async () => {
    // follow an action on a given card, and one on the card around it
    const { actions, cards } = await openPage();
    const apples = present(cards[0], "apples");
    actions.place(() => Place.selected([apples]));
    render(
        () => {
            const own = useAction(() => ({
                action: finish,
                element: null,
                given: finish.on([apples]),
            }));
            const around = useAction(() => ({ action: finish, element: null }));

            return <output>{`${String(own.isEnabled())} ${String(around.isEnabled())}`}</output>;
        },
        { actions },
    );
    flush();
    const has = vi.spyOn(actions, "has");
    const checks = vi.spyOn(actions, "checks");

    // give the page another place
    onTestFinished(actions.place(() => new Place()));
    flush();

    // expect only the action on the card around to be decided again
    const again = [[finish, null, {}]];
    expect({ has: has.mock.calls, checks: checks.mock.calls }).toEqual({
        has: again,
        checks: again,
    });
});

test("title a value once while its place is given anew", async () => {
    // show the state of a card
    const { actions, cards } = await openPage();
    const apples = present(cards[0], "apples");
    const [edit, setEdit] = createSignal(0);
    actions.place(() => {
        edit();

        return Place.selected([apples]);
    });
    const titled = vi.spyOn(actions, "choice");
    const { container } = render(
        () => {
            const own = useAction(() => ({ action: markCard, element: null }));

            return <output>{titlesOf(own.current())}</output>;
        },
        { actions },
    );
    await expect
        .poll(() => {
            flush();

            return container.textContent;
        })
        .toBe("open");

    // give the same place again, as an edit of another property does
    for (const count of [1, 2, 3]) {
        setEdit(count);
        flush();
    }

    expect({ shown: container.textContent, titled: titled.mock.calls.length }).toEqual({
        shown: "open",
        titled: 1,
    });
});

test("search no objects for a place without a text", async () => {
    // follow a place without a text, then with one
    const { actions, cards } = await openPage();
    const [apples] = cards;
    actions.place(() => Place.selected([present(apples, "apples")]));
    const searched = vi.spyOn(actions, "search");
    const [text, setText] = createSignal<string | undefined>(undefined);
    const { container } = render(
        () => {
            const own = useAction(() => {
                const typed = text();

                return typed === undefined
                    ? { action: follow, element: null }
                    : { action: follow, element: null, text: typed };
            });

            return <output>{titlesOf(own.choices())}</output>;
        },
        { actions },
    );
    flush();
    const closed = { searches: searched.mock.calls.length, shown: container.textContent };

    // open it with an empty text, and wait for the other cards of apples' board
    setText("");
    await expect
        .poll(() => {
            flush();

            return container.textContent;
        })
        .toBe("Bread");

    // expect no search while closed, one once a text lists
    expect({ closed, searches: searched.mock.calls.length }).toEqual({
        closed: { searches: 0, shown: "" },
        searches: 1,
    });
});

/** Write the titles of some choices, nothing for none. */
function titlesOf(choices: readonly Choice[] | undefined): string {
    return (choices ?? []).map(({ title }) => title).join();
}

test("give the page a place that follows its component", () => {
    // give the page the current card, then another, then nothing once the component goes
    const actions = new ActionRegistry();
    const [current, setCurrent] = createSignal(card.policy.reference("board-1", "card-1"));
    const { unmount } = render(
        () => {
            onCleanup(actions.place(() => Place.current(current())));

            return <output />;
        },
        { actions },
    );
    const shown = () => {
        flush();

        return actions.places(null).map((given) => JSON.stringify(given));
    };
    const first = shown();
    setCurrent(card.policy.reference("board-1", "card-2"));
    const second = shown();
    unmount();

    expect([first, second, shown()]).toEqual([
        [JSON.stringify(Place.current(card.policy.reference("board-1", "card-1")))],
        [JSON.stringify(Place.current(card.policy.reference("board-1", "card-2")))],
        [],
    ]);
});

test("give the actions a part's last place, never its state once it ends", () => {
    // show a card's part, which gives its place, and follow the places at it from outside
    const actions = new ActionRegistry();
    const [current, setCurrent] = createSignal<ObjectReference | undefined>(
        card.policy.reference("board-1", "card-1"),
    );
    let inside: Element | undefined;
    render(
        () => (
            <Show when={current()}>
                {(shown) => (
                    <div ref={place(() => Place.current(shown()))}>
                        <output ref={(element) => void (inside = element)} />
                    </div>
                )}
            </Show>
        ),
        { actions },
    );
    const followed: number[] = [];
    const errors: unknown[] = [];
    createRoot(() =>
        createEffect(() => (inside === undefined ? 0 : actions.places(inside).length), {
            effect: (count) => void followed.push(count),
            error: (error) => void errors.push(error),
        }),
    );
    flush();

    // end the part
    setCurrent(undefined);
    flush();

    // expect its place, then none, and no read of its ended state
    expect({ followed, errors }).toEqual({ followed: [1, 0], errors: [] });
});

test("give a part's last place while its end loads", async () => {
    // show a card's part beside a note that loads for each card
    const actions = new ActionRegistry();
    const apples = card.policy.reference("board-1", "card-1");
    const [current, setCurrent] = createSignal<ObjectReference | undefined>(apples);
    const note = Promise.withResolvers<string>();
    const errors: unknown[] = [];
    let inside: Element | undefined;
    const { container } = render(
        () => {
            const loaded = createMemo(() => (current() === undefined ? note.promise : "apples"));

            return (
                <Errored fallback={(error) => <b>{String(errors.push(error()))}</b>}>
                    <Loading>
                        <Show when={current()}>
                            {(shown) => (
                                <div ref={place(() => Place.current(shown()))}>
                                    <output ref={(element) => void (inside = element)} />
                                </div>
                            )}
                        </Show>
                        <i>{loaded()}</i>
                    </Loading>
                </Errored>
            );
        },
        { actions },
    );
    flush();
    const shown = () => [
        container.textContent,
        actions.places(present(inside, "the part")).map((given) => JSON.stringify(given)),
    ];
    const before = shown();

    // end the part, whose note still loads
    setCurrent(undefined);
    flush();
    const during = shown();

    // load the note
    note.resolve("none");
    await expect
        .poll(() => {
            flush();

            return container.textContent;
        })
        .toBe("none");

    // expect the card's place until the part ends
    const given = [JSON.stringify(Place.current(apples))];
    expect({ before, during, after: shown(), errors }).toEqual({
        before: ["apples", given],
        during: ["apples", given],
        after: ["none", []],
        errors: [],
    });
});

test("give a part's last place while its object loads anew", async () => {
    // show a part whose place loads for each card, and follow the places at it from outside
    const actions = new ActionRegistry();
    const [id, setId] = createSignal("card-1");
    const loads = new Map(
        ["card-1", "card-2"].map((each) => [each, Promise.withResolvers<ObjectReference>()]),
    );
    const load = (each: string) => present(loads.get(each), each);
    let inside: Element | undefined;
    render(
        () => {
            const loaded = createMemo(() => load(id()).promise);

            return (
                <Loading>
                    <div ref={place(() => Place.current(loaded()))}>
                        <output ref={(element) => void (inside = element)} />
                        {loaded().id}
                    </div>
                </Loading>
            );
        },
        { actions },
    );
    const followed: string[] = [];
    const errors: unknown[] = [];
    const shown = () =>
        inside === undefined
            ? ""
            : actions
                  .places(inside)
                  .map((given) => JSON.stringify(given))
                  .join();
    const [one, other] = ["card-1", "card-2"].map((each) =>
        JSON.stringify(Place.current(card.policy.reference("board-1", each))),
    );
    const arrive = async (each: string, expected: string | undefined) => {
        load(each).resolve(card.policy.reference("board-1", each));
        await expect
            .poll(() => {
                flush();

                return shown();
            })
            .toBe(expected);
    };
    await arrive("card-1", one);
    createRoot(() =>
        createEffect(shown, {
            effect: (each) => void followed.push(each),
            error: (error) => void errors.push(error),
        }),
    );
    flush();

    // load another card
    setId("card-2");
    flush();
    const during = shown();
    await arrive("card-2", other);

    // expect the first card's place until the second one is there
    expect({ during, followed, errors }).toEqual({
        during: one,
        followed: [one, other],
        errors: [],
    });
});

test("pick from search results", async () => {
    // add a card found by its words alone
    const { actions, clients } = await openPage();
    const [first] = clients;
    await first.card.create({ title: "Zebra crossing" }).predicted;
    const input = present(
        follow.inputs.find(({ name }) => name === "after"),
        "the picked input",
    );

    // search as a person types, the choices found before staying until the next are read
    const [text, setText] = createSignal<string | undefined>("zeb");
    const { container } = render(
        () => {
            const client = actions.clientOf(follow, input, null);
            const found = useSearch(text, {
                types: [card],
                limit: 5,
                ...(client === undefined ? {} : { scope: () => client.$scope }),
            });

            return <output>{titlesOf(found())}</output>;
        },
        { actions },
    );
    const shown: (string | null)[] = [];
    const settle = async (expected: string) => {
        await expect
            .poll(() => {
                flush();
                shown.push(container.textContent);

                return container.textContent;
            })
            .toBe(expected);
    };
    await settle("Zebra crossing");
    shown.length = 0;
    setText("cross");
    await testWorld().simulation.sleep(200);
    await settle("Zebra crossing");

    // show a choice at every read
    expect(shown.filter((each) => each === "")).toEqual([]);
});

test("narrow search results at once as a person types", async () => {
    // add two cards a search finds by one word
    const { actions, clients } = await openPage();
    const [first] = clients;
    await first.card.create({ title: "Zebra crossing" }).predicted;
    await first.card.create({ title: "Zebra stripes" }).predicted;
    const input = present(
        follow.inputs.find(({ name }) => name === "after"),
        "the picked input",
    );

    // find both by their shared word
    const [text, setText] = createSignal<string | undefined>("zebra");
    const { container } = render(
        () => {
            const client = actions.clientOf(follow, input, null);
            const found = useSearch(text, {
                types: [card],
                limit: 5,
                ...(client === undefined ? {} : { scope: () => client.$scope }),
            });

            return <output>{titlesOf(found())}</output>;
        },
        { actions },
    );
    await expect
        .poll(() => {
            flush();

            return container.textContent;
        })
        .toBe("Zebra stripes,Zebra crossing");

    // type more, and read the narrowed choices before the typing pause ends
    setText("zebra str");
    flush();

    expect(container.textContent).toBe("Zebra stripes");
});

test("show the latest search", async () => {
    // serve two cards with distinct titles
    const { actions, clients } = await openPage();
    const [first] = clients;
    await first.card.create({ title: "Alpha" }).predicted;
    await first.card.create({ title: "Beta" }).predicted;
    const input = present(
        follow.inputs.find(({ name }) => name === "after"),
        "the picked input",
    );

    // delay the first search answer while letting the second answer immediately
    const original = first.$search.bind(first);
    const release = Promise.withResolvers<void>();
    let isDelayed = true;
    first.$search = (typed, options) => {
        const live = original(typed, options);
        if (!isDelayed) {
            return live;
        }
        isDelayed = false;

        return Subscription.defer(async () => {
            await release.promise;

            return live;
        });
    };

    // start the slow search, then replace it with a newer text
    const [text, setText] = createSignal<string | undefined>("Alpha");
    const { container } = render(
        () => {
            const client = actions.clientOf(follow, input, null);
            const found = useSearch(text, {
                types: [card],
                limit: 5,
                ...(client === undefined ? {} : { scope: () => client.$scope }),
            });

            return <output>{titlesOf(found())}</output>;
        },
        { actions },
    );
    flush();
    await Promise.resolve();
    setText("Beta");
    flush();
    await expect
        .poll(() => {
            flush();

            return container.textContent;
        })
        .toBe("Beta");

    // release the older search and verify it never overwrites the newer answer
    release.resolve();
    await Promise.resolve();
    await Promise.resolve();
    flush();

    expect(container.textContent).toBe("Beta");
});

test("drop the search results of another condition or type at once", async () => {
    // search all cards by a word
    const { actions, clients } = await openPage();
    const [first] = clients;
    await first.card.create({ title: "Zebra crossing" }).predicted;
    await first.card.create({ title: "Zebra stripes" }).predicted;
    const [where, setWhere] = createSignal<JsonCondition>({});
    const [types, setTypes] = createSignal<readonly ObjectType[]>([card]);
    const { container } = render(
        () => {
            const found = useSearch(() => "zebra", {
                get types() {
                    return types();
                },
                limit: 5,
                where,
                scope: () => first.$scope,
            });

            return <output>{titlesOf(found())}</output>;
        },
        { actions },
    );
    const settle = async (expected: string) => {
        await expect
            .poll(() => {
                flush();

                return container.textContent;
            })
            .toBe(expected);
    };
    await settle("Zebra stripes,Zebra crossing");

    // ask for one title with the same text, reading before its answer
    setWhere({ title: "Zebra stripes" });
    flush();
    const conditioned = container.textContent;
    await settle("Zebra stripes");

    // ask for no type
    setTypes([]);
    flush();

    expect({ conditioned, typed: container.textContent }).toEqual({ conditioned: "", typed: "" });
});

test("title only what reads by its title", () => {
    // define a type whose untitled objects read as their time
    const copy = defineObject(
        {
            name: "copy",
            plural: "copies",
            title: t`${plural(argument("count"), { one: "copy", other: "copies" })}`,
            scope: board,
            fields: {
                title: field
                    .string()
                    .optional()
                    .labeled(t`title`),
                at: field.time().labeled(t`time`),
            },
            access: { permissions: { read: none() } },
            traits: [presentable({ title: ["title", "at"] })],
        },
        (method) => ({ create: method.create({ permission: "read" }) }),
    );
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const creates = [card, copy].map(
        (type) =>
            new ActionRegistry().paletteEntry(type.action("create"), null, localization).creates,
    );

    expect(creates).toEqual([
        { type: card.typeReference, title: "title", isAttached: false },
        null,
    ]);
});

test("list more search results", async () => {
    // create five cards of one word on a board
    const { actions, clients } = await openPage();
    const [first] = clients;
    for (const name of ["Ada", "Grace", "Joan", "Mary", "Radia"]) {
        await first.card.create({ title: `Zebra ${name}` });
    }

    // list two of them, following each answer
    const [text, setText] = createSignal("zebra");
    let found: SearchAccessor | undefined;
    const counts: number[] = [];
    const { container } = render(
        () => {
            const search = useSearch(text, { types: [card], limit: 2, scope: () => first.$scope });
            found = search;

            return <output>{String(search().length)}</output>;
        },
        { actions },
    );
    const settle = async (expected: number) => {
        await expect
            .poll(() => {
                flush();
                counts.push(Number(container.textContent));

                return { count: counts.at(-1), isFetching: found?.isFetching() };
            })
            .toEqual({ count: expected, isFetching: false });

        return found?.hasNext();
    };
    const next = [await settle(2)];
    const shown = titlesOf(found?.());
    counts.length = 0;

    // list four, then the last one, and nothing after it
    for (const expected of [4, 5, 5]) {
        found?.fetchNext();
        flush();
        next.push(await settle(expected));
    }
    const listed = titlesOf(found?.().slice(0, 2));
    const isShrunk = counts.some((count, index) => count < (counts[index - 1] ?? 2));

    // start over with another text
    for (const [typed, expected] of [
        ["zebra a", 1],
        ["zebra", 2],
    ] as const) {
        setText(typed);
        await testWorld().simulation.sleep(200);
        next.push(await settle(expected));
    }

    // expect the first results in place, and never fewer while more load
    expect({ next, listed, isShrunk }).toEqual({
        next: [true, true, false, false, false, true],
        listed: shown,
        isShrunk: false,
    });
});

test("leave out the objects other inputs have", async () => {
    // select one of three cards, and pick another to put it after
    const { actions, clients } = await openPage();
    const [first] = clients;
    const ada = await first.card.create({ title: "Ada" }).predicted;
    await first.card.create({ title: "Grace" }).predicted;
    await first.card.create({ title: "Radia" }).predicted;
    const input = present(
        follow.inputs.find(({ name }) => name === "after"),
        "the picked input",
    );
    const values = { cards: [card.reference(first.$scope, ada.id)] };

    // list every other card from the start, without a text, the newest first
    const { container } = render(
        () => {
            const client = actions.clientOf(follow, input, null);
            const where = createMemo(async () => await actions.where(follow, input, null, values));
            const found = useSearch(() => "", {
                types: [card],
                limit: 5,
                where,
                ...(client === undefined ? {} : { scope: () => client.$scope }),
            });

            return <output>{titlesOf(found())}</output>;
        },
        { actions },
    );
    await expect
        .poll(() => {
            flush();

            return container.textContent;
        })
        .toBe("Radia,Grace,Bread,Apples");
});

test("complete an offline scope with what it has", async () => {
    // attach a board whose server is silent and which has no card
    const { actions, clients } = await openPage();
    const [client] = clients;
    vi.spyOn(client, "$search").mockImplementation(() =>
        Subscription.from({
            ready: new Promise(() => {}),
            read: () => new Promise(() => {}),
            latest: () => undefined,
            watch: async function* () {
                const position = { log: "board", epoch: "first", sequence: 0 };
                const value: SearchResult = { text: "zebra", isCorrected: false, hits: [] };
                yield { value, position, isComplete: false };
                await new Promise(() => {});
            },
            close: async () => {},
        }),
    );
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // search it, and lose the connection meanwhile
    let found: SearchAccessor | undefined;
    render(
        () => {
            found = useSearch(() => "zebra", { types: [card], limit: 5 });

            return <output>{titlesOf(found())}</output>;
        },
        { actions },
    );
    const read = async () => {
        await testWorld().simulation.sleep(100);
        flush();

        return [found?.(), found?.status()];
    };
    const silent = await read();
    client.$source.connection.set(ObjectConnectionState.offline(new Error("network is down")));

    expect({ silent, offline: await read() }).toEqual({
        silent: [[], "pending"],
        offline: [[], "offline"],
    });
});

test("search scopes live", async () => {
    // search the cards of the first board as a person types
    const { actions, clients } = await openPage();
    const [first, second] = clients;
    await first.card.create({ title: "The order book" }).predicted;
    await second.card.create({ title: "Order" }).predicted;
    // stop following the undo with the test
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[first.$scope, first]]),
            scope: first.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    const [text, setText] = createSignal<string | undefined>("order");
    const { container } = render(
        () => {
            const found = useSearch(text, { types: [card], limit: 5 });

            return (
                <output>
                    {titlesOf(found())}
                    {found.status() === "pending" ? " pending" : ""}
                    {found.isCorrected() ? found.text() : ""}
                </output>
            );
        },
        { actions },
    );
    const settle = async (expected: string) => {
        await expect
            .poll(() => {
                flush();

                return container.textContent;
            })
            .toBe(expected);
    };
    await settle("The order book");

    // attach the second board, and add and rename cards that match
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([
                [first.$scope, first],
                [second.$scope, second],
            ]),
            scope: first.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );
    await settle("Order,The order book");
    const { id } = await first.card.create({ title: "Order form" }).predicted;
    await settle("Order,Order form,The order book");
    await first.card.update({ id, title: "Margins" }).predicted;
    await settle("Order,The order book");

    // type on once typing pauses, and clear the text
    setText("order b");
    await testWorld().simulation.sleep(200);
    await settle("The order book");

    // correct a typo, until a card has it
    setText("bokk");
    await testWorld().simulation.sleep(200);
    await settle("The order bookbook");
    await first.card.create({ title: "Bokk choy" }).predicted;
    await settle("Bokk choy");
    setText(undefined);
    await settle("");
});

test("find the first parent of a creation until there is one", async () => {
    // declare entries in journals, each with a title and a time zone
    const owner = field
        .reference(principal.user)
        .caller()
        .labeled(t`Owner`);
    const title = field.string(schema.string()).labeled(t`Title`);
    const journal = defineObject(
        {
            name: "journal",
            plural: "journals",
            title: t`${plural(argument("count"), { one: "journal", other: "journals" })}`,
            scope: board,
            fields: { owner, title, timeZone: field.string(TimeZone).labeled(t`Time zone`) },
            traits: [presentable({ title: "title" })],
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ list: method.list(), create: method.create({ title: t`New journal` }) }),
    );
    const entry = defineObject(
        {
            name: "entry",
            plural: "entries",
            title: t`${plural(argument("count"), { one: "entry", other: "entries" })}`,
            scope: board,
            traits: [nested({ in: journal, add: "write" })],
            fields: { title },
            access: {
                permissions: { read: through("parent", "read"), write: through("parent", "write") },
            },
        },
        (method) => ({ list: method.list(), create: method.create({ title: t`New entry` }) }),
    );
    const [client] = await openBoards({ journal, entry });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, client]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // ask for an entry without a journal, then with one
    const localization = Localization.of("en", [], { timeZone: "Europe/Zurich" });
    const parents: unknown[] = [];
    actions.prompt(async (question: ActionQuestion) => {
        const parent = await actions.firstParent(question, localization);
        parents.push(parent && [parent.input.name, parent.creation.reference.name, parent.values]);

        return undefined;
    });
    await actions.run(entry.action("create"), null);
    await client.journal.create({ title: "Log", timeZone: "UTC" }).predicted;
    await actions.run(entry.action("create"), null);

    expect(parents).toEqual([
        ["parent", "journal.create", { title: "Journal", timeZone: "Europe/Zurich" }],
        undefined,
    ]);
});

test("read whether a creation attaches", () => {
    // attach a term, which needs a parent, to a page
    const term = defineObject(
        {
            name: "term",
            plural: "terms",
            title: t`${plural(argument("count"), { one: "term", other: "terms" })}`,
            fields: { title: field.string() },
            access: { permissions: { read: through("parent", "read") } },
            traits: [nested({ in: "any", add: "write" })],
        },
        (method) => ({ define: method.create({ title: t`New term` }) }),
    );
    const page = defineObject(
        {
            name: "page",
            plural: "pages",
            title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
            fields: {},
            access: { permissions: { read: none(), write: none() } },
            attachments: [term.attach({ by: "write" })],
        },
        (method) => ({ create: method.create({ permission: "write" }) }),
    );

    // expect one type and title, with and without a parent
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const registry = new ActionRegistry();
    const creates = [...page.attachers(), term.action("define"), page.action("create")].map(
        (action) => registry.paletteEntry(action, null, localization).creates,
    );
    expect(creates).toEqual([
        { type: term.typeReference, title: "title", isAttached: true },
        { type: term.typeReference, title: "title", isAttached: false },
        null,
    ]);
});

test("read permits again after an outage", async () => {
    // open a board with cards and steps
    const step = defineObject(
        {
            name: "step",
            plural: "steps",
            title: t`${plural(argument("count"), { one: "step", other: "steps" })}`,
            scope: board,
            fields: { title: field.string() },
            access: {
                permissions: { read: through("parent", "read"), write: through("parent", "write") },
            },
            traits: [nested({ in: card, add: "write" })],
        },
        (method) => ({ create: method.create({ title: t`New step` }) }),
    );
    const [client] = await openBoards({ card, step });
    const { id: cardId } = await client.card.create({ title: "Apples" });
    const sync = new Observable<ObjectSync>({
        ...ObjectSync.connecting,
        connection: { status: "online" },
    });
    let pendingError: Promise<void> | undefined;
    let isRestarting = false;
    const proxied: typeof client = new Proxy(client, {
        get(target, property, receiver): unknown {
            if (property === "$sync") {
                return sync;
            }
            if (property === "$declare") {
                return async (...arguments_: Parameters<typeof client.$declare>) => {
                    if (pendingError !== undefined) {
                        const waiting = pendingError;
                        pendingError = undefined;
                        await waiting;
                        throw Failure.error(
                            Failure.http("SERVICE_UNAVAILABLE", "server restarting"),
                        );
                    }
                    if (isRestarting) {
                        throw Failure.error(
                            Failure.http("SERVICE_UNAVAILABLE", "server restarting"),
                        );
                    }

                    return await target.$declare(...arguments_);
                };
            }

            return Reflect.get(target, property, receiver);
        },
    });
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[client.$scope, proxied]]),
            scope: client.$scope,
            installation: "installation-1",
            person: PERSON,
        },
        attaching.signal,
    );

    // restart under an open page for header and sidebar
    const headerCheck = [
        {
            ...card.typeReference,
            scope: client.$scope,
            id: null,
            permission: "write",
            child: step.typeReference,
        },
    ];
    const sidebarCheck = [
        {
            ...card.typeReference,
            scope: client.$scope,
            id: cardId,
            permission: "write",
            child: step.typeReference,
        },
    ];
    isRestarting = true;
    sync.set({ ...ObjectSync.connecting, connection: { status: "connecting" } });

    const asking = new AbortController();
    onTestFinished(() => asking.abort());
    const header = actions.decide(headerCheck, asking.signal);
    const sidebar = actions.decide(sidebarCheck, asking.signal);
    const duringRestart = await Promise.all([header.next(), sidebar.next()]);

    isRestarting = false;
    const recovered = Promise.all([header.next(), sidebar.next()]);
    sync.set({ ...ObjectSync.connecting, connection: { status: "online" } });
    const afterRestart = await recovered;

    // refuse, return online, then read the error
    const releaseError = Promise.withResolvers<void>();
    pendingError = releaseError.promise;
    const racing = new AbortController();
    onTestFinished(() => racing.abort());
    const late = actions.decide(headerCheck, racing.signal);
    const firstLate = late.next();
    sync.set({ ...ObjectSync.connecting, connection: { status: "connecting" } });
    sync.set({ ...ObjectSync.connecting, connection: { status: "online" } });
    releaseError.resolve();
    const lateUndecided = await firstLate;
    const lateRecovered = await late.next();

    expect({
        duringRestart: duringRestart.map((entry) =>
            entry.done === true ? undefined : entry.value,
        ),
        afterRestart: afterRestart.map((entry) => (entry.done === true ? undefined : entry.value)),
        lateUndecided: lateUndecided.done === true ? undefined : lateUndecided.value,
        lateRecovered: lateRecovered.done === true ? undefined : lateRecovered.value,
    }).toEqual({
        duringRestart: [undefined, undefined],
        afterRestart: [true, true],
        lateUndecided: undefined,
        lateRecovered: true,
    });
});
