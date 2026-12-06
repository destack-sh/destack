import { expect, test } from "@destack/test";
import { RICH_TEXT, TextType } from "./rich.ts";
import { Markdown } from "../markdown/markdown.ts";
import type { TextBlock } from "./block.ts";
import { CHUNK_CHARACTERS, TextRope } from "./rope.ts";
import { PLAIN_TEXT, type TextContent, TextSchema } from "./schema.ts";
import { TextState, type TextStateHost } from "./state.ts";
import { TextTransaction } from "./transaction.ts";

/** An in-memory text that types into one run and offers every block and mark. */
class LocalText implements TextStateHost {
    /** The marks and nodes the text allows. */
    readonly schema: TextSchema;
    /** The text as it stands. */
    #rope = new TextRope();
    /** The next offset in the run. */
    #offset = 0;
    /** The next mark number in the run. */
    #marks = 0;

    /** Create an empty text of a schema. */
    constructor(schema: TextSchema) {
        this.schema = schema;
    }

    /** Read the text as it stands. */
    readonly read = (): TextRope => this.#rope;

    /** Run edits as one transaction over the text. */
    readonly edit = (build: (transaction: TextTransaction) => void): void => {
        const transaction = new TextTransaction(this.#rope, "local", this.#offset, this.#marks);
        build(transaction);
        this.#rope = transaction.rope;
        this.#offset = transaction.offset;
        this.#marks = transaction.marks;
    };

    /** Offer every block and mark. */
    readonly offers = (): boolean => true;

    /** Leave toggles to a view. */
    readonly open = (): void => {};

    /** Leave the selection to a view. */
    readonly select = (): void => {};
}

/** Edit an empty text of a schema, rich text by default. */
function edit(
    schema = TextSchema.of(...RICH_TEXT),
    lineContent: TextContent = "text",
): { readonly state: TextState; readonly text: LocalText } {
    const text = new LocalText(schema);

    return { state: new TextState(text, lineContent), text };
}

/** Read a state's lines as types, values and text, then its selection. */
function read(state: TextState) {
    const lines = state.current().map(({ type, value, depth, spans }) => ({
        type,
        value,
        depth,
        text: spans.map((span) => ("text" in span ? span.text : `[${span.node.type}]`)).join(""),
    }));

    return { lines, selection: state.selected() };
}

test("write and split lines", () => {
    // write a line, split it in the middle, then push the second line down from its start
    const { state } = edit();
    state.write("Launch plan");
    state.select(6);
    state.split();
    state.select(state.start(state.lineAt(8)));
    state.split();

    expect(read(state)).toEqual({
        lines: [
            { type: "paragraph", value: null, depth: 0, text: "Launch" },
            { type: "paragraph", value: null, depth: 0, text: "" },
            { type: "paragraph", value: null, depth: 0, text: " plan" },
        ],
        selection: { anchor: 9, head: 9, kind: "text" },
    });
});

test("turn lines by shortcuts and continue lists", () => {
    // write a heading and two list items, then leave the list with Enter on an empty item
    const { state } = edit();
    for (const character of "# Plan") {
        state.write(character);
    }
    state.split();
    for (const character of "- Venue") {
        state.write(character);
    }
    state.split();
    state.write("Food");
    state.split();
    state.split();
    state.write("Done");

    expect(read(state).lines).toEqual([
        { type: "heading", value: { level: 1, isToggle: false }, depth: 0, text: "Plan" },
        { type: "list", value: { style: "bullet" }, depth: 0, text: "Venue" },
        { type: "list", value: { style: "bullet" }, depth: 0, text: "Food" },
        { type: "paragraph", value: null, depth: 0, text: "Done" },
    ]);
});

test("erase characters and join lines", () => {
    // write two lines, erase a character, then join them from the second's start
    const { state } = edit();
    state.write("Ship");
    state.split();
    state.write("it!");
    state.erase("backward");
    state.select(state.start(state.lineAt(state.length())));
    state.erase("backward");

    expect(read(state)).toEqual({
        lines: [{ type: "paragraph", value: null, depth: 0, text: "Shipit" }],
        selection: { anchor: 5, head: 5, kind: "text" },
    });
});

test("turn a line back before joining it", () => {
    // write a todo after a paragraph, erase at its start twice
    const { state } = edit();
    state.write("Plan");
    state.split();
    for (const character of "- [ ] Book") {
        state.write(character);
    }
    const start = state.start(state.lineAt(state.length()));
    state.select(start);
    state.erase("backward");
    const turned = read(state).lines;
    state.erase("backward");

    expect([turned, read(state).lines]).toEqual([
        [
            { type: "paragraph", value: null, depth: 0, text: "Plan" },
            { type: "paragraph", value: null, depth: 0, text: "Book" },
        ],
        [{ type: "paragraph", value: null, depth: 0, text: "PlanBook" }],
    ]);
});

test("indent and check todos", () => {
    // write two todos, indent the second past the first's depth, then try the first
    const { state } = edit();
    for (const character of "- [ ] Venue") {
        state.write(character);
    }
    state.split();
    state.write("Deposit");
    state.indent(1);
    state.indent(1);
    state.select(1);
    state.indent(1);
    state.change(0, { isChecked: true });

    expect(read(state).lines).toEqual([
        { type: "todo", value: { isChecked: true }, depth: 0, text: "Venue" },
        { type: "todo", value: { isChecked: false }, depth: 1, text: "Deposit" },
    ]);
});

test("toggle bold over a selection", () => {
    // bold a word, then unbold half of it
    const { state } = edit();
    state.write("Ship it now");
    state.select(5, 7);
    state.toggle(TextType.bold);
    const bolded = state.current()[0]?.spans;
    state.select(5, 6);
    state.toggle(TextType.bold);

    expect([bolded, state.current()[0]?.spans]).toEqual([
        [{ text: "Ship " }, { text: "it", marks: { bold: true } }, { text: " now" }],
        [{ text: "Ship i" }, { text: "t", marks: { bold: true } }, { text: " now" }],
    ]);
});

test("select an embed before erasing it", () => {
    // embed a page after a line, write in the line it opens, then erase back from its start
    const { state } = edit();
    const page = {
        packageId: "package-01a1075a-34ee-7343-832f-9faf3e1c456c",
        type: "page",
        scope: "launch",
        id: "brief",
    };
    state.write("Plan");
    state.split();
    state.turn({ type: "embed", value: { object: page, view: null } });
    state.write("Next");
    state.select(state.start(state.lineAt(state.length())));
    state.erase("backward");
    const selected = state.selected();
    state.erase("backward");

    expect([selected, read(state)]).toEqual([
        { anchor: 6, head: 6, kind: "blocks" },
        {
            lines: [
                { type: "paragraph", value: null, depth: 0, text: "Plan" },
                { type: "paragraph", value: null, depth: 0, text: "Next" },
            ],
            selection: { anchor: 6, head: 6, kind: "text" },
        },
    ]);
});

test("type in a mark toggled at the caret", () => {
    // turn bold on at the caret, type, then turn it off and type more
    const { state } = edit();
    state.write("Ship ");
    state.toggle(TextType.bold);
    state.write("it");
    state.toggle(TextType.bold);
    state.write(" now");

    expect(state.current()[0]?.spans).toEqual([
        { text: "Ship " },
        { text: "it", marks: { bold: true } },
        { text: " now" },
    ]);
});

test("move the caret with edits elsewhere", () => {
    // place the caret after a word, then let the text change before it and around it
    const { state, text } = edit();
    state.write("Ship it");
    state.select(4);
    text.edit((transaction) => transaction.change({ from: 0, to: 0, insert: "Go " }));
    const inserted = state.selected();
    text.edit((transaction) => transaction.change({ from: 3, to: 7, insert: "" }));

    expect([inserted, read(state)]).toEqual([
        { anchor: 7, head: 7, kind: "text" },
        {
            lines: [{ type: "paragraph", value: null, depth: 0, text: "Go  it" }],
            selection: { anchor: 3, head: 3, kind: "text" },
        },
    ]);
});

test("type a formula between dollar signs", () => {
    // type a formula, an amount and a formula after an opening parenthesis
    const { state } = edit();
    for (const key of "Costs $c_i \\ge 0$ for $5 or $ 6 ($x$)".split("")) {
        state.write(key);
    }

    expect(state.current()[0]?.spans).toEqual([
        { text: "Costs " },
        { node: { type: "math", value: "c_i \\ge 0" } },
        { text: " for $5 or $ 6 (" },
        { node: { type: "math", value: "x" } },
        { text: ")" },
    ]);
});

test("open a formula by Backspace", () => {
    // type a formula, open it, extend its TeX and close it
    const { state } = edit();
    for (const key of "Area $x$".split("")) {
        state.write(key);
    }
    state.erase("backward");
    const opened = state.current()[0]?.spans;
    for (const key of "^2$".split("")) {
        state.write(key);
    }

    expect([opened, state.current()[0]?.spans]).toEqual([
        [{ text: "Area $x" }],
        [{ text: "Area " }, { node: { type: "math", value: "x^2" } }],
    ]);
});

test("mark text by Markdown characters", () => {
    // type bold, italic, strike and code by their characters, and plain text after each
    const { state } = edit();
    for (const key of "**Ship** it _now_, ~~later~~ or `soon` x*y*".split("")) {
        state.write(key);
    }

    expect(state.current()[0]?.spans).toEqual([
        { text: "Ship", marks: { bold: true } },
        { text: " it " },
        { text: "now", marks: { italic: true } },
        { text: ", " },
        { text: "later", marks: { strike: true } },
        { text: " or " },
        { text: "soon", marks: { code: true } },
        { text: " x*y*" },
    ]);
});

test("write and remove a divider", () => {
    // type dashes and a line after them, then erase back over the divider
    const { state } = edit();
    state.write("Plan");
    state.split();
    for (const key of "---Ship") {
        state.write(key);
    }
    const written = read(state);
    state.select(state.start(state.lineAt(state.from())));
    state.erase("backward");
    const selected = state.selected();
    state.erase("backward");

    expect([written.lines, selected, read(state).lines]).toEqual([
        [
            { type: "paragraph", value: null, depth: 0, text: "Plan" },
            { type: "divider", value: null, depth: 0, text: "" },
            { type: "paragraph", value: null, depth: 0, text: "Ship" },
        ],
        { anchor: 6, head: 6, kind: "blocks" },
        [
            { type: "paragraph", value: null, depth: 0, text: "Plan" },
            { type: "paragraph", value: null, depth: 0, text: "Ship" },
        ],
    ]);
});

test("duplicate and remove lines", () => {
    // write a heading and a line with a bold word, duplicate both, then remove the copies
    const { state } = edit();
    state.turn({ type: "heading", value: { level: 1, isToggle: false } });
    state.write("Plan");
    state.split();
    state.write("Ship ");
    state.toggle(TextType.bold);
    state.write("it");
    state.select(1, state.length());
    state.duplicate();
    const duplicated = state.current().map(({ type, spans }) => ({ type, spans }));
    state.remove();

    expect([duplicated, read(state)]).toEqual([
        [
            { type: "heading", spans: [{ text: "Plan" }] },
            {
                type: "paragraph",
                spans: [{ text: "Ship " }, { text: "it", marks: { bold: true } }],
            },
            { type: "heading", spans: [{ text: "Plan" }] },
            {
                type: "paragraph",
                spans: [{ text: "Ship " }, { text: "it", marks: { bold: true } }],
            },
        ],
        {
            lines: [
                { type: "heading", value: { level: 1, isToggle: false }, depth: 0, text: "Plan" },
                { type: "paragraph", value: null, depth: 0, text: "Ship it" },
            ],
            selection: { anchor: 13, head: 13, kind: "text" },
        },
    ]);
});

test("move a line up and down", () => {
    // write three lines, then move the middle one up and the first one down twice
    const { state } = edit();
    state.write("one");
    state.split();
    state.write("two");
    state.split();
    state.write("six");
    state.select(state.start(state.lineAt(5)) + 1);
    state.move(-1);
    const up = read(state);
    state.move(1);
    state.move(1);

    expect([up, read(state)]).toEqual([
        {
            lines: [
                { type: "paragraph", value: null, depth: 0, text: "two" },
                { type: "paragraph", value: null, depth: 0, text: "one" },
                { type: "paragraph", value: null, depth: 0, text: "six" },
            ],
            selection: { anchor: 2, head: 2, kind: "text" },
        },
        {
            lines: [
                { type: "paragraph", value: null, depth: 0, text: "one" },
                { type: "paragraph", value: null, depth: 0, text: "six" },
                { type: "paragraph", value: null, depth: 0, text: "two" },
            ],
            selection: { anchor: 10, head: 10, kind: "text" },
        },
    ]);
});

test("select a line, then all lines", () => {
    // select all twice from inside a line, then move the caret
    const { state } = edit();
    state.write("Plan");
    state.split();
    state.write("Ship");
    state.select(state.length() - 1);
    state.selectAll();
    const line = state.selected();
    state.selectAll();
    const all = state.selected();
    state.select(1);

    expect([line, all, state.selected().kind]).toEqual([
        { anchor: 6, head: 10, kind: "text" },
        { anchor: 1, head: 10, kind: "blocks" },
        "text",
    ]);
});

test("indent selected list items", () => {
    // write three items, then indent the last two together, and outdent them again
    const { state } = edit();
    state.write("-");
    state.write(" ");
    state.write("one");
    state.split();
    state.write("two");
    state.split();
    state.write("six");
    state.selectBlocks(1, 2);
    state.indent(1);
    const indented = read(state).lines.map(({ value, depth }) => [value, depth]);
    state.indent(-1);

    expect([indented, read(state).lines.map(({ value, depth }) => [value, depth])]).toEqual([
        [
            [{ style: "bullet" }, 0],
            [{ style: "bullet" }, 1],
            [{ style: "bullet" }, 1],
        ],
        [
            [{ style: "bullet" }, 0],
            [{ style: "bullet" }, 0],
            [{ style: "bullet" }, 0],
        ],
    ]);
});

test("indent code rows", () => {
    // write a function's first rows, breaking after the indented one
    const { state, text } = edit(PLAIN_TEXT, "code");
    state.write("function go() {");
    state.split();
    state.indent(1);
    state.write("ship();");
    state.split();
    state.write("test();");
    const written = state.characters(0, text.read().length);

    // take a tab off both indented rows, then put it back on the first
    state.select(16, written.length);
    state.indent(-1);
    const outdented = state.characters(0, text.read().length);
    state.select(16);
    state.indent(1);
    const indented = state.characters(0, text.read().length);
    expect({ written, outdented, indented, selection: state.selected() }).toEqual({
        written: "function go() {\n\tship();\n\ttest();",
        outdented: "function go() {\nship();\ntest();",
        indented: "function go() {\n\tship();\ntest();",
        selection: { anchor: 17, head: 17, kind: "text" },
    });
});

test("copy and paste across chunks", () => {
    // fill a text past several chunks with nested blocks of many types
    const section = [
        "## Launch **plan**",
        "",
        "Ship it _soon_ with the first ten teams.",
        "",
        "- [x] Book the venue",
        "  - Call ahead",
        "- [ ] Send the agenda",
        "",
        "> [!TIP]",
        "> Invite early",
        "",
        "```ts",
        "run();",
        "```",
    ].join("\n");
    const { state: source } = edit();
    source.paste(Markdown.parse(Array.from({ length: 30 }, () => section).join("\n\n")));

    // copy ranges at many offsets, paste each into an empty text and copy it whole
    const changed: number[] = [];
    for (let from = 1; from < source.length(); from += 211) {
        source.select(from, Math.min(from + 400, source.length()));
        const copied = source.copy();
        const { state: target } = edit();
        target.paste(copied);
        target.selectBlocks(0, target.current().length - 1);
        if (JSON.stringify(unkeyed(target.copy())) !== JSON.stringify(unkeyed(copied))) {
            changed.push(from);
        }
    }

    expect([source.length() > 4 * CHUNK_CHARACTERS, changed]).toEqual([true, []]);
});

/** Read blocks without their keys, which a paste makes anew. */
function unkeyed(blocks: readonly TextBlock[]): unknown[] {
    return blocks.map(({ type, value, spans, blocks: inner }) => [
        type,
        value,
        spans,
        unkeyed(inner),
    ]);
}
