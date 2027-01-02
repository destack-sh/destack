import { expect, test } from "@destack/test";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./index.ts";
import { render, stubPopovers, wait } from "@destack/view/test";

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

test("keep open over the card", async () => {
    stubPopovers();
    const { container } = render(() => (
        <HoverCard delay={10} closeDelay={20}>
            <HoverCardTrigger href="/people/ada">@ada</HoverCardTrigger>
            <HoverCardContent>Ada Lovelace, mathematician</HoverCardContent>
        </HoverCard>
    ));
    const link = find(container, "a");
    const card = find(container, "[data-slot=hover-card-content]");
    fire(link, "pointerenter");
    await wait(30);
    const opened = card.getAttribute("data-popover-open");
    fire(link, "pointerleave");
    fire(card, "pointerenter");
    await wait(40);
    const isOnCard = card.hasAttribute("data-popover-open");
    fire(card, "pointerleave");
    await wait(40);

    // the card anchors to the link, stays while hovered and closes after the pointer leaves it
    expect([opened, isOnCard, card.hasAttribute("data-popover-open")]).toEqual([
        "hover-card-trigger",
        true,
        false,
    ]);
});

test("render a link only with an href", () => {
    const { container } = render(() => (
        <>
            <HoverCard>
                <HoverCardTrigger href="/people/ada">@ada</HoverCardTrigger>
                <HoverCardContent>Ada Lovelace</HoverCardContent>
            </HoverCard>
            <HoverCard>
                <HoverCardTrigger>Ada</HoverCardTrigger>
                <HoverCardContent>Ada Lovelace</HoverCardContent>
            </HoverCard>
        </>
    ));
    const triggers = [...container.querySelectorAll("[data-slot=hover-card-trigger]")];

    // expect a link with an href and a span without, which the keyboard focuses too
    expect(triggers.map((each) => [each.tagName, each.getAttribute("tabindex")])).toEqual([
        ["A", null],
        ["SPAN", "0"],
    ]);
});
