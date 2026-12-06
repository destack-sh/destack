import { Localization, Shortcut } from "@destack/locale";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { ActionRegistry, flush } from "@destack/view";
import { render, stubPopovers, wait } from "@destack/view/test";
import { turnBlock } from "./actions.ts";
import { textEditorDocument, textEditorEmpty, textEditorPlan } from "./text-editor.scenario.tsx";

/** Find an editor's content in a container. */
function contentOf(container: HTMLElement): HTMLElement {
    const content = container.querySelector<HTMLElement>("[contenteditable='true']");
    if (content === null) {
        throw new TypeError("the editor has no content");
    }

    return content;
}

/** Send a beforeinput event, then wait for the render. */
function input(content: HTMLElement, inputType: string, data: string | null = null): void {
    content.dispatchEvent(
        new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true }),
    );
    flush();
}

/** Create a composition event with its text, which the test DOM does not accept as an option. */
function composition(type: string, data: string): CompositionEvent {
    const event = new CompositionEvent(type, { bubbles: true });
    Object.defineProperty(event, "data", { value: data });

    return event;
}

/** Read the DOM selection as its anchor's text and offset. */
function caret(): { readonly text: string | null; readonly offset: number } {
    const selection = document.getSelection();

    return {
        text: selection?.anchorNode?.textContent ?? null,
        offset: selection?.anchorOffset ?? -1,
    };
}

test("write a heading by its shortcut", () => {
    // focus the empty text, then write a heading's shortcut and its title
    stubPopovers();
    const { container } = render(textEditorEmpty);
    const content = contentOf(container);
    content.focus();
    document.getSelection()?.collapse(content, 0);
    input(content, "insertText", "#");
    const afterHash = caret();
    input(content, "insertText", " ");
    for (const character of "Notes") {
        input(content, "insertText", character);
    }

    expect([afterHash, caret(), content.innerHTML]).toEqual([
        { text: "#", offset: 1 },
        { text: "Notes", offset: 5 },
        '<div data-chunk=""><h1 data-line="local:1" data-type="heading" data-heading="local:1">Notes</h1></div>',
    ]);
});

test("continue a todo list on Enter", () => {
    // put the caret at the end of the last todo and press Enter
    stubPopovers();
    const { container } = render(textEditorPlan);
    const content = contentOf(container);
    content.focus();
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let venue = walker.nextNode();
    while (venue !== null && venue.textContent !== "Book the venue") {
        venue = walker.nextNode();
    }
    document.getSelection()?.collapse(venue, "Book the venue".length);
    input(content, "insertParagraph");
    input(content, "insertText", "C");

    expect([
        [...content.querySelectorAll("[data-type='todo']")].map((line) => line.textContent),
        caret(),
    ]).toEqual([["Pick a date", "Book the venue", "C"], { text: "C", offset: 1 }]);
});

test("turn a line from the slash menu by keys", () => {
    // search the menu for the second heading, then choose it with Enter
    stubPopovers();
    const { container } = render(textEditorEmpty);
    const content = contentOf(container);
    content.focus();
    document.getSelection()?.collapse(content, 0);
    for (const character of "/h2") {
        input(content, "insertText", character);
    }
    const options = [...document.querySelectorAll("[role=option]:not([hidden])")].map(
        (option) => option.textContent,
    );
    content.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flush();
    input(content, "insertText", "G");

    expect([options, content.innerHTML]).toEqual([
        ["Heading 2", "Toggle heading 2"],
        '<div data-chunk=""><h2 data-line="local:3" data-type="heading" data-heading="local:3">G</h2></div>',
    ]);
});

test("turn a line by the keys of its kind", () => {
    // write a line, then press the keys of the second heading
    stubPopovers();
    const { container } = render(textEditorEmpty);
    const content = contentOf(container);
    content.focus();
    document.getSelection()?.collapse(content, 0);
    input(content, "insertText", "G");
    const isCommand = Shortcut.isCommand(navigator.userAgent);
    content.dispatchEvent(
        new KeyboardEvent("keydown", {
            key: "2",
            code: "Digit2",
            altKey: true,
            metaKey: isCommand,
            ctrlKey: !isCommand,
            bubbles: true,
            cancelable: true,
        }),
    );
    flush();

    expect(content.innerHTML).toEqual(
        '<div data-chunk=""><h2 data-line="local:1" data-type="heading" data-heading="local:1">G</h2></div>',
    );
});

test("open the block menu from the grip", async () => {
    // point at the first todo, then click the grip
    stubPopovers();
    const { container } = render(textEditorPlan);
    const content = contentOf(container);
    const line = present(content.querySelector("[data-type='todo']"), "a todo");
    line.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
    flush();
    const grip = present(
        document.querySelector<HTMLElement>("[data-slot=text-editor-handle] button"),
        "the grip",
    );
    grip.click();
    await wait(0);
    flush();
    const menu = document.querySelector("[data-slot=action-menu]");
    const items = [...(menu?.querySelectorAll("[data-menu-item]") ?? [])]
        .filter((item) => item.closest("[role=menu]") === menu)
        .map((item) => item.firstChild?.textContent);

    // expect the line selected as a block, and the block actions listed
    expect({ selected: line.closest("[data-selected]") !== null, items }).toEqual({
        selected: true,
        items: ["Turn into", "Text color", "Background", "Move", "Duplicate", "Delete"],
    });
});

test("select a row, a column and several blocks from the grips", () => {
    // point at the table's middle cell, then press each grip
    stubPopovers();
    const { container } = render(textEditorDocument);
    const content = contentOf(container);
    const cells = [...content.querySelectorAll<HTMLElement>("[data-type='tableCell']")];
    const press = (target: string, isExtending = false) => {
        gripOf(target).dispatchEvent(
            new PointerEvent("pointerdown", { bubbles: true, shiftKey: isExtending }),
        );
        flush();

        return cells.map((cell) => (cell.closest("[data-selected]") === null ? 0 : 1));
    };
    pointAt(present(cells[4], "the middle cell"));
    const row = press("row");
    const column = press("column");

    // press the heading's grip, then extend to the first todo with Shift
    pointAt(present(content.querySelector<HTMLElement>("[data-type='heading']"), "the heading"));
    press("line");
    pointAt(present(content.querySelector<HTMLElement>("[data-type='todo']"), "a todo"));
    press("line", true);
    const blocks = [...content.querySelectorAll("[data-selected]")].map((each) =>
        each.getAttribute("data-type"),
    );

    // expect the middle row, the middle column, then the lines from the heading to the todo
    expect({ row, column, blocks }).toEqual({
        row: [0, 0, 0, 1, 1, 1, 0, 0, 0],
        column: [0, 1, 0, 0, 1, 0, 0, 1, 0],
        blocks: [
            "heading",
            "contents",
            "paragraph",
            "callout",
            "embed",
            "heading",
            "list",
            "list",
            "list",
            "list",
            "todo",
        ],
    });
});

test("title a kind's keys outside an editor", () => {
    // write the sentence a key runs, where no editor lists the kinds
    const actions = new ActionRegistry();
    const sentence = actions.sentence(turnBlock, null, Localization.of("en", []), {
        kind: "heading2",
    });

    // expect the kind's title, isolated for either direction
    expect(sentence).toEqual("Turn into \u2068Heading 2\u2069");
});

test("write composed text once the composition ends", () => {
    // compose two characters over the DOM, as an input method does, then end it
    stubPopovers();
    const { container } = render(textEditorEmpty);
    const content = contentOf(container);
    content.focus();
    document.getSelection()?.collapse(content, 0);
    input(content, "insertText", "A");
    content.dispatchEvent(composition("compositionstart", ""));
    input(content, "insertCompositionText", "日");
    content.dispatchEvent(composition("compositionend", "日本"));
    flush();
    input(content, "insertText", "!");

    expect([content.textContent, caret()]).toEqual(["A日本!", { text: "A日本!", offset: 4 }]);
});

/** Find a grip of the editor's handle by what it stands for. */
function gripOf(target: string): HTMLElement {
    return present(
        document.querySelector<HTMLElement>(
            `[data-slot=text-editor-handle][data-target=${target}] button`,
        ),
        `the ${target} grip`,
    );
}

/** Move the pointer over an element. */
function pointAt(element: HTMLElement): void {
    element.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
    flush();
}
