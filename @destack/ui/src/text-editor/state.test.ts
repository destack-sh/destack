import { ObjectReference } from "@destack/sync";
import { RICH_TEXT, TextSchema, type TextTransaction, TextType } from "@destack/object";
import type { Submission } from "@destack/object/client";
import { expect, onTestFinished, test } from "@destack/test";
import { ObjectPath } from "@destack/view/declare";
import { LocalTextBuffer, type TextBuffer } from "@destack/object";
import {
    ActionRegistry,
    ActionRegistryContext,
    children,
    createComponent,
    createRoot,
} from "@destack/view";
import { present } from "@destack/schema";
import { TEXT_EDITOR_BLOCKS, type TextEditorBlock } from "./block.tsx";
import { TextEditorState } from "./state.ts";
import { TEXT_EDITOR_MARKS } from "./mark.tsx";

/** A page's address at the shell's origin. */
const PAGE_ADDRESS =
    "https://florian.destack.sh/home/object/package-01900000-0000-7000-8000-000000000001/page/space-1/page-1";

/** The kit's block kinds and marks. */
const KIT = { kinds: TEXT_EDITOR_BLOCKS, marks: TEXT_EDITOR_MARKS };

/** Edit a text with the kit's blocks and marks on a page, an empty rich one by default. */
function edit(
    text: TextBuffer = new LocalTextBuffer(TextSchema.of(...RICH_TEXT)),
): TextEditorState {
    return createRoot((dispose) => {
        // open the editor under the page's actions, disposed after the test
        onTestFinished(dispose);
        let editor: TextEditorState | undefined;
        const page = children(() =>
            createComponent(ActionRegistryContext, {
                value: new ActionRegistry(),
                get children() {
                    editor = new TextEditorState(text, KIT);

                    return null;
                },
            }),
        );
        page();

        return present(editor, "the editor on the page");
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
function read(editor: TextEditorState) {
    const lines = editor.state.current().map(({ type, value, depth, spans }) => ({
        type,
        value,
        depth,
        text: spans.map((span) => ("text" in span ? span.text : `[${span.node.type}]`)).join(""),
    }));

    return { lines, selection: editor.state.selected() };
}

/** Find one of the kit's kinds of blocks by its identifier. */
function kind(id: string): TextEditorBlock {
    return present(
        TEXT_EDITOR_BLOCKS.find((block) => block.id === id),
        `the kind '${id}'`,
    );
}

/** Read an editor's lines as types, depths and text. */
function outline(editor: TextEditorState): string[] {
    return read(editor).lines.map(
        ({ type, depth, text }) => `${"  ".repeat(depth)}${type}${text === "" ? "" : ` ${text}`}`,
    );
}

test("paste lines as lines", () => {
    // paste three lines into the middle of one
    const editor = edit();
    editor.state.write("AD");
    editor.state.select(1);
    editor.paste(clipboard({ "text/plain": "B\r\nC1\nC2" }), null);

    expect(read(editor)).toEqual({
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
    const editor = edit();
    editor.state.write("Read the plan ");
    editor.state.select(9, 13);
    editor.paste(clipboard({ "text/plain": "https://destack.sh/plan" }), null);
    editor.state.select(14);
    editor.paste(clipboard({ "text/plain": " https://destack.sh " }), null);
    editor.state.write("!");

    expect(editor.state.current()[0]?.spans).toEqual([
        { text: "Read the " },
        { text: "plan", marks: { link: { href: "https://destack.sh/plan" } } },
        { text: " " },
        { text: "https://destack.sh", marks: { link: { href: "https://destack.sh" } } },
        { text: "!" },
    ]);
});

test("list pasted objects as mentions", () => {
    // paste the addresses of two pages
    const pages = ["page-1", "page-2"].map((id) =>
        ObjectReference.parse({
            packageId: "package-01900000-0000-7000-8000-000000000001",
            type: "page",
            scope: "space-1",
            id,
        }),
    );
    const addresses = pages.map((page) => `https://ada.space.test${ObjectPath.of(page)}`);
    const editor = edit();
    editor.paste(clipboard({ "text/plain": addresses.join("\n") }), {
        object: (address) => ObjectPath.from(address),
    });

    // put each page on a line of its own
    expect(editor.state.current().map(({ type, spans }) => ({ type, spans }))).toEqual(
        pages.map((page) => ({
            type: "list",
            spans: [{ node: { type: "mention", value: page } }],
        })),
    );
});

test("mention pasted addresses of the shell's objects", () => {
    // read one page at the shell's origin, then paste it and an address elsewhere
    const page = ObjectReference.parse({
        packageId: "package-01900000-0000-7000-8000-000000000001",
        type: "page",
        scope: "space-1",
        id: "page-1",
    });
    const shell = { object: (href: string) => (href === PAGE_ADDRESS ? page : undefined) };
    const editor = edit();
    editor.state.write("See ");
    editor.paste(clipboard({ "text/plain": PAGE_ADDRESS }), shell);
    editor.paste(clipboard({ "text/plain": "https://destack.sh" }), shell);

    // put the page as a mention and a space, and link the other
    expect(editor.state.current()[0]?.spans).toEqual([
        { text: "See " },
        { node: { type: "mention", value: page } },
        { text: " " },
        { text: "https://destack.sh", marks: { link: { href: "https://destack.sh" } } },
    ]);
});

test("paste Markdown lines as blocks", () => {
    // paste a heading, a nested list and a quote into the middle of a line
    const editor = edit();
    editor.state.write("AD");
    editor.state.select(1);
    editor.paste(clipboard({ "text/plain": "B\n\n## Plan\n- one\n  - **two**\n> C" }), null);

    expect(read(editor)).toEqual({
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
    const editor = edit();
    editor.state.write("Plan");
    editor.state.turn({ type: "todo", value: { isChecked: true } });
    editor.state.split();
    editor.state.write("Ship it");
    editor.state.select(
        editor.state.start(editor.state.lineAt(8)),
        editor.state.start(editor.state.lineAt(8)) + 4,
    );
    editor.state.toggle(TextType.bold);
    const copied = clipboard();
    editor.state.select(3, editor.state.start(editor.state.lineAt(8)) + 2);
    const isCopied = editor.copy(copied);
    editor.state.select(editor.state.length());
    editor.state.split();
    editor.state.split();
    editor.paste(copied, null);

    expect([
        isCopied,
        [...copied.data.keys()],
        copied.getData("text/html"),
        copied.getData("text/plain"),
        editor.state.current().map((line) => [line.type, line.spans]),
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
    const editor = edit();
    editor.state.write("Launch plan");
    editor.state.turn({ type: "heading", value: { level: 1, isToggle: false } });
    const copied = clipboard();
    editor.state.select(4, 10);
    editor.copy(copied);

    expect([copied.getData("text/plain"), copied.getData("text/html")]).toEqual([
        "nch pl",
        "<p>nch pl</p>",
    ]);
});

test("copy, turn and duplicate selected blocks", () => {
    // write two lines, select both as blocks, and act on them
    const editor = edit();
    editor.state.write("Plan");
    editor.state.split();
    editor.state.write("Ship");
    editor.state.selectBlocks(1, 0);
    const blocks = editor.state.selected();
    const copied = clipboard();
    editor.copy(copied);
    editor.state.turn({ type: "quote", value: null });
    editor.state.duplicate();

    expect([
        blocks,
        copied.getData("text/plain"),
        editor.state.selected(),
        read(editor).lines,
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
    const editor = edit();
    editor.apply(kind("table"));
    editor.paste(clipboard({ "text/plain": "a\tb\tc\nd\te\tf" }), null);
    const table = present(editor.state.table(), "a table");
    const cell = (row: number, column: number) =>
        present(editor.state.current()[present(table.cell(row, column), "a cell")], "a line");
    editor.state.select(editor.state.start(cell(0, 0)), editor.state.start(cell(1, 1)) + 1);
    const selection = editor.state.selected();
    const copied = clipboard();
    editor.copy(copied);
    editor.state.table()?.paint("red", editor.state);
    const painted = [cell(0, 0).value, cell(1, 1).value, cell(1, 2).value];
    editor.state.erase("backward");

    expect([
        selection.kind,
        copied.getData("text/plain"),
        painted,
        outline(editor).filter((line) => line.includes("tableCell ")),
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
    const editor = edit(text);
    editor.paste(clipboard({ "text/plain": "# Plan\n- **one**\n- two" }), null);
    editor.state.select(editor.state.length());
    editor.state.split();
    editor.state.split();

    expect([outline(editor), text.transactions]).toEqual([
        ["heading Plan", "list one", "list two", "paragraph"],
        3,
    ]);
});

test("offer the blocks and marks a schema allows", () => {
    // read which kit blocks and marks a text of paragraphs, headings, lists and bold allows
    const editor = edit(
        new LocalTextBuffer(
            TextSchema.of(TextType.paragraph, TextType.heading, TextType.list, TextType.bold),
        ),
    );
    const blocks = editor.kinds.map(({ id }) => id);
    const marks = editor.marks.map(({ type }) => type);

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
