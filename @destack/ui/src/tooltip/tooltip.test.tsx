import { Button } from "../button/index.ts";
import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./index.ts";
import { markup, render, stubPopovers, wait } from "@destack/view/test";

/** Find the element of a container's first match, refusing none. */
function find(container: Element, selector: string): HTMLElement {
    const element = container.querySelector<HTMLElement>(selector);
    if (element === null) {
        throw new TypeError(`element matching '${selector}' not found`);
    }

    return element;
}

/** Dispatch a pointer or focus event on an element. */
function fire(element: Element, type: string): void {
    element.dispatchEvent(
        new Event(type, { bubbles: type !== "pointerenter" && type !== "pointerleave" }),
    );
}

test("describe the trigger", () => {
    stubPopovers();
    const { container } = render(() => (
        <Tooltip>
            <TooltipTrigger
                render={(attributes) => <Button isIconOnly {...attributes} />}
                aria-label="Archive"
            >
                A
            </TooltipTrigger>
            <TooltipContent>Archive note</TooltipContent>
        </Tooltip>
    ));
    // focus the trigger from the keyboard, which a tooltip shows for
    const trigger = find(container, "[data-slot=tooltip-trigger]");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    trigger.focus();
    flush();
    expect(markup(container)).toBe(
        '<button data-variant="default" data-size="default" data-slot="tooltip-trigger" type="button" aria-label="Archive" data-popup-open="" aria-describedby="id-1" data-anchor-name="--id-1">A</button>' +
            '<div data-slot="tooltip-content" id="id-1" popover="hint" role="tooltip" data-open="" data-instant="" data-side="top" data-align="center" data-position-anchor="--id-1" data-popover-open="tooltip-trigger">Archive note</div>',
    );
});

test("show after a delay", async () => {
    stubPopovers();
    const { container } = render(() => (
        <Tooltip delay={20}>
            <TooltipTrigger>Archive</TooltipTrigger>
            <TooltipContent>Archive note</TooltipContent>
        </Tooltip>
    ));
    const trigger = find(container, "[data-slot=tooltip-trigger]");
    const tooltip = () => container.querySelector("[role=tooltip]");
    const isShown = (): boolean => tooltip()?.hasAttribute("data-popover-open") === true;
    fire(trigger, "pointerenter");
    const early = isShown();
    await wait(40);
    const late = isShown();

    // move the pointer from the trigger onto the tooltip, resting past the close delay
    fire(trigger, "pointerleave");
    fire(find(container, "[role=tooltip]"), "pointerenter");
    await wait(120);
    const hovered = isShown();

    // leave the tooltip, which hides after the close delay
    fire(find(container, "[role=tooltip]"), "pointerleave");
    const leaving = isShown();
    await wait(120);
    expect([early, late, hovered, leaving, isShown()]).toEqual([false, true, true, true, false]);
});

test("stay closed under a pointer that pressed", async () => {
    // press the trigger, and cover it with what opens
    stubPopovers();
    const { container } = render(() => (
        <Tooltip delay={0}>
            <TooltipTrigger>Open</TooltipTrigger>
            <TooltipContent>Open the picture</TooltipContent>
        </Tooltip>
    ));
    const trigger = find(container, "[data-slot=tooltip-trigger]");
    const send = (type: string, clientX: number): void => {
        trigger.dispatchEvent(new PointerEvent(type, { clientX, clientY: 5, bubbles: true }));
    };
    const isShown = (): boolean =>
        container.querySelector("[role=tooltip]")?.hasAttribute("data-popover-open") === true;
    send("pointerdown", 5);
    send("pointerup", 5);
    send("pointerleave", 5);

    // uncover it under the resting pointer, then come back from elsewhere
    send("pointerenter", 5);
    await wait(20);
    const resting = isShown();
    send("pointerleave", 5);
    send("pointerenter", 9);
    await wait(20);

    expect([resting, isShown()]).toEqual([false, true]);
});

test("chain grouped tooltips", async () => {
    stubPopovers();
    const { container } = render(() => (
        <TooltipProvider delay={20} timeout={200}>
            <Tooltip>
                <TooltipTrigger>Archive</TooltipTrigger>
                <TooltipContent>Archive note</TooltipContent>
            </Tooltip>
            <Tooltip>
                <TooltipTrigger>Pin</TooltipTrigger>
                <TooltipContent>Pin note</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    ));
    const [archive, pin] = [...container.querySelectorAll("[data-slot=tooltip-trigger]")];
    if (archive === undefined || pin === undefined) {
        throw new TypeError("the triggers did not render");
    }
    const shown = () => container.querySelector("[role=tooltip][data-popover-open]");
    fire(archive, "pointerenter");
    await wait(40);
    const first = [shown()?.textContent, shown()?.hasAttribute("data-instant")];
    fire(archive, "pointerleave");
    await wait(120);
    fire(pin, "pointerenter");
    await wait(0);
    flush();

    // the second shows at once and without motion, the first having shown after its delay
    expect([first, [shown()?.textContent, shown()?.hasAttribute("data-instant")]]).toEqual([
        ["Archive note", false],
        ["Pin note", true],
    ]);
});

test("mark the trigger hovered", () => {
    stubPopovers();
    const { container } = render(() => (
        <Tooltip>
            <TooltipTrigger>A</TooltipTrigger>
            <TooltipContent>Archive note</TooltipContent>
        </Tooltip>
    ));
    const trigger = find(container, "[data-slot=tooltip-trigger]");
    const pointer = (type: string) => {
        trigger.dispatchEvent(new PointerEvent(type, { pointerType: "mouse" }));
        flush();

        return trigger.hasAttribute("data-hovered");
    };

    expect([pointer("pointerenter"), pointer("pointerleave")]).toEqual([true, false]);
});

test("set the gap", () => {
    stubPopovers();
    render(() => (
        <Tooltip defaultOpen>
            <TooltipTrigger>Archive</TooltipTrigger>
            <TooltipContent sideOffset={8}>Archive note</TooltipContent>
        </Tooltip>
    ));

    expect(find(document.body, "[data-slot=tooltip-content]").getAttribute("style")).toBe(
        "--x-marginBlock: 8px;",
    );
});

test("render content only while shown", async () => {
    stubPopovers();
    const { container } = render(() => (
        <Tooltip>
            <TooltipTrigger>Archive</TooltipTrigger>
            <TooltipContent>Archive note</TooltipContent>
        </Tooltip>
    ));
    const trigger = find(container, "[data-slot=tooltip-trigger]");
    const content = () => container.querySelector("[role=tooltip]")?.textContent;
    const before = [content(), trigger.getAttribute("aria-describedby")];
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    trigger.focus();
    flush();
    const open = content();
    trigger.blur();
    flush();
    await wait(0);
    flush();

    // none before it opens, the content and its description while open, none once it left
    expect([before, open, content()]).toEqual([[undefined, null], "Archive note", undefined]);
});

test("show under a finger resting on an icon button", async () => {
    // press an icon button, then a text button
    stubPopovers();
    const { container } = render(() => (
        <>
            <Tooltip>
                <TooltipTrigger aria-label="Archive">A</TooltipTrigger>
                <TooltipContent>Archive note</TooltipContent>
            </Tooltip>
            <Tooltip>
                <TooltipTrigger>Delete</TooltipTrigger>
                <TooltipContent>Delete note</TooltipContent>
            </Tooltip>
        </>
    ));
    const triggers = [...container.querySelectorAll("[data-slot=tooltip-trigger]")];
    const shown: (string | null)[][] = [];
    for (const [index, trigger] of triggers.entries()) {
        const touch = { bubbles: true, pointerType: "touch", pointerId: index + 1, width: 20 };
        trigger.dispatchEvent(new PointerEvent("pointerdown", { ...touch, height: 20 }));
        await wait(520);
        trigger.dispatchEvent(new PointerEvent("pointerup", { ...touch, height: 20 }));
        const tooltips = [...container.querySelectorAll("[role=tooltip][data-popover-open]")];
        shown.push(tooltips.map((tooltip) => tooltip.textContent));
    }

    // expect a tooltip on the icon button only, which the next press hides
    expect(shown).toEqual([["Archive note"], []]);
});
