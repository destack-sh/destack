import { RICH_TEXT, TextSchema, type TextTransaction, TextType } from "@destack/object";
import type { Submission } from "@destack/object/client";
import { expect, onTestFinished, test } from "@destack/test";
import { LocalTextBuffer } from "@destack/object";
import { createRoot } from "@destack/view";
import { present } from "@destack/schema";
import { TEXT_EDITOR_BLOCKS, type TextEditorBlock } from "./block.tsx";
import { TextEditorControl } from "./control.ts";
import { TEXT_EDITOR_MARKS } from "./mark.tsx";

/** The kit's block kinds and marks. */
const KIT = { kinds: TEXT_EDITOR_BLOCKS, marks: TEXT_EDITOR_MARKS };

/** Edit an empty rich text with the kit's blocks and marks, disposed after the test. */
function edit(): TextEditorControl {
    return createRoot((dispose) => {
        onTestFinished(dispose);
        return new TextEditorControl(new LocalTextBuffer(TextSchema.of(...RICH_TEXT)), KIT);
    });
}

/** Make a clipboard with some formats. */
function clipboard(formats: Readonly<Record<string, string>> = {}) {
    const data = new Map(Object.entries(formats));

    return {
        data,
        getData: (type: string) => data.get(type) ?? "",
        setData: (type: string, value: string) => void data.set(type, value),
    };
}

/** Read an editor's lines as types, values and text, then its selection. */
function read(control: TextEditorControl) {
    const lines = control.state.current().map(({ type, value, depth, spans }) => ({
        type,
        value,
        depth,
        text: spans.map((span) => ("text" in span ? span.text : `[${span.node.type}]`)).join(""),
    }));

    return { lines, selection: control.state.selected() };
}

/** Find one of the kit's kinds of blocks by its identifier. */
function kind(id: string): TextEditorBlock {
    return present(
        TEXT_EDITOR_BLOCKS.find((block) => block.id === id),
        `the kind '${id}'`,
    );
}

/** Read an editor's lines as types, depths and text. */
function outline(control: TextEditorControl): string[] {
    return read(control).lines.map(
        ({ type, depth, text }) => `${"  ".repeat(depth)}${type}${text === "" ? "" : ` ${text}`}`,
    );
}

test("paste lines as lines", () => {
    // paste three lines into the middle of one
    const control = edit();
    control.state.write("AD");
    control.state.select(1);
    control.paste(clipboard({ "text/plain": "B\r\nC1\nC2" }));

    expect(read(control)).toEqual({
        lines: [
            { type: "paragraph", value: null, depth: 0, text: "AB" },
            { type: "paragraph", value: null, depth: 0, text: "C1" },
            { type: "paragraph", value: null, depth: 0, text: "C2D" },
        ],
        selection: { anchor: 9, head: 9, kind: "text" },
    });
});

test("link pasted addresses", () => {
    // paste an address over a word, then one at the caret
    const control = edit();
    control.state.write("Read the plan ");
    control.state.select(9, 13);
    control.paste(clipboard({ "text/plain": "https://destack.sh/plan" }));
    control.state.select(14);
    control.paste(clipboard({ "text/plain": " https://destack.sh " }));
    control.state.write("!");

    expect(control.state.current()[0]?.spans).toEqual([
        { text: "Read the " },
        { text: "plan", marks: { link: { href: "https://destack.sh/plan" } } },
        { text: " " },
        { text: "https://destack.sh", marks: { link: { href: "https://destack.sh" } } },
        { text: "!" },
    ]);
});

test("paste Markdown lines as blocks", () => {
    // paste a heading, a nested list and a quote into the middle of a line
    const control = edit();
    control.state.write("AD");
    control.state.select(1);
    control.paste(clipboard({ "text/plain": "B\n\n## Plan\n- one\n  - **two**\n> C" }));

    expect(read(control)).toEqual({
        lines: [
            { type: "paragraph", value: null, depth: 0, text: "AB" },
            { type: "heading", value: { level: 2, isToggle: false }, depth: 0, text: "Plan" },
            { type: "list", value: { style: "bullet" }, depth: 0, text: "one" },
            { type: "list", value: { style: "bullet" }, depth: 1, text: "two" },
            { type: "quote", value: null, depth: 0, text: "CD" },
        ],
        selection: { anchor: 18, head: 18, kind: "text" },
    });
});

test("copy and paste lines with nodes and marks", () => {
    // copy from inside a todo into the todo after, then paste into the empty line Enter leaves
    const control = edit();
    control.state.write("Plan");
    control.state.turn({ type: "todo", value: { isChecked: true } });
    control.state.split();
    control.state.write("Ship it");
    control.state.select(
        control.state.start(control.state.lineAt(8)),
        control.state.start(control.state.lineAt(8)) + 4,
    );
    control.state.toggle(TextType.bold);
    const copied = clipboard();
    control.state.select(3, control.state.start(control.state.lineAt(8)) + 2);
    const isCopied = control.copy(copied);
    control.state.select(control.state.length());
    control.state.split();
    control.state.split();
    control.paste(copied);

    expect([
        isCopied,
        [...copied.data.keys()],
        copied.getData("text/html"),
        copied.getData("text/plain"),
        control.state.current().map((line) => [line.type, line.spans]),
    ]).toEqual([
        true,
        ["application/x-destack-text", "text/html", "text/plain"],
        [
            '<ul><li><input type="checkbox" disabled checked> an</li>',
            '<li><input type="checkbox" disabled> <strong>Sh</strong></li></ul>',
        ].join(""),
        "- [x] an\n- [ ] **Sh**",
        [
            ["todo", [{ text: "Plan" }]],
            ["todo", [{ text: "Ship", marks: { bold: true } }, { text: " it" }]],
            ["todo", [{ text: "an" }]],
            ["todo", [{ text: "Sh", marks: { bold: true } }]],
        ],
    ]);
});

test("copy part of a line as text", () => {
    // copy half a heading, which pastes as text without its node
    const control = edit();
    control.state.write("Launch plan");
    control.state.turn({ type: "heading", value: { level: 1, isToggle: false } });
    const copied = clipboard();
    control.state.select(4, 10);
    control.copy(copied);

    expect([copied.getData("text/plain"), copied.getData("text/html")]).toEqual([
        "nch pl",
        "<p>nch pl</p>",
    ]);
});

test("copy, turn and duplicate selected blocks", () => {
    // write two lines, select both as blocks, and act on them
    const control = edit();
    control.state.write("Plan");
    control.state.split();
    control.state.write("Ship");
    control.state.selectBlocks(1, 0);
    const blocks = control.state.selected();
    const copied = clipboard();
    control.copy(copied);
    control.state.turn({ type: "quote", value: null });
    control.state.duplicate();

    expect([
        blocks,
        copied.getData("text/plain"),
        control.state.selected(),
        read(control).lines,
    ]).toEqual([
        { anchor: 10, head: 1, kind: "blocks" },
        "Plan\n\nShip",
        { anchor: 11, head: 20, kind: "blocks" },
        [
            { type: "quote", value: null, depth: 0, text: "Plan" },
            { type: "quote", value: null, depth: 0, text: "Ship" },
            { type: "quote", value: null, depth: 0, text: "Plan" },
            { type: "quote", value: null, depth: 0, text: "Ship" },
        ],
    ]);
});

test("copy, paint and clear selected cells", () => {
    // fill a table from a pasted grid, then select from the first cell to the middle one
    const control = edit();
    control.apply(kind("table"));
    control.paste(clipboard({ "text/plain": "a\tb\tc\nd\te\tf" }));
    const table = present(control.state.table(), "a table");
    const cell = (row: number, column: number) =>
        present(control.state.current()[present(table.cell(row, column), "a cell")], "a line");
    control.state.select(control.state.start(cell(0, 0)), control.state.start(cell(1, 1)) + 1);
    const selection = control.state.selected();
    const copied = clipboard();
    control.copy(copied);
    control.state.table()?.paint("red", control.state);
    const painted = [cell(0, 0).value, cell(1, 1).value, cell(1, 2).value];
    control.state.erase("backward");

    expect([
        selection.kind,
        copied.getData("text/plain"),
        painted,
        outline(control).filter((line) => line.includes("tableCell ")),
    ]).toEqual([
        "cells",
        "a\tb\nd\te",
        [
            { column: "a", background: "red" },
            { column: "b", background: "red" },
            { column: "c", background: null },
        ],
        ["    tableCell c", "    tableCell f"],
    ]);
});

/** A local text that counts its transactions. */
class CountedText extends LocalTextBuffer {
    /** The transactions so far. */
    transactions = 0;

    /** Count a transaction, then run it. */
    override edit(build: (transaction: TextTransaction) => void): Submission<void> {
        this.transactions += 1;

        return super.edit(build);
    }
}

test("write each verb as one transaction", () => {
    // count the transactions while pasting lines, which writes nodes, text and marks
    const text = new CountedText(TextSchema.of(...RICH_TEXT));
    const control = createRoot((dispose) => {
        onTestFinished(dispose);

        return new TextEditorControl(text, KIT);
    });
    control.paste(clipboard({ "text/plain": "# Plan\n- **one**\n- two" }));
    control.state.select(control.state.length());
    control.state.split();
    control.state.split();

    expect([outline(control), text.transactions]).toEqual([
        ["heading Plan", "list one", "list two", "paragraph"],
        3,
    ]);
});

test("offer the blocks and marks a schema allows", () => {
    // read which kit blocks and marks a text of paragraphs, headings, lists and bold allows
    const control = createRoot((dispose) => {
        onTestFinished(dispose);

        return new TextEditorControl(
            new LocalTextBuffer(
                TextSchema.of(TextType.paragraph, TextType.heading, TextType.list, TextType.bold),
            ),
            KIT,
        );
    });
    const blocks = control.kinds.map(({ id }) => id);
    const marks = control.marks.map(({ type }) => type);

    expect([blocks, marks]).toEqual([
        [
            "text",
            "heading1",
            "heading2",
            "heading3",
            "bulletedList",
            "numberedList",
            "toggleHeading1",
            "toggleHeading2",
            "toggleHeading3",
        ],
        [TextType.bold],
    ]);
});
