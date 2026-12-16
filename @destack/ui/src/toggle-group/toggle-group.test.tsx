import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { ToggleGroup, ToggleGroupItem } from "./index.ts";
import { markup, render, stubPopovers } from "@destack/view/test";

test("keep one item on", () => {
    const changes: (string | undefined)[] = [];
    const { container } = render(() => (
        <ToggleGroup
            defaultValue="left"
            aria-label="Alignment"
            onValueChange={(value) => changes.push(value)}
        >
            <ToggleGroupItem value="left">Left</ToggleGroupItem>
            <ToggleGroupItem value="center">Center</ToggleGroupItem>
        </ToggleGroup>
    ));
    container.querySelectorAll("button")[1]?.click();
    flush();

    // the clicked item replaces the pressed one, and the pressed one has the tab stop
    expect(markup(container)).toBe(
        '<div data-slot="toggle-group" role="radiogroup" aria-orientation="horizontal" aria-label="Alignment">' +
            '<button data-slot="toggle-group-item" type="button" role="radio" aria-checked="false" data-value="left" tabindex="-1">Left</button>' +
            '<button data-slot="toggle-group-item" type="button" role="radio" aria-checked="true" data-value="center" tabindex="0" data-pressed="">Center</button></div>',
    );
    expect(changes).toEqual(["center"]);
});

test("report none and follow control", () => {
    const changes: (string | undefined)[] = [];
    const { container } = render(() => (
        <>
            <ToggleGroup
                defaultValue="left"
                aria-label="Alignment"
                onValueChange={(value) => changes.push(value)}
            >
                <ToggleGroupItem value="left">Left</ToggleGroupItem>
            </ToggleGroup>
            <ToggleGroup value={undefined} aria-label="Fixed">
                <ToggleGroupItem value="right">Right</ToggleGroupItem>
            </ToggleGroup>
        </>
    ));
    const [first, second] = container.querySelectorAll("button");
    first?.click();
    second?.click();
    flush();

    // the uncontrolled group reports none, and the controlled one stays as its value says
    expect(changes).toEqual([undefined]);
    expect([first?.getAttribute("aria-checked"), second?.getAttribute("aria-checked")]).toEqual([
        "false",
        "false",
    ]);
});

test("press several items", () => {
    const { container } = render(() => (
        <ToggleGroup multiple aria-label="Style">
            <ToggleGroupItem value="bold">B</ToggleGroupItem>
            <ToggleGroupItem value="italic">I</ToggleGroupItem>
        </ToggleGroup>
    ));
    for (const button of container.querySelectorAll("button")) {
        button.click();
        flush();
    }
    expect(
        [...container.querySelectorAll("button")].map((button) =>
            button.getAttribute("aria-pressed"),
        ),
    ).toEqual(["true", "true"]);
});

test("disable a group", () => {
    const changes: (string | undefined)[] = [];
    const { container } = render(() => (
        <ToggleGroup disabled aria-label="Alignment" onValueChange={(value) => changes.push(value)}>
            <ToggleGroupItem value="left">Left</ToggleGroupItem>
            <ToggleGroupItem value="center">Center</ToggleGroupItem>
        </ToggleGroup>
    ));
    container.querySelectorAll("button")[1]?.click();
    flush();

    // a click turns nothing on, and the group and both items say they are unavailable
    expect(changes).toEqual([]);
    const group = container.querySelector("[data-slot=toggle-group]");
    expect([group?.getAttribute("aria-disabled"), group?.getAttribute("data-disabled")]).toEqual([
        "true",
        "",
    ]);
    expect([...container.querySelectorAll("button")].map((item) => item.disabled)).toEqual([
        true,
        true,
    ]);
});

test("hint icon-only items", () => {
    stubPopovers();
    const { container } = render(() => (
        <ToggleGroup aria-label="Alignment">
            <ToggleGroupItem value="left" isIconOnly aria-label="Left">
                L
            </ToggleGroupItem>
            <ToggleGroupItem value="center">Center</ToggleGroupItem>
        </ToggleGroup>
    ));

    // focus each item, reading the tooltip it shows
    const hints = [...container.querySelectorAll<HTMLElement>("button")].map((item) => {
        item.focus();
        flush();
        const hint = document.querySelector("[role=tooltip][data-popover-open]")?.textContent;
        item.blur();
        flush();

        return hint;
    });

    expect(hints).toEqual(["Left", undefined]);
});

test("preview the value pointed at or focused until the person leaves", () => {
    const previews: (string | undefined)[] = [];
    const { container } = render(() => (
        <>
            <ToggleGroup
                defaultValue="left"
                aria-label="Alignment"
                onHighlightChange={(value) => previews.push(value)}
            >
                <ToggleGroupItem value="left">Left</ToggleGroupItem>
                <ToggleGroupItem value="center">Center</ToggleGroupItem>
            </ToggleGroup>
            <button type="button">Outside</button>
        </>
    ));
    const [group] = container.querySelectorAll("[data-slot=toggle-group]");
    const [left, center, outside] = container.querySelectorAll("button");

    // point at the second item and away, then focus the first and leave the group
    center?.dispatchEvent(new Event("pointerenter"));
    group?.dispatchEvent(new Event("pointerleave"));
    left?.focus();
    outside?.focus();
    flush();

    // preview each value, and end each preview once the person leaves
    expect(previews).toEqual(["center", undefined, "left", undefined]);
});
