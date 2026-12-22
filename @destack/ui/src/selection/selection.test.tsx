import { expect, onTestFinished, test } from "@destack/test";
import { createEffect, createRoot, createSignal, flush } from "@destack/view";
import { Collection } from "../collection/index.ts";
import { Selection, type SelectionProperties, valuesOf } from "./selection.ts";

/** Create a selection disposed after the test. */
function createSelection(properties: SelectionProperties): Selection {
    return createRoot((dispose) => {
        onTestFinished(dispose);

        return new Selection(properties);
    });
}

test("store a single selection", () => {
    // start with one value, replace it and clear it
    const reported: (string | undefined)[] = [];
    const selection = createSelection({
        defaultValue: "title",
        onValueChange: (value) => reported.push(value),
    });
    const lists = [selection.values()];
    selection.replace(["date"]);
    flush();
    lists.push(selection.values());
    selection.replace([]);
    flush();
    lists.push(selection.values());

    expect({ lists, reported }).toEqual({
        lists: [["title"], ["date"], []],
        reported: ["date", undefined],
    });
});

test("store a multiple selection", () => {
    const reported: (readonly string[])[] = [];
    const selection = createSelection({
        multiple: true,
        defaultValue: ["bold"],
        onValueChange: (value) => reported.push(value),
    });
    selection.replace(["bold", "italic"]);
    flush();

    expect({ values: selection.values(), reported }).toEqual({
        values: ["bold", "italic"],
        reported: [["bold", "italic"]],
    });
});

test("control a selection", () => {
    // ask for a value while the owner has none, then let the owner select it
    const [owned, setOwned] = createSignal<string | undefined>(undefined);
    const reported: (string | undefined)[] = [];
    const selection = createSelection({
        get value() {
            return owned();
        },
        onValueChange: (value) => reported.push(value),
    });
    selection.replace(["date"]);
    flush();
    const before = selection.values();
    setOwned("date");
    flush();

    expect({ before, followed: selection.values(), reported }).toEqual({
        before: [],
        followed: ["date"],
        reported: ["date"],
    });
});

test("toggle and add values", () => {
    // toggle and select in turn, reading the values after each
    const single = createSelection({ defaultValue: "title" });
    const multiple = createSelection({ multiple: true, defaultValue: ["bold"] });
    const steps: (readonly string[])[] = [];
    for (const step of [
        () => single.toggle("date"),
        () => single.toggle("date"),
        () => single.add("title"),
        () => single.add("title"),
        () => multiple.toggle("italic"),
        () => multiple.toggle("bold"),
        () => multiple.add("italic"),
    ]) {
        step();
        flush();
        steps.push([...single.values(), "|", ...multiple.values()]);
    }

    expect(steps).toEqual([
        ["date", "|", "bold"],
        ["|", "bold"],
        ["title", "|", "bold"],
        ["title", "|", "bold"],
        ["title", "|", "bold", "italic"],
        ["title", "|", "italic"],
        ["title", "|", "italic"],
    ]);
});

test("rerun only changed readers", () => {
    // follow how often each value's reader runs while the selection changes
    const selection = createSelection({ multiple: true, defaultValue: ["bold"] });
    const runs: Record<string, number> = { bold: 0, italic: 0, code: 0 };
    createRoot((dispose) => {
        onTestFinished(dispose);
        for (const value of Object.keys(runs)) {
            createEffect(
                () => selection.isSelected(value),
                () => {
                    runs[value] = (runs[value] ?? 0) + 1;
                },
            );
        }
    });
    flush();
    selection.toggle("italic");
    flush();

    expect({
        runs,
        selected: [selection.isSelected("bold"), selection.isSelected("code")],
    }).toEqual({ runs: { bold: 1, italic: 2, code: 1 }, selected: [true, false] });
});

test("select by press", () => {
    // lay out six files, the fourth unavailable, and press through them
    const files = ["a", "b", "c", "d", "e", "f"];
    const collection = createRoot((dispose) => {
        onTestFinished(dispose);

        return new Collection<string>({
            sections: () => [{ key: "files", items: files }],
            key: (file) => file,
            text: (file) => file,
            isDisabled: (file) => file === "d",
        });
    });
    const selection = createSelection({ multiple: true, behavior: "replace" });
    const plain = { shiftKey: false, metaKey: false, ctrlKey: false };
    const shift = { ...plain, shiftKey: true };
    const command = { ...plain, metaKey: true };
    const steps: (readonly string[])[] = [];
    for (const step of [
        () => selection.select("b", plain, collection),
        () => selection.select("e", shift, collection),
        () => selection.select("c", shift, collection),
        () => selection.select("f", command, collection),
        () => selection.select("a", plain, collection),
        () => selection.selectAll(collection),
        () => selection.clear(),
    ]) {
        step();
        flush();
        steps.push(selection.values());
    }

    // shift ranges skip the unavailable file and replace the last range from the same anchor
    expect(steps).toEqual([
        ["b"],
        ["b", "c", "e"],
        ["b", "c"],
        ["b", "c", "f"],
        ["a"],
        ["a", "b", "c", "e", "f"],
        [],
    ]);
});

test("read as a list", () => {
    expect([valuesOf(undefined), valuesOf("title"), valuesOf(["bold", "italic"])]).toEqual([
        [],
        ["title"],
        ["bold", "italic"],
    ]);
});

test("restart a dropped range", () => {
    // press b, let the owner clear the selection, then extend to d with shift
    const [value, setValue] = createSignal<readonly string[]>([]);
    const collection = createRoot((dispose) => {
        onTestFinished(dispose);

        return new Collection({
            sections: () => [{ key: "letters", items: ["a", "b", "c", "d"] }],
            key: (letter) => letter,
            text: (letter) => letter,
        });
    });
    const selection = createSelection({
        multiple: true,
        behavior: "replace",
        get value() {
            return value();
        },
        onValueChange: setValue,
    });
    const modifiers = { shiftKey: false, metaKey: false, ctrlKey: false };
    selection.select("b", modifiers, collection);
    flush();
    const anchored = selection.anchor();
    setValue([]);
    flush();
    const dropped = selection.anchor();
    selection.select("d", { ...modifiers, shiftKey: true }, collection);
    flush();

    expect({ anchored, dropped, values: selection.values() }).toEqual({
        anchored: "b",
        dropped: undefined,
        values: ["d"],
    });
});

test("extend by a step", () => {
    // step from b to c with nothing selected, then on to d, then back to c
    const collection = createRoot((dispose) => {
        onTestFinished(dispose);

        return new Collection({
            sections: () => [{ key: "letters", items: ["a", "b", "c", "d"] }],
            key: (letter) => letter,
            text: (letter) => letter,
        });
    });
    const selection = createSelection({ multiple: true, behavior: "replace" });
    const steps: (readonly string[])[] = [];
    for (const [from, to] of [
        ["b", "c"],
        ["c", "d"],
        ["d", "c"],
    ] as const) {
        selection.extendFrom(from, to, collection);
        flush();
        steps.push(selection.values());
    }

    expect(steps).toEqual([
        ["b", "c"],
        ["b", "c", "d"],
        ["b", "c"],
    ]);
});

test("keep one value selected", () => {
    // press the one selected value of a single selection, then clear it, and drop both of a multiple one
    const given: string[] = [];
    const single = createSelection({
        defaultValue: "week",
        disallowEmptySelection: true,
        onValueChange: (value) => given.push(value),
    });
    const multiple = createSelection({
        multiple: true,
        defaultValue: ["bold", "italic"],
        disallowEmptySelection: true,
    });
    single.toggle("week");
    single.clear();
    multiple.toggle("bold");
    flush();
    multiple.toggle("italic");
    flush();

    expect({ single: single.values(), given, multiple: multiple.values() }).toEqual({
        single: ["week"],
        given: [],
        multiple: ["italic"],
    });
});

test("target the selection", () => {
    // select the first and last of three
    const selection = createSelection({ multiple: true, defaultValue: ["c", "a"] });
    const collection = createRoot((dispose) => {
        onTestFinished(dispose);

        return new Collection({
            sections: () => [{ key: "letters", items: ["a", "b", "c"] }],
            key: (letter) => letter,
            text: (letter) => letter,
        });
    });

    // take it for a drag of an item in it, and an item outside alone
    expect({
        selected: selection.targets("c", collection),
        other: selection.targets("b", collection),
    }).toEqual({ selected: ["a", "c"], other: ["b"] });

    // act on it from an unselected item, on the item alone from its button or without a selection
    const element = document.createElement("div");
    const button = document.createElement("button");
    element.append(button);
    const item = { value: "b", element };
    const from = (target: Element | null) => selection.targetsAt(target, item, collection);
    const before = { item: from(element), button: from(button) };
    const root = document.createElement("div");
    root.append(element);
    selection.dropOutside(() => "b")(root);
    const open = (pointerType: string) => {
        element.dispatchEvent(new PointerEvent("contextmenu", { bubbles: true, pointerType }));
        flush();

        return from(element);
    };
    const key = open("");
    const after = open("mouse");
    expect({ ...before, key, dropped: selection.values(), after }).toEqual({
        item: ["a", "c"],
        button: ["b"],
        key: ["a", "c"],
        dropped: [],
        after: ["b"],
    });
});
