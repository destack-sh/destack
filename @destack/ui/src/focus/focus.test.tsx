import { expect, onTestFinished, test } from "@destack/test";
import type { Direction } from "@destack/locale";
import { createEffect, createSignal, flush, onCleanup } from "@destack/view";
import { createPageRoot, render } from "@destack/view/test";
import { Collection, type CollectionSection } from "../collection/index.ts";
import { Focus, isTypeaheadKey, type KeyboardDelegate, tabbablesIn } from "./focus.ts";
import { GridDelegate, gridMoveOf } from "./grid.ts";
import { ListDelegate, type Orientation } from "./list.ts";

/** A button of a test toolbar. */
interface Tool {
    /** The tool's name, its key and text. */
    readonly name: string;
    /** Whether the tool is unavailable. */
    readonly isDisabled?: boolean;
}

/** The tools of a test toolbar, the third and fourth unavailable. */
const TOOLS: readonly Tool[] = [
    { name: "Bold" },
    { name: "Italic" },
    { name: "Strike", isDisabled: true },
    { name: "Code", isDisabled: true },
    { name: "Link" },
];

/** The sections of a test grid: five letters and four digits, laid out three to a row. */
const CELLS: readonly CollectionSection<string>[] = [
    { key: "letters", label: "Letters", items: ["a", "b", "c", "d", "e"] },
    { key: "digits", label: "Digits", items: ["1", "2", "3", "4"] },
    { key: "none", label: "None", items: [] },
];

/** Run a function inside a reactive root disposed after the test. */
function rooted<Value>(run: () => Value): Value {
    return createPageRoot((dispose) => {
        onTestFinished(dispose);

        return run();
    });
}

/** Make a cancelable key press with modifiers. */
function key(name: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
    return new KeyboardEvent("keydown", { key: name, cancelable: true, ...modifiers });
}

/** Create a focus over the test toolbar in a list layout. */
function createToolbar(
    orientation: Orientation,
    options: { readonly isLooping?: boolean; readonly isTypeahead?: boolean } = {},
): Focus<string> {
    return rooted(() => {
        const tools = new Collection<Tool>({
            sections: () => [{ key: "tools", items: TOOLS }],
            key: (tool) => tool.name,
            text: (tool) => tool.name,
            isDisabled: (tool) => tool.isDisabled === true,
        });
        const delegate = new ListDelegate(tools, {
            orientation,
            isLooping: options.isLooping ?? true,
            isTypeahead: options.isTypeahead ?? false,
        });

        return new Focus({ delegate, mode: "roving" });
    });
}

/** Press keys in turn, reading the key each lands the focus on and whether the press was taken. */
function walk<Key>(
    focus: Focus<Key>,
    keys: readonly (string | readonly [string, KeyboardEventInit])[],
    direction: Direction,
): (readonly [string, Key | undefined, boolean])[] {
    return keys.map((entry) => {
        const [name, modifiers] = typeof entry === "string" ? [entry, {}] : entry;
        const event = key(name, modifiers);
        focus.move(event, direction);
        flush();

        return [name, focus.active(), event.defaultPrevented] as const;
    });
}

test("move through a vertical list", () => {
    expect(
        walk(
            createToolbar("vertical"),
            ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "End", "Home", "ArrowRight", "a"],
            "ltr",
        ),
    ).toEqual([
        ["ArrowDown", "Italic", true],
        ["ArrowDown", "Link", true],
        ["ArrowDown", "Bold", true],
        ["ArrowUp", "Link", true],
        ["End", "Link", true],
        ["Home", "Bold", true],
        ["ArrowRight", "Bold", false],
        ["a", "Bold", false],
    ]);
});

test("move along a horizontal list", () => {
    expect([
        walk(createToolbar("horizontal"), ["ArrowRight", "ArrowLeft", "ArrowDown"], "ltr"),
        walk(createToolbar("horizontal"), ["ArrowLeft", "ArrowRight", "ArrowUp"], "rtl"),
    ]).toEqual([
        [
            ["ArrowRight", "Italic", true],
            ["ArrowLeft", "Bold", true],
            ["ArrowDown", "Bold", false],
        ],
        [
            ["ArrowLeft", "Italic", true],
            ["ArrowRight", "Bold", true],
            ["ArrowUp", "Bold", false],
        ],
    ]);
});

test("move both ways", () => {
    expect([
        walk(createToolbar("both"), ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"], "ltr"),
        walk(
            createToolbar("vertical", { isLooping: false }),
            ["ArrowUp", "End", "ArrowDown"],
            "ltr",
        ),
    ]).toEqual([
        [
            ["ArrowRight", "Italic", true],
            ["ArrowDown", "Link", true],
            ["ArrowLeft", "Italic", true],
            ["ArrowUp", "Bold", true],
        ],
        [
            ["ArrowUp", "Bold", false],
            ["End", "Link", true],
            ["ArrowDown", "Link", false],
        ],
    ]);
});

test("jump by typed letter", () => {
    expect(
        walk(
            createToolbar("vertical", { isTypeahead: true }),
            ["i", "l", "c", "b", "B", ["i", { ctrlKey: true }]],
            "ltr",
        ),
    ).toEqual([
        ["i", "Italic", true],
        ["l", "Link", true],
        ["c", "Link", false],
        ["b", "Bold", true],
        ["B", "Bold", true],
        ["i", "Bold", false],
    ]);
});

test("move nothing in an empty list", () => {
    const focus = rooted(() => {
        const empty = new Collection<Tool>({
            sections: () => [],
            key: (tool) => tool.name,
            text: (tool) => tool.name,
        });
        const delegate = new ListDelegate(empty, {
            orientation: "vertical",
            isLooping: true,
            isTypeahead: false,
        });

        return new Focus({ delegate, mode: "roving" });
    });
    const event = key("ArrowDown");

    expect([focus.move(event, "ltr"), focus.active(), event.defaultPrevented]).toEqual([
        undefined,
        undefined,
        false,
    ]);
});

test("start on the initial key", () => {
    // start on the initial key, then let an owner control the focus
    const [ownerKey, setOwnerKey] = createSignal<string | undefined>(undefined);
    const changes: string[] = [];
    const focus = rooted(() => {
        const tools = new Collection<Tool>({
            sections: () => [{ key: "tools", items: TOOLS }],
            key: (tool) => tool.name,
            text: (tool) => tool.name,
            isDisabled: (tool) => tool.isDisabled === true,
        });
        const delegate = new ListDelegate(tools, {
            orientation: "vertical",
            isLooping: true,
            isTypeahead: false,
        });

        return new Focus({
            delegate,
            mode: "virtual",
            initial: () => "Link",
            controlled: ownerKey,
            onChange: (next) => changes.push(next),
        });
    });
    const initial = focus.active();
    focus.focus("Italic");
    flush();
    const focused = focus.active();
    setOwnerKey("Bold");
    flush();
    focus.focus("Italic");
    flush();
    const controlled = focus.active();
    setOwnerKey(undefined);
    focus.reset();
    flush();
    const reset = focus.active();
    focus.focus("Strike");
    flush();

    // an unavailable key falls back to the first, and the owner hears of each change
    expect({
        initial,
        focused,
        controlled,
        reset,
        unavailable: focus.active(),
        changes,
        ids: [focus.descendant(), focus.id("Bold") === `${focus.prefix}-Bold`],
    }).toEqual({
        initial: "Link",
        focused: "Italic",
        controlled: "Bold",
        reset: "Link",
        unavailable: "Bold",
        changes: ["Italic", "Italic", "Strike"],
        ids: [`${focus.prefix}-Bold`, true],
    });
});

test("stay on the first key until a person moves", () => {
    // follow the names of a searched list
    const [names, setNames] = createSignal(["Quote"], { ownedWrite: true });
    const resets: string[] = [];
    const focus = rooted(() => {
        const list = new Collection<string>({
            sections: () => [{ key: "names", items: names() }],
            key: (name) => name,
            text: (name) => name,
            isDisabled: () => false,
        });
        const delegate = new ListDelegate(list, {
            orientation: "vertical",
            isLooping: false,
            isTypeahead: false,
        });

        return new Focus({ delegate, mode: "virtual", onReset: () => void resets.push("reset") });
    });
    const read = () => [focus.active(), focus.current()];
    const show = (next: string[]) => {
        setNames(next);
        flush();

        return read();
    };
    flush();

    // put a name first before and after the person focuses one, then start over
    const first = show(["Link", "Quote"]);
    focus.focus("Quote");
    flush();
    const moved = show(["Bold", "Link", "Quote"]);
    focus.reset();
    flush();
    const searched = read();

    expect({ first, moved, searched, later: show(["Italic", "Bold"]), resets }).toEqual({
        first: ["Link", "Link"],
        moved: ["Quote", "Quote"],
        searched: ["Bold", "Bold"],
        later: ["Italic", "Italic"],
        resets: ["reset"],
    });
});

test("move on from removed keys", () => {
    // focus the middle tool, then remove it, the one after it and the rest
    const [names, setNames] = createSignal(["Bold", "Italic", "Link", "Quote"], {
        ownedWrite: true,
    });
    const focus = rooted(() => {
        const tools = new Collection<string>({
            sections: () => [{ key: "tools", items: names() }],
            key: (name) => name,
            text: (name) => name,
        });

        return new Focus({
            delegate: new ListDelegate(tools, {
                orientation: "vertical",
                isLooping: false,
                isTypeahead: false,
            }),
            mode: "roving",
        });
    });
    focus.focus("Link");
    flush();
    const places = ["Link", "Quote", "Italic", "Bold"].map((removed) => {
        setNames((current) => current.filter((name) => name !== removed));
        flush();

        return focus.active();
    });

    expect(places).toEqual(["Quote", "Italic", "Bold", undefined]);
});

test("rerun only moved readers", () => {
    // follow how often each tool's reader runs while the focus moves twice
    const focus = createToolbar("vertical");
    const runs: Record<string, number> = {};
    rooted(() => {
        for (const tool of TOOLS) {
            runs[tool.name] = 0;
            createEffect(
                () => focus.isActive(tool.name),
                () => {
                    runs[tool.name] = (runs[tool.name] ?? 0) + 1;
                },
            );
        }
    });
    flush();
    walk(focus, ["ArrowDown", "ArrowDown"], "ltr");

    expect(runs).toEqual({ Bold: 2, Italic: 3, Strike: 1, Code: 1, Link: 2 });
});

test("focus the element", () => {
    // render a toolbar whose buttons bind to the focus
    const focus = createToolbar("horizontal");
    const { container } = render(() => (
        <div role="toolbar" onFocusOut={(event) => focus.focusOut(event)}>
            {TOOLS.map((tool) => {
                let element: HTMLButtonElement | undefined;
                focus.bind(
                    () => tool.name,
                    () => element,
                );

                return (
                    <button
                        ref={(button) => (element = button)}
                        onFocus={() => focus.enter(tool.name)}
                    >
                        {tool.name}
                    </button>
                );
            })}
        </div>
    ));
    const outside = render(() => <input />).container.querySelector("input");

    // a move outside the collection leaves the DOM focus, one inside moves it along
    focus.focus("Italic");
    flush();
    const isAway = document.activeElement === document.body;
    container.querySelector("button")?.focus();
    flush();
    walk(focus, ["ArrowRight"], "ltr");
    const moved = document.activeElement?.textContent;
    outside?.focus();
    flush();
    const left = focus.isFocused();
    focus.enter("Link");
    flush();

    expect({ isAway, moved, left, entered: document.activeElement?.textContent }).toEqual({
        isAway: true,
        moved: "Italic",
        left: false,
        entered: "Link",
    });
});

test("leave the focus as the collection closes in the same change", () => {
    // close the collection once Link is chosen, before the buttons take the focus
    const focus = createToolbar("horizontal");
    rooted(() =>
        createEffect(
            () => focus.active(),
            (active) => {
                if (active === "Link") {
                    focus.leave();
                }
            },
        ),
    );
    const { container } = render(() => (
        <div role="toolbar" onFocusOut={(event) => focus.focusOut(event)}>
            {TOOLS.map((tool) => {
                let element: HTMLButtonElement | undefined;
                focus.bind(
                    () => tool.name,
                    () => element,
                );

                return (
                    <button
                        ref={(button) => (element = button)}
                        onFocus={() => focus.enter(tool.name)}
                    >
                        {tool.name}
                    </button>
                );
            })}
        </div>
    ));

    // choose Link from Bold, which closes the collection
    container.querySelector("button")?.focus();
    flush();
    focus.focus("Link");
    flush();

    expect({
        focused: document.activeElement?.textContent,
        isFocused: focus.isFocused(),
    }).toEqual({ focused: "Bold", isFocused: false });
});

test("lay out sections as rows", () => {
    const grid = rooted(() => {
        const cells = new Collection<string>({
            sections: () => CELLS,
            key: (cell) => cell,
            text: (cell) => cell,
        });

        return new GridDelegate(cells, () => 3);
    });

    expect({ rows: grid.rows(), place: grid.place("4") }).toEqual({
        rows: [
            { kind: "heading", key: "letters", label: "Letters" },
            { kind: "cells", key: "letters-0", keys: ["a", "b", "c"] },
            { kind: "cells", key: "letters-3", keys: ["d", "e"] },
            { kind: "heading", key: "digits", label: "Digits" },
            { kind: "cells", key: "digits-0", keys: ["1", "2", "3"] },
            { kind: "cells", key: "digits-3", keys: ["4"] },
        ],
        place: { row: 5, column: 0 },
    });
});

/** Create a focus over the test grid, three cells to a row. */
function createGrid(): Focus<string> {
    return rooted(() => {
        const cells = new Collection<string>({
            sections: () => CELLS,
            key: (cell) => cell,
            text: (cell) => cell,
        });
        const delegate: KeyboardDelegate<string> = new GridDelegate(cells, () => 3);

        return new Focus({ delegate, mode: "virtual" });
    });
}

test("move through a grid", () => {
    expect(
        walk(
            createGrid(),
            [
                "ArrowLeft",
                "ArrowRight",
                "ArrowDown",
                "ArrowDown",
                "ArrowDown",
                "ArrowDown",
                "ArrowUp",
                "ArrowLeft",
                "Home",
                "End",
                ["End", { ctrlKey: true }],
                "ArrowRight",
                ["Home", { metaKey: true }],
                "ArrowUp",
                "PageDown",
                "PageUp",
                "Enter",
            ],
            "ltr",
        ),
    ).toEqual([
        ["ArrowLeft", "a", true],
        ["ArrowRight", "b", true],
        ["ArrowDown", "e", true],
        ["ArrowDown", "2", true],
        ["ArrowDown", "4", true],
        ["ArrowDown", "4", false],
        ["ArrowUp", "1", true],
        ["ArrowLeft", "e", true],
        ["Home", "d", true],
        ["End", "e", true],
        ["End", "4", true],
        ["ArrowRight", "4", true],
        ["Home", "a", true],
        ["ArrowUp", "a", false],
        ["PageDown", "a", false],
        ["PageUp", "a", false],
        ["Enter", "a", false],
    ]);
});

test("mirror grid rows", () => {
    expect(walk(createGrid(), ["ArrowLeft", "ArrowLeft", "ArrowRight"], "rtl")).toEqual([
        ["ArrowLeft", "b", true],
        ["ArrowLeft", "c", true],
        ["ArrowRight", "b", true],
    ]);
});

test("read grid moves", () => {
    // read each key in both directions
    const keys: readonly (readonly [string, KeyboardEventInit])[] = [
        ["ArrowRight", {}],
        ["ArrowLeft", {}],
        ["ArrowDown", {}],
        ["ArrowUp", {}],
        ["PageDown", {}],
        ["PageUp", {}],
        ["Home", {}],
        ["End", {}],
        ["Home", { ctrlKey: true }],
        ["End", { metaKey: true }],
        ["ArrowUp", { metaKey: true, shiftKey: true }],
        ["Enter", {}],
    ];
    const moves = (direction: Direction) =>
        keys.map(([name, modifiers]) => gridMoveOf(key(name, modifiers), direction));

    expect({ ltr: moves("ltr"), rtl: moves("rtl") }).toEqual({
        ltr: [
            "next",
            "previous",
            "down",
            "up",
            "pageDown",
            "pageUp",
            "rowStart",
            "rowEnd",
            "gridStart",
            "gridEnd",
            undefined,
            undefined,
        ],
        rtl: [
            "previous",
            "next",
            "down",
            "up",
            "pageDown",
            "pageUp",
            "rowStart",
            "rowEnd",
            "gridStart",
            "gridEnd",
            undefined,
            undefined,
        ],
    });
});

test("take printable keys for typeahead", () => {
    expect([
        isTypeaheadKey(key("a")),
        isTypeaheadKey(key("Z")),
        isTypeaheadKey(key("7")),
        isTypeaheadKey(key(" ")),
        isTypeaheadKey(key("Enter")),
        isTypeaheadKey(key("a", { ctrlKey: true })),
        isTypeaheadKey(key("a", { metaKey: true })),
        isTypeaheadKey(key("a", { altKey: true })),
    ]).toEqual([true, true, true, false, false, false, false, false]);
});

test("list a text editor among the tab stops", () => {
    // put a button, an editable text and a dropped editable text in a root
    const root = document.createElement("div");
    root.innerHTML = [
        "<button>Before</button>",
        '<div contenteditable="true">Text</div>',
        '<div contenteditable="false">Read</div>',
    ].join("");
    document.body.append(root);
    const stops = tabbablesIn(root).map((element) => element.textContent);
    root.remove();

    expect(stops).toEqual(["Before", "Text"]);
});

test("move the focus while a component unmounts", () => {
    // return the focus to an item as a dialog does that unmounts
    const focus = createToolbar("horizontal");
    createPageRoot((dispose) => {
        onCleanup(() => focus.enter("Italic"));
        dispose();
    });
    flush();
    expect([focus.current(), focus.isFocused()]).toEqual(["Italic", true]);
});
