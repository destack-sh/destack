import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from "./index.ts";
import { markup, render } from "@destack/view/test";

test("render a native select", () => {
    const { container } = render(() => (
        <Select name="sort" aria-label="Sort by">
            <SelectTrigger>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectGroup>
                    <SelectLabel>Date</SelectLabel>
                    <SelectItem value="created">Created</SelectItem>
                    <SelectItem value="updated">Updated</SelectItem>
                </SelectGroup>
                <SelectSeparator />
                <SelectItem value="title">Title</SelectItem>
            </SelectContent>
        </Select>
    ));
    expect(markup(container)).toBe(
        '<select data-slot="select" name="sort" aria-label="Sort by">' +
            '<button data-slot="select-trigger"><selectedcontent data-slot="select-value"></selectedcontent></button>' +
            '<optgroup data-slot="select-group"><legend data-slot="select-label">Date</legend>' +
            '<option data-slot="select-item" value="created">Created</option>' +
            '<option data-slot="select-item" value="updated">Updated</option></optgroup>' +
            '<hr data-slot="select-separator">' +
            '<option data-slot="select-item" value="title">Title</option></select>',
    );
    expect(container.querySelector("select")?.value).toBe("created");
});

/** List the values of a container's chosen options. */
function chosen(container: Element): string[] {
    const select = container.querySelector("select");

    return [...(select?.options ?? [])]
        .filter((option) => option.selected)
        .map((option) => option.value);
}

/** Choose options of a container's select as the person does. */
function pick(container: Element, values: readonly string[]): void {
    const select = container.querySelector("select");
    for (const option of select?.options ?? []) {
        option.selected = values.includes(option.value);
    }
    select?.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
}

test("show a placeholder", () => {
    const changes: (string | undefined)[] = [];
    const { container } = render(() => (
        <Select
            aria-label="Sort by"
            placeholder="Sort by…"
            onValueChange={(value) => changes.push(value)}
        >
            <SelectItem value="created">Created</SelectItem>
            <SelectItem value="title">Title</SelectItem>
        </Select>
    ));
    flush();
    const before = chosen(container);
    pick(container, ["title"]);
    expect([before, chosen(container), changes]).toEqual([[""], ["title"], ["title"]]);
});

test("report the highlighted option", () => {
    // follow the highlight of a select
    const shown: (string | undefined)[] = [];
    const { container } = render(() => (
        <Select aria-label="Sort by" onHighlightChange={(value) => void shown.push(value)}>
            <SelectContent>
                <SelectItem value="created">Created</SelectItem>
                <SelectItem value="title">Title</SelectItem>
            </SelectContent>
        </Select>
    ));
    const [created, title] = container.querySelectorAll("option");

    // point at one option and focus the other
    created?.dispatchEvent(new PointerEvent("pointerenter"));
    created?.dispatchEvent(new PointerEvent("pointerleave"));
    title?.dispatchEvent(new FocusEvent("focus"));
    title?.dispatchEvent(new FocusEvent("blur"));

    expect(shown).toEqual(["created", undefined, "title", undefined]);
});

test("choose several options", () => {
    const changes: (readonly string[])[] = [];
    const { container } = render(() => (
        <Select
            aria-label="Tags"
            multiple
            defaultValue={["travel"]}
            onValueChange={(value) => changes.push(value)}
        >
            <SelectItem value="travel">Travel</SelectItem>
            <SelectItem value="food">Food</SelectItem>
            <SelectItem value="family">Family</SelectItem>
        </Select>
    ));
    flush();
    const before = chosen(container);
    pick(container, ["travel", "family"]);
    expect([before, changes, container.querySelector("select")?.multiple]).toEqual([
        ["travel"],
        [["travel", "family"]],
        true,
    ]);
});

test("control a select", () => {
    const { container } = render(() => (
        <Select aria-label="Sort by" value="created">
            <SelectItem value="created">Created</SelectItem>
            <SelectItem value="title">Title</SelectItem>
        </Select>
    ));
    flush();
    pick(container, ["title"]);
    expect(chosen(container)).toEqual(["created"]);
});

test("focus when autofocused once mounted", () => {
    const { container } = render(() => (
        <Select autofocus aria-label="Sort by">
            <SelectContent>
                <SelectItem value="created">Created</SelectItem>
            </SelectContent>
        </Select>
    ));
    flush();

    expect(document.activeElement === container.querySelector("select")).toBe(true);
});
