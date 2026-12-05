import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { markup, render } from "@destack/view/test";
import { layOutElements } from "../virtualizer/test/layout.ts";
import { ScrollArea, ScrollAreaRoot, ScrollAreaScrollbar, ScrollAreaViewport } from "./index.ts";

test("scroll along its axes", () => {
    const { container } = render(() => (
        <>
            <ScrollArea aria-label="Tags">travel</ScrollArea>
            <ScrollArea orientation="horizontal" />
            <ScrollArea orientation="both" />
        </>
    ));

    // keyboard users reach the region to scroll it, and each orientation scrolls differently
    expect(markup(render(() => <ScrollArea aria-label="Tags">travel</ScrollArea>).container)).toBe(
        '<div data-slot="scroll-area" data-orientation="vertical">' +
            '<div data-slot="scroll-area-viewport" tabindex="0" aria-label="Tags">travel</div>' +
            '<div data-slot="scroll-area-scrollbar" aria-hidden="true" tabindex="-1" data-orientation="vertical" hidden=""><div data-slot="scroll-area-thumb" style="top: 0px;"></div></div></div>',
    );
    const viewports = [...container.querySelectorAll("[data-slot=scroll-area-viewport]")];
    expect(new Set(viewports.map((viewport) => viewport.className)).size).toBe(3);
});

test("size the thumb", () => {
    layOutElements({ client: 100, scroll: 400 });
    const { container } = render(() => <ScrollArea>long</ScrollArea>);
    flush();
    const bar = container.querySelector<HTMLElement>("[data-slot=scroll-area-scrollbar]");

    expect({
        hidden: bar?.hidden,
        length: container.querySelector<HTMLElement>("[data-slot=scroll-area-thumb]")?.style.height,
        sides: container
            .querySelector("[data-slot=scroll-area-viewport]")
            ?.getAttribute("data-scrollable"),
    }).toEqual({ hidden: false, length: "25px", sides: "bottom right" });
});

test("compose an area without bars or with its own", () => {
    const { container } = render(() => (
        <>
            <ScrollAreaRoot orientation="vertical" fade={false}>
                <ScrollAreaViewport>one</ScrollAreaViewport>
            </ScrollAreaRoot>
            <ScrollAreaRoot orientation="vertical" fade={false}>
                <ScrollAreaViewport>two</ScrollAreaViewport>
                <ScrollAreaScrollbar>
                    <b>thumb</b>
                </ScrollAreaScrollbar>
            </ScrollAreaRoot>
        </>
    ));

    expect([
        container.querySelectorAll("[data-slot=scroll-area-scrollbar]").length,
        container.querySelector("[data-slot=scroll-area-scrollbar]")?.textContent,
    ]).toEqual([1, "thumb"]);
});
