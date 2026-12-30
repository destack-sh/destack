import { t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { createMemo, createSignal, flush, handle, Loading, omit, untrack } from "@destack/view";
import { markup, render } from "@destack/view/test";
import {
    AutocompleteContext,
    AutocompleteState,
    AutocompleteInput,
} from "../autocomplete/index.ts";
import type { CollectionSection } from "../collection/index.ts";
import {
    GridList,
    GridListState,
    GridListEmpty,
    GridListLoading,
    type GridListMove,
    GridListProvider,
    GridListViewport,
} from "./index.ts";
import { layOutElements, layOutItems } from "../virtualizer/test/layout.ts";

/** The digits of a test grid list, four of them. */
const DIGITS: readonly CollectionSection<string>[] = [
    { key: "digits", label: "Digits", items: ["1", "2", "3", "4"] },
];

/** The symbols a test search finds by name, eight in one section. */
const SYMBOLS: readonly (readonly [string, string])[] = [
    ["±", "plus-minus"],
    ["×", "multiplication"],
    ["÷", "division"],
    ["≠", "not equal"],
    ["≈", "almost equal"],
    ["∞", "infinity"],
    ["∑", "summation"],
    ["√", "square root"],
];

test("render rows without a viewport", () => {
    // render the digits three to a row and click the second
    const picked: string[] = [];
    const { container } = render(() => {
        const grid = new GridListState<string>({
            sections: () => DIGITS,
            key: (digit) => digit,
            text: (digit) => digit,
            columns: () => 3,
            onAction: (digit) => picked.push(digit),
        });

        return (
            <GridList
                state={grid}
                label={(digit) => `digit ${digit}`}
                groupHeader={(heading) => (
                    <div {...omit(heading, "label", "section", "isSticky", "xstyle")}>
                        {heading.label}
                    </div>
                )}
            >
                {(cell) => <div {...omit(cell, "item", "isActive", "isSelected")}>{cell.item}</div>}
            </GridList>
        );
    });
    flush();
    container.querySelectorAll<HTMLElement>("[role=gridcell]")[1]?.click();

    expect({ markup: markup(container), picked }).toEqual({
        markup:
            '<div data-slot="grid-list" id="id-1" role="grid" aria-rowcount="3" aria-colcount="3">' +
            '<div role="row" aria-rowindex="1" data-index="0">Digits</div>' +
            '<div data-slot="grid-list-row" role="row" aria-rowindex="2" data-index="1" data-anchor="1">' +
            '<div style="touch-action: pan-x pan-y pinch-zoom;" id="id-2-1" role="gridcell" data-item="1" aria-colindex="1" aria-label="digit 1" tabindex="0">1</div>' +
            '<div style="touch-action: pan-x pan-y pinch-zoom;" id="id-2-2" role="gridcell" data-item="2" aria-colindex="2" aria-label="digit 2" tabindex="-1">2</div>' +
            '<div style="touch-action: pan-x pan-y pinch-zoom;" id="id-2-3" role="gridcell" data-item="3" aria-colindex="3" aria-label="digit 3" tabindex="-1">3</div></div>' +
            '<div data-slot="grid-list-row" role="row" aria-rowindex="3" data-index="2" data-anchor="4">' +
            '<div style="touch-action: pan-x pan-y pinch-zoom;" id="id-2-4" role="gridcell" data-item="4" aria-colindex="1" aria-label="digit 4" tabindex="-1">4</div></div></div>',
        picked: ["2"],
    });
});

test("wait in a loading boundary, then tell it is empty", async () => {
    // render a list whose items arrive once released, empty
    const { promise: arriving, resolve: release } = Promise.withResolvers<readonly string[]>();
    const { container } = render(() => {
        const items = createMemo(async () => await arriving);
        const grid = new GridListState<string>({
            sections: () => [{ key: "digits", items: items() }],
            key: (digit) => digit,
            text: (digit) => digit,
            columns: () => 3,
        });

        return (
            <Loading fallback={<GridListLoading />}>
                <GridListProvider state={grid}>
                    <GridListEmpty>No digits</GridListEmpty>
                </GridListProvider>
            </Loading>
        );
    });
    const waiting = markup(container);
    release([]);
    await expect.poll(() => markup(container)).not.toBe(waiting);

    // hold the place with the spinner, then tell the list is empty
    expect([waiting, markup(container)]).toEqual([
        '<span data-slot="loading" aria-busy="true" style="display: contents;"><div data-slot="grid-list-loading"><div data-slot="loader" aria-busy="true"><span data-slot="spinner" role="status" aria-label="Loading"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="1em" height="1em" aria-hidden="true" data-slot="icon"></svg></span></div></div></span>',
        '<div data-slot="grid-list-empty">No digits</div>',
    ]);
});

test("tell a list empty only without rows, the headings of folded sections included", () => {
    // render a list of one folded section, then of none
    const [sections, setSections] = createSignal<CollectionSection<string>[]>([
        { key: "todo", label: "To do", items: [] },
    ]);
    const { container } = render(() => {
        const grid = new GridListState<string>({
            sections,
            key: (each) => each,
            text: (each) => each,
            hasEmptySections: true,
        });

        return (
            <GridListProvider state={grid}>
                <GridListEmpty>No tasks</GridListEmpty>
            </GridListProvider>
        );
    });
    const folded = markup(container);
    setSections([]);
    flush();

    // expect the note only once no heading is left
    expect([folded, markup(container)]).toEqual([
        "",
        '<div data-slot="grid-list-empty">No tasks</div>',
    ]);
});

test("refuse disabled cells", () => {
    // render the digits with the second disabled, and click the first two
    const picked: string[] = [];
    const { container } = render(() => {
        const grid = new GridListState<string>({
            sections: () => DIGITS,
            key: (digit) => digit,
            text: (digit) => digit,
            columns: () => 3,
            isDisabled: (digit) => digit === "2",
            onAction: (digit) => picked.push(digit),
        });

        return <GridList state={grid} label={(digit) => `digit ${digit}`} />;
    });
    flush();
    const cells = [...container.querySelectorAll<HTMLElement>("[role=gridcell]")];
    cells[0]?.click();
    cells[1]?.click();

    expect({
        disabled: cells.map((cell) => cell.getAttribute("aria-disabled")),
        marked: cells.map((cell) => cell.dataset["disabled"]),
        picked,
    }).toEqual({
        disabled: [null, "true", null, null],
        marked: [undefined, "", undefined, undefined],
        picked: ["1"],
    });
});

test("navigate from a search field", () => {
    // lay the symbols a search finds out three to a row
    const picked: string[] = [];
    const { container } = render(() => {
        const autocomplete = new AutocompleteState({});
        const grid = new GridListState<readonly [string, string]>({
            sections: () => [
                {
                    key: "math",
                    items: SYMBOLS.filter(([, name]) => name.includes(autocomplete.value())),
                },
            ],
            key: ([symbol]) => symbol,
            text: ([, name]) => name,
            columns: () => 3,
            autocomplete,
            onAction: ([, name]) => picked.push(name),
        });

        return (
            <AutocompleteContext value={autocomplete}>
                <AutocompleteInput aria-label="Symbol" />
                <GridList state={grid} aria-label="Symbols" label={([, name]) => name} />
                <output>{grid.active()?.[1]}</output>
            </AutocompleteContext>
        );
    });
    flush();
    const input = container.querySelector("input");
    const press = (key: string) => {
        input?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
        flush();
    };
    press("ArrowDown");
    press("ArrowRight");
    const active = container.querySelector("[role=gridcell][aria-selected=true]");
    const isDescribed = input?.getAttribute("aria-activedescendant") === active?.id;
    const shown = container.querySelector("output")?.textContent;
    press("Enter");

    expect({ picked, isDescribed, shown }).toEqual({
        picked: ["almost equal"],
        isDescribed: true,
        shown: "almost equal",
    });
});

test("fill the current cell", () => {
    const { container } = render(() => {
        const autocomplete = new AutocompleteState({});
        const grid = new GridListState<readonly [string, string]>({
            sections: () => [{ key: "math", items: SYMBOLS }],
            key: ([symbol]) => symbol,
            text: ([, name]) => name,
            autocomplete,
            onAction: () => undefined,
        });

        return (
            <AutocompleteContext value={autocomplete}>
                <AutocompleteInput aria-label="Symbol" />
                <GridList state={grid} aria-label="Symbols" label={([, name]) => name} />
            </AutocompleteContext>
        );
    });
    flush();
    const looks = [...container.querySelectorAll("[data-slot=grid-list-cell]")].map(
        (cell) => cell.className,
    );

    // the first cell alone is filled, the others look alike
    expect([new Set(looks.slice(1)).size, looks.slice(1).includes(looks[0] ?? "")]).toEqual([
        1,
        false,
    ]);
});

/** Press and release a key on the focused element. */
function pressKey(key: string, options: KeyboardEventInit = {}): void {
    for (const type of ["keydown", "keyup"]) {
        document.activeElement?.dispatchEvent(
            new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...options }),
        );
    }
    flush();
}

test("select cards by row", () => {
    // seven cards in rows of three that select several, opened ones collected
    const opened: string[] = [];
    const { container } = render(() => {
        const grid = new GridListState<string>({
            sections: () => [{ key: "cards", items: ["a", "b", "c", "d", "e", "f", "g"] }],
            key: (card) => card,
            text: (card) => card,
            columns: () => 3,
            selection: { multiple: true, behavior: "replace" },
            onAction: (card) => opened.push(card),
        });

        return <GridList state={grid} label={(card) => card} />;
    });
    flush();
    const cards = [...container.querySelectorAll<HTMLElement>("[role=gridcell]")];
    const selected = () =>
        cards
            .filter((card) => card.getAttribute("aria-selected") === "true")
            .map((card) => card.textContent);
    cards[0]?.focus();

    // step down a row and right, select it, extend down a row, then open the focused card
    const visits: (string | null | undefined)[] = [];
    for (const key of ["ArrowDown", "ArrowRight"]) {
        pressKey(key);
        visits.push(document.activeElement?.textContent);
    }
    pressKey(" ");
    pressKey("ArrowDown", { shiftKey: true });
    const extended = selected();
    pressKey("Enter");
    const grid = container.querySelector("[role=grid]");

    expect({
        visits,
        extended,
        opened,
        isMultiple: grid?.getAttribute("aria-multiselectable"),
    }).toEqual({
        visits: ["d", "e"],
        extended: ["e", "f", "g"],
        opened: ["g"],
        isMultiple: "true",
    });
});

/** Send a mouse's pointer event to a card. */
function point(card: HTMLElement | undefined, type: string, options: PointerEventInit = {}): void {
    card?.dispatchEvent(
        new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            pointerType: "mouse",
            width: 1,
            height: 1,
            ...options,
        }),
    );
}

test("select with modifiers", () => {
    // press the second card with command held, then the third plainly
    const opened: string[] = [];
    const { container } = render(() => {
        const grid = new GridListState<string>({
            sections: () => [{ key: "cards", items: ["a", "b", "c"] }],
            key: (card) => card,
            text: (card) => card,
            selection: { multiple: true, behavior: "replace" },
            onAction: (card) => opened.push(card),
        });

        return <GridList state={grid} label={(card) => card} />;
    });
    flush();
    const cards = [...container.querySelectorAll<HTMLElement>("[role=gridcell]")];
    for (const [card, options] of [
        [cards[1], { metaKey: true }],
        [cards[2], {}],
    ] as const) {
        point(card, "pointerdown", options);
        point(card, "pointerup", options);
        point(card, "click", options);
    }
    flush();

    expect({
        selected: cards.map((card) => card.getAttribute("aria-selected")),
        opened,
        columns: container.querySelector("[role=grid]")?.getAttribute("aria-colcount"),
    }).toEqual({ selected: ["false", "true", "false"], opened: ["c"], columns: "1" });
});

/** Draw letters in sections whose rows move, and record what happens to them. */
function drawLetters(
    order: "manual" | "sorted" = "manual",
    isAllowed?: (letter: string, section: string) => boolean,
) {
    const moves: GridListMove[] = [];
    const peeked: string[] = [];
    const [isEmpty, setEmpty] = createSignal(false);
    const peek = defineAction({
        name: "peek",
        title: t`Peek`,
        icon: "panel-right-open",
        keybinding: "space",
    });
    const { container } = render(() => {
        const grid = new GridListState<string>({
            sections: () => [
                { key: "first", label: "First", items: isEmpty() ? [] : ["a", "b", "c"] },
                { key: "none", label: "None", items: [] },
                { key: "last", label: "Last", items: ["d", "e"] },
            ],
            key: (letter) => letter,
            text: (letter) => letter,
            selection: { multiple: true, behavior: "replace" },
            hasEmptySections: true,
            order,
            onMove: (move) => void moves.push(move),
            isAllowed,
        });

        return (
            <div
                ref={handle(peek, {
                    isEnabled: (element) => grid.keyAt(element) !== undefined,
                    run: ({ element }) => void peeked.push(grid.keyAt(element) ?? "none"),
                })}
            >
                <GridList state={grid} label={(letter) => letter} />
            </div>
        );
    });
    flush();
    const focus = (letter: string) => {
        container.querySelector<HTMLElement>(`[data-item="${letter}"]`)?.focus();
        flush();
    };

    return { container, moves, peeked, setEmpty, focus };
}

test("skip remeasuring on insert", () => {
    // render three letters, one to a row, counting each row measured
    const [letters, setLetters] = createSignal(["a", "b", "c"], { ownedWrite: true });
    const measured: string[] = [];
    const viewport = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockReturnValue(DOMRect.fromRect({ width: 400, height: 400 }));
    const height = vi
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockImplementation(function (this: HTMLElement) {
            if (this.dataset["slot"] === "grid-list-row") {
                measured.push(this.textContent);
            }

            return 36;
        });
    onTestFinished(() => {
        viewport.mockRestore();
        height.mockRestore();
    });
    render(() => {
        const grid = new GridListState<string>({
            sections: () => [{ key: "letters", label: "Letters", items: letters() }],
            key: (letter) => letter,
            text: (letter) => letter,
        });

        return (
            <GridListProvider state={grid}>
                <GridListViewport>
                    <GridList state={grid} label={(letter) => letter}>
                        {(cell) => (
                            <div {...omit(cell, "item", "isActive", "isSelected")}>{cell.item}</div>
                        )}
                    </GridList>
                </GridListViewport>
            </GridListProvider>
        );
    });
    flush();
    measured.length = 0;

    // add a fourth letter, measuring its row alone as it mounts
    setLetters(["a", "b", "c", "d"]);
    flush();

    expect(measured).toEqual(["d"]);
});

test("draw the rows of the first place first", () => {
    // start at row 300 of 400 in a viewport with room for ten
    const height = 36;
    layOutElements({ client: 10 * height, scroll: 400 * height });
    layOutItems(() => height);
    const drawn = new Set<number>();
    render(() => {
        const grid = new GridListState<number>({
            sections: () => [{ key: "", items: Array.from({ length: 400 }, (_, index) => index) }],
            key: String,
            text: String,
            rowHeight: height,
            initialOffset: 300 * height,
        });

        return (
            <GridListProvider state={grid}>
                <GridListViewport>
                    <GridList state={grid} label={String}>
                        {(cell) => {
                            drawn.add(untrack(() => cell.item));

                            return (
                                <div {...omit(cell, "item", "isActive", "isSelected")}>
                                    {cell.item}
                                </div>
                            );
                        }}
                    </GridList>
                </GridListViewport>
            </GridListProvider>
        );
    });
    flush();

    // expect the 24 drawn before a measurement, with eight more on either side
    expect([...drawn].toSorted((left, right) => left - right)).toEqual(
        Array.from({ length: 40 }, (_, index) => 292 + index),
    );
});

test("head empty sections", () => {
    const { container, setEmpty } = drawLetters();
    const rows = () =>
        [...container.querySelectorAll("[role=row]")].map((each) => each.textContent);
    const full = rows();
    setEmpty(true);
    flush();

    expect([full, rows()]).toEqual([
        ["First", "a", "b", "c", "None", "Last", "d", "e"],
        ["First", "None", "Last", "d", "e"],
    ]);
});

test("step by j and k", () => {
    const { container, focus } = drawLetters();
    focus("c");
    pressKey("j");
    const next = document.activeElement?.textContent;
    pressKey("k");
    pressKey("k");
    pressKey("x");

    expect([
        next,
        document.activeElement?.textContent,
        [...container.querySelectorAll("[aria-selected=true]")].map((each) => each.textContent),
    ]).toEqual(["d", "b", ["b"]]);
});

test("move rows across sections", () => {
    const { moves, focus } = drawLetters();
    const keys = { ctrlKey: true, shiftKey: true };
    for (const [letter, key] of [
        ["a", "ArrowDown"],
        ["c", "ArrowDown"],
        ["c", "ArrowUp"],
        ["d", "ArrowUp"],
        ["a", "ArrowUp"],
    ] as const) {
        focus(letter);
        pressKey(key, keys);
    }

    expect(moves).toEqual([
        { ids: ["a"], section: "first", previous: "b", next: "c", parent: undefined },
        { ids: ["c"], section: "none", previous: undefined, next: undefined, parent: undefined },
        { ids: ["c"], section: "first", previous: "a", next: "b", parent: undefined },
        { ids: ["d"], section: "none", previous: undefined, next: undefined, parent: undefined },
    ]);
});

test("move selected rows", () => {
    const { moves, focus } = drawLetters();
    focus("a");
    pressKey("x");
    pressKey("ArrowDown", { shiftKey: true });
    pressKey("ArrowDown", { ctrlKey: true, shiftKey: true });

    expect(moves).toEqual([
        { ids: ["a", "b"], section: "first", previous: "c", next: undefined, parent: undefined },
    ]);
});

test("refuse a step into a section that refuses the rows", () => {
    // step c into a refusing section, then a within its own
    const { moves, focus } = drawLetters(
        "manual",
        (letter, section) => letter !== "c" || section !== "none",
    );
    focus("c");
    pressKey("ArrowDown", { ctrlKey: true, shiftKey: true });
    focus("a");
    pressKey("ArrowDown", { ctrlKey: true, shiftKey: true });

    expect(moves).toEqual([
        { ids: ["a"], section: "first", previous: "b", next: "c", parent: undefined },
    ]);
});

test("move sorted rows between sections alone", () => {
    const { moves, focus } = drawLetters("sorted");
    focus("a");
    pressKey("ArrowDown", { ctrlKey: true, shiftKey: true });

    expect(moves).toEqual([
        { ids: ["a"], section: "none", previous: undefined, next: undefined, parent: undefined },
    ]);
});

test("give no item to an action once the list drops it", () => {
    // read what an action takes at a digit, again as the digits change under its cell
    const [digits, setDigits] = createSignal<readonly string[]>(["1", "2"]);
    const taken: (readonly string[])[] = [];
    let cell: Element | null = null;
    const { container } = render(() => {
        const grid = new GridListState<string>({
            sections: () => [{ key: "digits", label: "Digits", items: digits() }],
            key: (digit) => digit,
            text: (digit) => digit,
        });
        createMemo(() => {
            if (digits().length === 1) {
                taken.push(grid.targets(cell));
            }
        });

        return <GridList state={grid} label={(digit) => `digit ${digit}`} />;
    });
    flush();
    cell = container.querySelector("[data-item='2']");
    setDigits(["1"]);
    flush();

    expect(taken).toEqual([[]]);
});

test("yield Space to actions", () => {
    const { container, peeked, focus } = drawLetters();
    focus("b");
    pressKey(" ");

    expect([peeked, container.querySelectorAll("[aria-selected=true]").length]).toEqual([["b"], 0]);
});

test("take focus under the pointer", () => {
    // move a mouse over the first item from each
    const { container } = render(() => {
        const grid = new GridListState({
            sections: () => DIGITS,
            key: (digit) => digit,
            text: (digit) => digit,
            selection: { multiple: true },
            shouldFocusOnHover: true,
        });

        return (
            <>
                <button>Display</button>
                <input />
                <dialog open>
                    <button>Inside</button>
                </dialog>
                <GridListProvider state={grid}>
                    <GridList state={grid} aria-label="Digits" label={(digit) => digit} />
                </GridListProvider>
            </>
        );
    });
    flush();
    const focusAfter = (held: string): string | undefined => {
        container.querySelector<HTMLElement>(held)?.focus();
        container
            .querySelector("[data-item='1']")
            ?.dispatchEvent(
                new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }),
            );
        flush();
        const focused = document.activeElement;

        return focused?.tagName === "INPUT" ? "field" : (focused?.textContent ?? undefined);
    };

    expect({
        button: focusAfter("button"),
        field: focusAfter("input"),
        overlay: focusAfter("dialog button"),
    }).toEqual({ button: "1", field: "field", overlay: "Inside" });
});
