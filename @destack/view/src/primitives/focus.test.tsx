import { testWorld } from "../test/browser.ts";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "solid-js";
import { createPageRoot } from "../test/dom.ts";
import { autofocus, createAutofocus, createFocusSignal } from "./focus.ts";

/** Add a button to the document. */
function button(): HTMLButtonElement {
    const element = document.createElement("button");
    document.body.append(element);

    return element;
}

test("follow element focus", async () => {
    const { tab } = testWorld();
    // focus one element before following, then move the focus
    const first = button();
    const second = button();
    first.focus();
    const observed = createPageRoot((disposeRoot) => {
        const isFirst = createFocusSignal(first);
        const isSecond = createFocusSignal(() => second);
        flush();
        const before = [isFirst(), isSecond()];
        second.focus();
        flush();
        const after = [isFirst(), isSecond()];
        disposeRoot();

        return [before, after];
    }, tab);

    expect(observed).toEqual([
        [true, false],
        [false, true],
    ]);
});

test("focus once settled when asked", () => {
    const { tab } = testWorld();
    const asking = button();
    asking.setAttribute("autofocus", "");
    const silent = button();
    const focused: boolean[] = [];
    for (const target of [silent, asking]) {
        document.body.focus();
        const dispose = createPageRoot((disposeRoot) => {
            autofocus()(target);

            return disposeRoot;
        }, tab);
        flush();
        focused.push(document.activeElement === target);
        dispose();
    }

    expect(focused).toEqual([false, true]);
});

test("leave the focus where a person types", () => {
    // focus an input, then mount an autofocused button elsewhere
    const { tab } = testWorld();
    const typing = document.createElement("input");
    document.body.append(typing);
    typing.focus();
    const asking = button();
    asking.setAttribute("autofocus", "");
    const dispose = createPageRoot((disposeRoot) => {
        autofocus()(asking);

        return disposeRoot;
    }, tab);
    flush();
    const isKept = document.activeElement === typing;
    dispose();
    typing.remove();

    expect(isKept).toBe(true);
});

test("move the focus into a popover that opens from a button", () => {
    // press a button, then open a popover with an autofocused input from it
    const { tab } = testWorld();
    const opener = button();
    opener.focus();
    const layer = document.createElement("div");
    layer.setAttribute("popover", "manual");
    const asking = document.createElement("input");
    asking.setAttribute("autofocus", "");
    layer.append(asking);
    document.body.append(layer);
    const dispose = createPageRoot((disposeRoot) => {
        autofocus()(asking);

        return disposeRoot;
    }, tab);
    flush();
    const isMoved = document.activeElement === asking;
    dispose();
    layer.remove();
    opener.remove();

    expect(isMoved).toBe(true);
});

test("focus accessor elements", async () => {
    const { simulation, tab } = testWorld();
    const first = button();
    const second = button();
    const [ref, setRef] = createSignal<HTMLButtonElement>();
    const dispose = createPageRoot((disposeRoot) => {
        createAutofocus(ref);

        return disposeRoot;
    }, tab);
    flush();
    await simulation.idle();
    const before = document.activeElement;
    setRef(first);
    flush();
    await simulation.idle();
    const afterFirst = document.activeElement;
    setRef(second);
    flush();
    await simulation.idle();
    const afterSecond = document.activeElement;
    dispose();
    setRef(first);
    flush();
    await simulation.idle();

    expect([before, afterFirst, afterSecond, document.activeElement]).toEqual([
        document.body,
        first,
        second,
        second,
    ]);
});
