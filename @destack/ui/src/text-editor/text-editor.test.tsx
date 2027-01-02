import { Keyboard, Localization } from "@destack/locale";
import { LocalTextBuffer, RICH_TEXT, TextSchema } from "@destack/object";
import { present } from "@destack/schema";
import { expect, test, vi } from "@destack/test";
import { ActionRegistry, flush } from "@destack/view";
import { markup, render, stubPopovers, wait } from "@destack/view/test";
import { turnBlock } from "./actions.ts";
import { TEXT_EDITOR_BLOCKS } from "./block.tsx";
import { TextEditorHandle } from "./handle.tsx";
import { TEXT_EDITOR_MARKS } from "./mark.tsx";
import { TextEditorHighlights } from "./range.tsx";
import { useTextEditor } from "./state.ts";
import { TextEditor, TextEditorContent } from "./text-editor.tsx";
import {
    textEditorDocument,
    textEditorEmpty,
    textEditorPage,
    textEditorPlan,
} from "./text-editor.scenario.tsx";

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

/** Find the first text node in an element with exact text. */
function findTextNode(content: HTMLElement, text: string): Node {
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node !== null && node.textContent !== text) {
        node = walker.nextNode();
    }

    return present(node, `the text '${text}'`);
}

/** Put the caret at an offset into the first text node with some text. */
function caretAt(content: HTMLElement, text: string, offset: number): void {
    document.getSelection()?.collapse(findTextNode(content, text), offset);
}

/** Press a key on an element, then wait for the render. */
function press(element: HTMLElement, key: string, held: KeyboardEventInit = {}): void {
    element.dispatchEvent(
        new KeyboardEvent("keydown", { key, ...held, bubbles: true, cancelable: true }),
    );
    flush();
}

/** Stop an event before any listener hears it. */
function holdEvent(event: Event): void {
    event.stopImmediatePropagation();
}

/** Read the texts of the elements a selector finds. */
function texts(container: ParentNode, selector: string): (string | null)[] {
    return [...container.querySelectorAll(selector)].map((element) => element.textContent);
}

/** Read the placeholders an editor's empty lines show. */
function placeholders(container: ParentNode): (string | null)[] {
    return [...container.querySelectorAll("[data-placeholder]")].map((element) =>
        element.getAttribute("data-placeholder"),
    );
}

/** A text in memory whose edits a test ends. */
class EndedText extends LocalTextBuffer {
    /** Ends the edits. */
    readonly ending = new AbortController();
    /** Aborts once the test ends the edits. */
    override readonly end = this.ending.signal;
}

test("focus the content by autofocus", () => {
    // render an editor with the attribute
    stubPopovers();
    render(() => (
        <TextEditor
            text={new LocalTextBuffer(TextSchema.of(...RICH_TEXT))}
            kinds={TEXT_EDITOR_BLOCKS}
            marks={TEXT_EDITOR_MARKS}
        >
            <TextEditorContent aria-label="Reply" autofocus />
        </TextEditor>
    ));
    flush();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Reply");
});

test("read only once the text takes no more edits", () => {
    // edit a line, then end the edits
    stubPopovers();
    const text = new EndedText(TextSchema.of(...RICH_TEXT));
    text.replace("Ship it");
    const { container } = render(() => (
        <TextEditor text={text} kinds={TEXT_EDITOR_BLOCKS} marks={TEXT_EDITOR_MARKS}>
            <TextEditorContent aria-label="Notes" />
            <TextEditorHandle />
        </TextEditor>
    ));
    const read = () => {
        const content = container.querySelector("[role='textbox']");

        return {
            editable: content?.getAttribute("contenteditable"),
            readonly: content?.getAttribute("aria-readonly"),
            isFocused: document.activeElement === content,
            text: content?.textContent,
            buttons: container.querySelectorAll("button").length > 0,
        };
    };
    contentOf(container).focus();
    const open = read();
    text.ending.abort(new TypeError("a later page writes the text"));
    flush();

    expect([open, read()]).toEqual([
        { editable: "true", readonly: null, isFocused: true, text: "Ship it", buttons: true },
        { editable: "false", readonly: "true", isFocused: true, text: "Ship it", buttons: false },
    ]);
});

test("leave files to the zone around", () => {
    // drop and paste a file in a text without files, and in one with files
    stubPopovers();
    const file = new File(["plan"], "plan.txt", { type: "text/plain" });
    const send = (onFiles?: (files: readonly File[]) => void) => {
        const { container } = render(() => (
            <TextEditor
                text={new LocalTextBuffer(TextSchema.of(...RICH_TEXT))}
                kinds={TEXT_EDITOR_BLOCKS}
                marks={TEXT_EDITOR_MARKS}
            >
                <TextEditorContent
                    aria-label="Notes"
                    {...(onFiles === undefined ? {} : { onFiles })}
                />
            </TextEditor>
        ));
        const transfer = { files: [file], types: ["Files"], getData: () => "" };

        return [
            ["drop", "dataTransfer"],
            ["paste", "clipboardData"],
        ].map(([type = "", key = ""]) => {
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperty(event, key, { value: transfer });
            contentOf(container).dispatchEvent(event);

            return event.defaultPrevented;
        });
    };
    const onFiles = vi.fn();

    expect([send(), send(onFiles), onFiles.mock.calls]).toEqual([
        [false, false],
        [true, true],
        [[[file]], [[file]]],
    ]);
});

test("hide the grips once the text ends", () => {
    // point at the line, then end the edits and point at it again
    stubPopovers();
    const text = new EndedText(TextSchema.of(...RICH_TEXT));
    text.replace("Ship it");
    const shown = vi.spyOn(HTMLElement.prototype, "showPopover");
    const { container } = render(() => (
        <TextEditor text={text} kinds={TEXT_EDITOR_BLOCKS} marks={TEXT_EDITOR_MARKS}>
            <TextEditorContent aria-label="Notes" />
            <TextEditorHandle />
        </TextEditor>
    ));
    const point = () => {
        const line = present(container.querySelector("[data-line]"), "the line");
        line.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
        flush();

        return shown.mock.contexts.map((element) =>
            element instanceof HTMLElement ? [element.dataset["target"], element.isConnected] : [],
        );
    };
    const open = point();
    text.ending.abort(new TypeError("a later page writes the text"));
    flush();
    shown.mockClear();

    expect([open, point()]).toEqual([[["line", true]], []]);
});

test("report the caret entering and leaving a commented range", () => {
    // comment on a word away from the caret
    stubPopovers();
    const text = new LocalTextBuffer(TextSchema.of(...RICH_TEXT));
    text.replace("Book the train");
    const rope = text.read();
    const range = {
        key: "thread",
        anchor: rope.anchor(9),
        head: rope.anchor(14),
        kind: "text",
        color: "yellow",
        title: "Ada",
    } as const;
    const reported: (string | undefined)[] = [];
    let editor: ReturnType<typeof useTextEditor> | undefined;
    const Comments = () => {
        editor = useTextEditor();

        return (
            <TextEditorHighlights ranges={[range]} onActiveChange={(key) => reported.push(key)} />
        );
    };
    render(() => (
        <TextEditor text={text} kinds={TEXT_EDITOR_BLOCKS} marks={TEXT_EDITOR_MARKS}>
            <TextEditorContent aria-label="Notes" />
            <Comments />
        </TextEditor>
    ));
    flush();
    const opened = [...reported];

    // move the caret into the word, then out of it
    for (const offset of [10, 2]) {
        present(editor, "the editor").state.select(offset);
        flush();
    }

    // report nothing until the caret enters
    expect({ opened, reported }).toEqual({ opened: [], reported: ["thread", undefined] });
});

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

    expect([afterHash, caret(), markup(content)]).toEqual([
        { text: "#", offset: 1 },
        { text: "Notes", offset: 5 },
        '<div data-chunk=""><h1 data-line="local:1" data-type="heading" data-anchor="local:1" dir="ltr">Notes</h1></div>',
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

    expect([options, markup(content)]).toEqual([
        ["Heading 2", "Toggle heading 2"],
        '<div data-chunk=""><h2 data-line="local:3" data-type="heading" data-anchor="local:3" dir="ltr">G</h2></div>',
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
    const { isCommand } = Keyboard.of(navigator.userAgent);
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

    expect(markup(content)).toEqual(
        '<div data-chunk=""><h2 data-line="local:1" data-type="heading" dir="ltr" data-anchor="local:1">G</h2></div>',
    );
});

test("check a todo by its keys", () => {
    // press the check keys twice on the unchecked todo
    stubPopovers();
    const { container } = render(textEditorPlan);
    const content = contentOf(container);
    content.focus();
    caretAt(content, "Book the venue", 0);
    const { isCommand } = Keyboard.of(navigator.userAgent);
    const checks = () =>
        [...content.querySelectorAll("[role=checkbox]")].map((box) =>
            box.getAttribute("aria-checked"),
        );
    press(content, "Enter", { metaKey: isCommand, ctrlKey: !isCommand });
    flush();
    const checked = checks();
    press(content, "Enter", { metaKey: isCommand, ctrlKey: !isCommand });
    flush();

    expect([checked, checks()]).toEqual([
        ["true", "true"],
        ["true", "false"],
    ]);
});

test("add a table row by the check keys, leaving todos alone", () => {
    // press the check keys in the table's middle cell, with todos above it
    stubPopovers();
    const { container } = render(textEditorDocument);
    const content = contentOf(container);
    content.focus();
    const cells = () => [...content.querySelectorAll<HTMLElement>("[data-type='tableCell']")];
    const checks = () =>
        [...content.querySelectorAll("[role=checkbox]")].map((box) =>
            box.getAttribute("aria-checked"),
        );
    const before = checks();
    caretAt(content, present(cells()[4]?.textContent, "the middle cell's text"), 0);
    const { isCommand } = Keyboard.of(navigator.userAgent);
    press(content, "Enter", { metaKey: isCommand, ctrlKey: !isCommand });
    flush();

    expect({ cells: cells().length, isChecked: checks() }).toEqual({
        cells: 12,
        isChecked: before,
    });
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
    const menu = document.querySelector("[data-slot=action-menu]:has([data-menu-item])");
    const items = [...(menu?.querySelectorAll("[data-menu-item]") ?? [])]
        .filter((item) => item.closest("[role=menu]") === menu)
        .map((item) =>
            // read its title past its icon
            [...item.childNodes]
                .filter((node) => node.nodeType === Node.TEXT_NODE)
                .map((node) => node.textContent)
                .join(""),
        );

    // expect the line selected as a block, and the block actions listed
    expect({ selected: line.closest("[data-selected]") !== null, items }).toEqual({
        selected: true,
        items: ["Turn into", "Text color", "Background", "Duplicate", "Move", "Delete"],
    });
});

test("select a row, a column and several blocks from the grips", () => {
    // point at the table's middle cell, then press each grip
    stubPopovers();
    const { container } = render(textEditorDocument);
    const content = contentOf(container);
    const cells = [...content.querySelectorAll<HTMLElement>("[data-type='tableCell']")];
    const pressGrip = (target: string, isExtending = false) => {
        gripOf(target).dispatchEvent(
            new PointerEvent("pointerdown", { bubbles: true, shiftKey: isExtending }),
        );
        flush();

        return cells.map((cell) => (cell.closest("[data-selected]") === null ? 0 : 1));
    };
    pointAt(present(cells[4], "the middle cell"));
    const row = pressGrip("row");
    const column = pressGrip("column");

    // press the heading's grip, then extend to the first todo with Shift
    pointAt(present(content.querySelector<HTMLElement>("[data-type='heading']"), "the heading"));
    pressGrip("line");
    pointAt(present(content.querySelector<HTMLElement>("[data-type='todo']"), "a todo"));
    pressGrip("line", true);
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
    const sentence = actions.sentence(
        turnBlock,
        null,
        Localization.of("en", [], { timeZone: "UTC" }),
        {
            kind: "heading2",
        },
    );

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

test("unwrap and join a quote by Backspace", () => {
    // put the caret at the start of the quote and erase twice
    stubPopovers();
    const { container } = render(textEditorPlan);
    const content = contentOf(container);
    content.focus();
    caretAt(content, "Small and early beats big and late.", 0);
    input(content, "deleteContentBackward");
    const quotes = content.querySelectorAll("blockquote").length;
    input(content, "deleteContentBackward");

    expect([quotes, texts(content, "[data-type='todo']")]).toEqual([
        0,
        ["Pick a date", "Book the venueSmall and early beats big and late."],
    ]);
});

test("show placeholders on empty lines", () => {
    // read the placeholders of an empty text, a heading and the next line, which offers blocks
    stubPopovers();
    const { container } = render(textEditorEmpty);
    const content = contentOf(container);
    content.focus();
    document.getSelection()?.collapse(content, 0);
    const empty = placeholders(content);
    input(content, "insertText", "#");
    input(content, "insertText", " ");
    const heading = placeholders(content);
    for (const character of "Notes") {
        input(content, "insertText", character);
    }
    input(content, "insertParagraph");

    expect([empty, heading, placeholders(content)]).toEqual([
        ["Write, or type / for blocks"],
        ["Heading \u20681\u2069"],
        ["Write, or type / for blocks"],
    ]);
});

test("mention a person by @", () => {
    // type @ and a name after a todo, choose the person, then type on
    stubPopovers();
    const { container } = render(textEditorPlan);
    const content = contentOf(container);
    content.focus();
    caretAt(content, "Book the venue", "Book the venue".length);
    for (const character of " with @gra") {
        input(content, "insertText", character);
    }
    const names = texts(document, "[role=option]:not([hidden])");
    press(content, "Enter");
    const mention = texts(content, "[data-mention]");
    for (const character of "soon") {
        input(content, "insertText", character);
    }

    expect([names, mention, texts(content, "[data-type='todo']")]).toEqual([
        ["Grace Hopper"],
        ["@Grace Hopper"],
        ["Pick a date", "Book the venue with @Grace Hopper soon"],
    ]);
});

test("split and join a title by Enter and Backspace", () => {
    // break the title before its last word
    stubPopovers();
    const { container } = render(textEditorPage);
    const title = present(
        container.querySelector<HTMLElement>("[aria-label='Title']"),
        "the title",
    );
    const body = present(
        container.querySelector<HTMLElement>("[contenteditable='true']:not([aria-label='Title'])"),
        "the body",
    );
    title.focus();
    caretAt(title, "Q3 launch", "Q3 ".length);
    press(title, "Enter");
    const broken = [
        texts(container, "[aria-label='Title']"),
        body.querySelector("[data-line]")?.textContent,
    ];

    // join the first body line back onto the title
    body.focus();
    caretAt(body, "launch", 0);
    press(body, "Backspace");

    expect([broken, texts(container, "[aria-label='Title']")]).toEqual([
        [["Q3 "], "launch"],
        ["Q3 launch"],
    ]);
});

test("select, move and remove blocks", () => {
    // select the first todo as a block, then extend down
    stubPopovers();
    const { container } = render(textEditorPlan);
    const content = contentOf(container);
    content.focus();
    caretAt(content, "Pick a date", 0);
    press(content, "Escape");
    const one = texts(content, "[data-selected]");
    press(content, "ArrowDown", { shiftKey: true });
    const two = texts(content, "[data-selected]");

    // ignore typing, move the blocks up, then remove them
    press(content, "a");
    const typed = texts(content, "[data-type='todo']");
    const { isCommand } = Keyboard.of(navigator.userAgent);
    press(content, "ArrowUp", { shiftKey: true, metaKey: isCommand, ctrlKey: !isCommand });
    const moved = [
        texts(content, "[data-line]:not([data-type=embed])"),
        texts(content, "[data-selected]"),
    ];
    press(content, "Backspace");

    expect([
        one,
        two,
        typed,
        moved,
        [content.querySelectorAll("[data-type='todo']").length, texts(content, "[data-selected]")],
    ]).toEqual([
        ["Pick a date"],
        ["Pick a date", "Book the venue"],
        ["Pick a date", "Book the venue"],
        [
            [
                "Launch plan",
                "Ship the beta to the first ten teams.",
                "Pick a date",
                "Book the venue",
                "Invite the teams",
                "Write the email",
                "Small and early beats big and late.",
            ],
            ["Pick a date", "Book the venue"],
        ],
        [0, []],
    ]);
});

test("select across paragraphs without cloning DOM or resetting selection", () => {
    // focus the plan editor and drag a DOM selection from the first paragraph into the todo
    stubPopovers();
    const { container } = render(textEditorPlan);
    const content = contentOf(container);
    content.focus();
    const selection = present(document.getSelection(), "the document selection");
    const first = findTextNode(content, "Ship the ");
    const second = findTextNode(content, "Pick a date");

    // spy on Range.cloneContents and Selection.setBaseAndExtent during DOM selection changes
    const cloneSpy = vi.spyOn(Range.prototype, "cloneContents");
    const resetSpy = vi.spyOn(selection, "setBaseAndExtent");
    try {
        for (let offset = 1; offset <= 6; offset += 1) {
            selection.setBaseAndExtent(first, 5, second, offset);
            resetSpy.mockClear();
            document.dispatchEvent(new Event("selectionchange"));
            flush();
        }
    } finally {
        cloneSpy.mockRestore();
        resetSpy.mockRestore();
    }

    // replace the dragged range to verify offsets across lines matched
    input(content, "insertText", "X");

    expect([
        cloneSpy.mock.calls.length,
        resetSpy.mock.calls.length,
        texts(content, "[data-line]:not([data-type=embed])"),
    ]).toEqual([
        0,
        0,
        ["Launch plan", "Ship X date", "Book the venue", "Small and early beats big and late."],
    ]);
});

test("show the bubble over a word, not over a line break alone", () => {
    // select a word, then the break after its line, as a double-click beside the line does
    stubPopovers();
    const { container } = render(textEditorPlan);
    const content = contentOf(container);
    content.focus();
    const selection = present(document.getSelection(), "the document selection");
    const line = findTextNode(content, "Pick a date");
    const next = findTextNode(content, "Book the venue");
    const isShown = (anchor: number, head: Node, offset: number) => {
        selection.setBaseAndExtent(line, anchor, head, offset);
        document.dispatchEvent(new Event("selectionchange"));
        flush();

        return (
            document.querySelector("[data-slot=text-editor-bubble]")?.matches(":popover-open") ??
            false
        );
    };

    expect({ word: isShown(7, line, 11), break: isShown(11, next, 0) }).toEqual({
        word: true,
        break: false,
    });
});

test("bold a word by keys before its selection change arrives", () => {
    // write a line, then select its last word, holding back its selectionchange
    stubPopovers();
    const { container } = render(textEditorEmpty);
    const content = contentOf(container);
    content.focus();
    document.getSelection()?.collapse(content, 0);
    input(content, "insertText", "Plant tomatoes in May");
    const line = findTextNode(content, "Plant tomatoes in May");
    window.addEventListener("selectionchange", holdEvent, { capture: true });
    document.getSelection()?.setBaseAndExtent(line, 18, line, 21);
    window.removeEventListener("selectionchange", holdEvent, { capture: true });

    // press the bold keys before the browser's queued selectionchange arrives
    const { isCommand } = Keyboard.of(navigator.userAgent);
    press(content, "b", { metaKey: isCommand, ctrlKey: !isCommand });

    expect(texts(content, "strong")).toEqual(["May"]);
});
