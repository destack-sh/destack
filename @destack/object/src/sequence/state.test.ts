import { expect, test } from "@destack/test";
import { nth, present } from "@destack/schema";
import { RICH_TEXT, TextType, TextValue } from "./rich.ts";
import { Markdown } from "../markdown/markdown.ts";
import type { TextBlock } from "./block.ts";
import type { TextSpan } from "./mark.ts";
import { CHUNK_CHARACTERS } from "./rope.ts";
import { PLAIN_TEXT, type TextContent, TextSchema } from "./schema.ts";
import { LocalTextBuffer } from "./buffer.ts";
import { TextRope } from "./rope.ts";
import { TextState } from "./state.ts";
import type { TextBuffer } from "./buffer.ts";
import { Call } from "@destack/sync";

/** A new table of three columns and three rows, as the slash menu inserts it. */
const TABLE: readonly TextSpan[] = [
    {
        node: {
            type: "table",
            value: {
                columns: ["a", "b", "c"].map((id) => ({
                    id,
                    width: null,
                    align: "start",
                    background: null,
                })),
                hasHeaderRow: true,
                hasHeaderColumn: false,
            },
            depth: 0,
        },
    },
    ...[0, 1, 2].flatMap((): TextSpan[] => [
        { node: { type: "tableRow", value: { background: null }, depth: 1 } },
        ...["a", "b", "c"].map((column): TextSpan => ({
            node: { type: "tableCell", value: { column, background: null }, depth: 2 },
        })),
    ]),
];

/** Edit an empty text of a schema, rich text by default. */
function edit(
    schema = TextSchema.of(...RICH_TEXT),
    lineContent: TextContent = "text",
): { readonly state: TextState; readonly text: LocalTextBuffer } {
    // offer every rich text type
    const text = new LocalTextBuffer(schema);
    const state = new TextState(text, lineContent);
    state.offer(new Set(RICH_TEXT.map((type) => type.name)));

    return { state, text };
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

/** Read a state's lines as types, depths and text. */
function outline(state: TextState): string[] {
    return read(state).lines.map(
        ({ type, depth, text }) => `${"  ".repeat(depth)}${type}${text === "" ? "" : ` ${text}`}`,
    );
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

test("place the start of the text at its first line's start", () => {
    // write a heading, whose marker starts the text, then select the text's start
    const { state } = edit();
    for (const character of "# Plan") {
        state.write(character);
    }
    state.select(0);
    const first = state.start(state.lineAt(0));

    // expect the caret after the first line's marker, inside its text
    expect([state.selected(), first]).toEqual([{ anchor: first, head: first, kind: "text" }, 1]);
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

test("turn a task box into a todo", () => {
    // write each task box at a paragraph's start, then a bracket inside text
    const lines = ["[] Venue", "[ ] Deposit", "[x] Date", "Book [] now"].map((written) => {
        const { state } = edit();
        for (const character of written) {
            state.write(character);
        }

        return read(state).lines[0];
    });

    expect(lines).toEqual([
        { type: "todo", value: { isChecked: false }, depth: 0, text: "Venue" },
        { type: "todo", value: { isChecked: false }, depth: 0, text: "Deposit" },
        { type: "todo", value: { isChecked: true }, depth: 0, text: "Date" },
        { type: "paragraph", value: null, depth: 0, text: "Book [] now" },
    ]);
});

test("check and uncheck the selected todos", () => {
    // write two todos and a paragraph, select them all, then check twice
    const { state } = edit();
    for (const character of "- [ ] Venue") {
        state.write(character);
    }
    state.split();
    state.write("Deposit");
    state.split();
    state.turn({ type: "paragraph", value: null });
    state.write("Notes");
    state.select(0, state.length());
    const todos = state.todos();
    state.check();
    const checked = read(state).lines.map((line) => line.value);
    state.check();

    expect([todos, checked, read(state).lines.map((line) => line.value)]).toEqual([
        [0, 1],
        [{ isChecked: true }, { isChecked: true }, null],
        [{ isChecked: false }, { isChecked: false }, null],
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
    state.turn({
        type: "embed",
        value: { object: page, layout: null, width: null, align: "start" },
    });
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

test("insert block lines above a line the caret starts", () => {
    // put the caret at the start of a written line, then insert an embed there
    const { state } = edit();
    const page = {
        packageId: "package-01a1075a-34ee-7343-832f-9faf3e1c456c",
        type: "page",
        scope: "launch",
        id: "brief",
    };
    state.write("Plan");
    state.split();
    state.write("Notes");
    state.select(state.start(state.lineAt(state.length())));
    const embed = {
        type: "embed",
        value: { object: page, layout: null, width: null, align: "start" },
        depth: 0,
    };
    state.insert([{ node: embed }]);

    expect(read(state)).toEqual({
        lines: [
            { type: "paragraph", value: null, depth: 0, text: "Plan" },
            { type: "embed", value: embed.value, depth: 0, text: "" },
            { type: "paragraph", value: null, depth: 0, text: "Notes" },
        ],
        selection: { anchor: 7, head: 7, kind: "text" },
    });
});

test("insert an embed where it was asked for, the caret staying", () => {
    // anchor an empty line's caret, then type there before the embed arrives
    const { state } = edit();
    const page = {
        packageId: "package-01a1075a-34ee-7343-832f-9faf3e1c456c",
        type: "page",
        scope: "launch",
        id: "brief",
    };
    state.write("Plan");
    state.split();
    const asked = state.edges.head;
    state.write("Notes");
    const embed = {
        type: "embed",
        value: { object: page, layout: null, width: null, align: "start" },
        depth: 0,
    };
    state.insertAt(asked, [{ node: embed }]);

    expect(read(state)).toEqual({
        lines: [
            { type: "paragraph", value: null, depth: 0, text: "Plan" },
            { type: "embed", value: embed.value, depth: 0, text: "" },
            { type: "paragraph", value: null, depth: 0, text: "Notes" },
        ],
        selection: { anchor: 12, head: 12, kind: "text" },
    });
});

test("remove an embed by key, the caret staying in the text after it", () => {
    // insert an embed between two lines, then type after it
    const { state } = edit();
    const page = {
        packageId: "package-01a1075a-34ee-7343-832f-9faf3e1c456c",
        type: "page",
        scope: "launch",
        id: "brief",
    };
    state.write("Plan");
    state.split();
    const asked = state.edges.head;
    state.write("Notes");
    const embed = {
        type: "embed",
        value: { object: page, layout: null, width: null, align: "start" },
        depth: 0,
    };
    state.insertAt(asked, [{ node: embed }]);
    const { key } = nth(state.current(), 1);

    // remove it, then remove it again as a second refusal would
    state.removeAt(key);
    state.removeAt(key);

    // find the two lines, the caret still after "Notes"
    expect(read(state)).toEqual({
        lines: [
            { type: "paragraph", value: null, depth: 0, text: "Plan" },
            { type: "paragraph", value: null, depth: 0, text: "Notes" },
        ],
        selection: { anchor: 11, head: 11, kind: "text" },
    });
});

test("remove an embed that opens the text, the caret staying in the text after it", () => {
    // insert an embed before the first line, then type after it
    const { state } = edit();
    const page = {
        packageId: "package-01a1075a-34ee-7343-832f-9faf3e1c456c",
        type: "page",
        scope: "launch",
        id: "brief",
    };
    const asked = state.edges.head;
    state.write("Notes");
    const embed = {
        type: "embed",
        value: { object: page, layout: null, width: null, align: "start" },
        depth: 0,
    };
    state.insertAt(asked, [{ node: embed }]);
    const { key } = nth(state.current(), 0);

    // remove it
    state.removeAt(key);

    // find the one line, the caret still after "Notes"
    expect(read(state)).toEqual({
        lines: [{ type: "paragraph", value: null, depth: 0, text: "Notes" }],
        selection: { anchor: 6, head: 6, kind: "text" },
    });
});

test("link a typed address", () => {
    // type an address before a space, one with a full stop before Enter, and one in code
    const { state } = edit();
    state.write("See https://destack.sh/a_b");
    state.write(" ");
    state.write("or (http://destack.app).");
    state.split();
    state.turn({ type: "codeBlock", value: { language: null } });
    state.write("https://destack.sh");
    state.write(" ");

    expect(state.current().map(({ spans }) => spans)).toEqual([
        [
            { text: "See " },
            { text: "https://destack.sh/a_b", marks: { link: { href: "https://destack.sh/a_b" } } },
            { text: " or (" },
            { text: "http://destack.app", marks: { link: { href: "http://destack.app" } } },
            { text: ")." },
        ],
        [{ text: "https://destack.sh " }],
    ]);
});

test("write into a new toggle and leave it", () => {
    // give a toggle a title and two lines inside, then leave it with Enter on an empty line
    const { state } = edit();
    state.turn({ type: "toggle", value: null });
    state.write("Packing");
    const opened = state.split()?.type;
    state.write("Tent");
    state.split();
    state.write("Stove");
    state.split();
    state.split();
    state.write("Route");

    expect({ opened, lines: read(state).lines }).toEqual({
        opened: "toggle",
        lines: [
            { type: "toggle", value: null, depth: 0, text: "Packing" },
            { type: "paragraph", value: null, depth: 1, text: "Tent" },
            { type: "paragraph", value: null, depth: 1, text: "Stove" },
            { type: "paragraph", value: null, depth: 0, text: "Route" },
        ],
    });
});

test("write and paste into a column from its own line", () => {
    // place two columns, then write at the first one's line and paste at the second one's
    const { state } = edit();
    state.insert([
        { node: { type: "columns", value: null, depth: 0 } },
        { node: { type: "column", value: null, depth: 1 } },
        { node: { type: "paragraph", value: null, depth: 2 } },
        { node: { type: "column", value: null, depth: 1 } },
        { node: { type: "paragraph", value: null, depth: 2 } },
    ]);
    const at = (index: number) => state.start(nth(state.current(), index));
    state.select(at(1));
    state.write("Tent");
    state.select(at(3));
    state.insert([{ text: "Stove" }]);

    expect(read(state).lines).toEqual([
        { type: "columns", value: null, depth: 0, text: "" },
        { type: "column", value: null, depth: 1, text: "" },
        { type: "paragraph", value: null, depth: 2, text: "Tent" },
        { type: "column", value: null, depth: 1, text: "" },
        { type: "paragraph", value: null, depth: 2, text: "Stove" },
    ]);
});

test("quote by a sign and a space, and leave indented code", () => {
    // type a quote, then code whose last rows are only indented
    const { state } = edit();
    for (const character of "> Go") {
        state.write(character);
    }
    state.split();
    state.turn({ type: "codeBlock", value: { language: null } });
    state.write("if (a)\n    b();");
    state.split();
    state.split();
    state.split();
    state.write("After");

    expect(outline(state)).toEqual(["quote Go", "codeBlock if (a)\n    b();", "paragraph After"]);
});

test("mark and unmark blocks around code", () => {
    // select a paragraph, code and another paragraph as blocks
    const { state } = edit();
    state.write("Plan");
    state.split();
    state.turn({ type: "codeBlock", value: { language: null } });
    state.write("ship()");
    state.openBelow(1);
    state.write("Go");
    state.selectBlocks(0, 2);
    const written = state.current().map(({ spans }) => spans);

    // mark the text alone, then take the mark off again
    state.toggle(TextType.bold);
    expect(state.current().map(({ spans }) => spans)).toEqual([
        [{ text: "Plan", marks: { bold: true } }],
        [{ text: "ship()" }],
        [{ text: "Go", marks: { bold: true } }],
    ]);
    state.toggle(TextType.bold);
    expect(state.current().map(({ spans }) => spans)).toEqual(written);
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

test("write below a line without text", () => {
    // put the caret on a divider alone, then type
    const { state } = edit();
    state.insert([{ node: { type: "divider", value: null, depth: 0 } }]);
    state.select(state.start(state.lineAt(0)));
    state.write("After");

    expect(outline(state)).toEqual(["divider", "paragraph After"]);
});

test("leave code by Enter after two empty rows", () => {
    // write code, break two rows, then leave it by the third Enter
    const { state } = edit();
    state.turn({ type: "codeBlock", value: { language: null } });
    state.write("let a");
    state.split();
    state.split();
    state.split();
    state.write("After");

    expect(outline(state)).toEqual(["codeBlock let a", "paragraph After"]);
});

test("find the link around a caret", () => {
    // write a link with a bold word between plain text
    const { state } = edit();
    state.paste(Markdown.parse("See [the **plan** now](https://destack.app) today"));
    const start = state.start(state.lineAt(0));
    const found = [3, 4, 5, 10, 16, 17, 18].map((at) => state.linkAt(start + at));

    // expect it inside its text only, its edges left out
    const link = { from: start + 4, to: start + 16, href: "https://destack.app" };
    expect(found).toEqual([undefined, undefined, link, link, undefined, undefined, undefined]);
});

test("write block marks in a cell as text", () => {
    // mention someone in a cell, then type on, a heading's mark and a fence after breaks
    const { state } = edit();
    state.paste(Markdown.parse("| Day | Plan |\n| --- | --- |\n| Fri | Rest |"));
    const cell = present(
        state.current().find(({ type }) => type === "tableCell"),
        "the first cell",
    );
    const start = state.start(cell);
    state.select(start, state.end(state.lineIndex(start)));
    state.erase("backward");
    state.put({
        type: "mention",
        value: { packageId: "p", type: "user", scope: "universe", id: "ada" },
    });
    for (const character of " x") {
        state.write(character);
    }
    const mentioned = state.from() - start;
    state.select(start, state.from());
    for (const character of "# a") {
        state.write(character);
    }
    state.select(start, state.from());
    for (const character of "```ts") {
        state.write(character);
    }
    state.split();

    expect([mentioned, outline(state)]).toEqual([
        3,
        [
            "table",
            "  tableRow",
            "    tableCell ```ts\n",
            "    tableCell Plan",
            "  tableRow",
            "    tableCell Fri",
            "    tableCell Rest",
        ],
    ]);
});

test("start code by a fence and Enter", () => {
    // type a fence with a language, then a line in it
    const { state } = edit();
    for (const character of "```ts") {
        state.write(character);
    }
    state.split();
    state.write("let a");

    expect(read(state).lines).toEqual([
        { type: "codeBlock", value: { language: "ts" }, depth: 0, text: "let a" },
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

test("turn a line into a menu's block, storing only its node", () => {
    // write a line, then turn it into a heading split from its spans, as the slash menu does
    const { state, text } = edit();
    state.write("Plan");
    const schema = TextSchema.of(...RICH_TEXT);
    const [heading] = schema.split([
        { node: { type: "heading", value: { level: 1, isToggle: false }, depth: 0 } },
    ]);
    state.turn(present(heading, "the heading"));

    // expect the stored node without the line's spans, as the text call takes it
    expect(text.read().read().spans(schema)).toEqual([
        { node: { type: "heading", value: { level: 1, isToggle: false }, depth: 0 } },
        { text: "Plan" },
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

test("move a line with its marks", () => {
    // mark a word in each of two lines, then move the second line up
    const { state } = edit();
    state.write("Book train");
    state.split();
    state.write("Call hotel");
    const lines = state.current();
    const book = state.start(nth(lines, 0));
    const call = state.start(nth(lines, 1));
    state.select(book + 5, book + 10);
    state.toggle(TextType.italic);
    state.select(call + 5, call + 10);
    state.toggle(TextType.underline);
    const marked = state.current().map((line) => line.spans);
    state.select(call + 1);
    state.move(-1);

    expect([marked, state.current().map((line) => line.spans)]).toEqual([
        [
            [{ text: "Book " }, { text: "train", marks: { italic: true } }],
            [{ text: "Call " }, { text: "hotel", marks: { underline: true } }],
        ],
        [
            [{ text: "Call " }, { text: "hotel", marks: { underline: true } }],
            [{ text: "Book " }, { text: "train", marks: { italic: true } }],
        ],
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

test("select all of an empty text or a title as text", () => {
    // select all twice in an empty text that takes blocks, then in a title that takes none
    const { state } = edit();
    state.offer(new Set(["paragraph", "heading"]));
    state.selectAll();
    state.selectAll();
    const empty = state.selected().kind;
    state.offer(new Set());
    state.write("Plan");
    state.selectAll();
    state.selectAll();
    const title = state.selected().kind;
    state.write("Ship");

    expect([empty, title, outline(state)]).toEqual(["text", "text", ["paragraph Ship"]]);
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

test("insert a table and step through its cells", () => {
    // insert a table, write the header, then step past the last cell
    const { state } = edit();
    state.insert(TABLE);
    state.write("Name");
    state.indent(1);
    state.write("Role");
    state.indent(1);
    state.write("Team");
    const last = present(state.table(), "a table").cell(2, 2);
    state.select(state.start(nth(state.current(), present(last, "the last cell"))));
    state.indent(1);

    expect([outline(state), state.table()?.rows.length]).toEqual([
        [
            "table",
            "  tableRow",
            "    tableCell Name",
            "    tableCell Role",
            "    tableCell Team",
            "  tableRow",
            "    tableCell",
            "    tableCell",
            "    tableCell",
            "  tableRow",
            "    tableCell",
            "    tableCell",
            "    tableCell",
            "  tableRow",
            "    tableCell",
            "    tableCell",
            "    tableCell",
        ],
        4,
    ]);
});

test("add and remove table columns", () => {
    // add a column after the first, then remove the first
    const { state } = edit();
    state.insert(TABLE);
    state.write("x");
    state.table()?.addColumn("after", "d", state);
    const added = present(state.table(), "a table");
    state.table()?.removeColumns(state);
    const removed = present(state.table(), "a table");

    expect([
        added.value.columns.map(({ id }) => id),
        added.rows.map((row) => row.cells.size),
        removed.value.columns.length,
        removed.rows.map((row) => row.cells.size),
        outline(state).filter((line) => line.includes("x")),
    ]).toEqual([["a", "d", "b", "c"], [4, 4, 4], 3, [3, 3, 3], []]);
});

test("duplicate a table row and column, then clear a cell", () => {
    // fill the first row, copy it, copy the first column, then clear the first cell
    const { state } = edit();
    state.insert(TABLE);
    state.write("Name");
    state.indent(1);
    state.write("Role");
    state.indent(1);
    state.write("Team");
    state.table()?.duplicateRows(state);
    const first = present(present(state.table(), "a table").cell(0, 0), "the first cell");
    state.select(state.start(nth(state.current(), first)));
    state.table()?.duplicateColumns(["d"], state);
    state.table()?.clear(state);
    const table = present(state.table(), "a table");

    // expect the copied row and column with their text, and the first cell empty
    expect([table.value.columns.map(({ id }) => id), outline(state).slice(0, 11)]).toEqual([
        ["a", "d", "b", "c"],
        [
            "table",
            "  tableRow",
            "    tableCell",
            "    tableCell Role",
            "    tableCell Team",
            "    tableCell Name",
            "  tableRow",
            "    tableCell Name",
            "    tableCell Role",
            "    tableCell Team",
            "    tableCell Name",
        ],
    ]);
});

test("move a table row and column", () => {
    // fill the first row, move it below the second, then move the last column first
    const { state } = edit();
    state.insert(TABLE);
    state.write("Name");
    state.indent(1);
    state.write("Role");
    state.indent(1);
    state.write("Team");
    present(state.table(), "a table").moveRow(0, 2, state);
    present(state.table(), "a table").moveColumn(2, 0, state);
    const table = present(state.table(), "a table");

    // expect the filled row second, and the columns in their new order
    expect([table.value.columns.map(({ id }) => id), outline(state).slice(0, 9)]).toEqual([
        ["c", "a", "b"],
        [
            "table",
            "  tableRow",
            "    tableCell",
            "    tableCell",
            "    tableCell",
            "  tableRow",
            "    tableCell Name",
            "    tableCell Role",
            "    tableCell Team",
        ],
    ]);
});

test("paint whole selected rows and columns", () => {
    // select the first row's cells, then the second column's cells
    const { state } = edit();
    state.insert(TABLE);
    const table = present(state.table(), "a table");
    const select = (from: readonly [number, number], to: readonly [number, number]) => {
        const first = present(table.cell(...from), "the first cell");
        const last = present(table.cell(...to), "the last cell");
        state.select(
            state.start(nth(state.current(), first)),
            state.start(nth(state.current(), last)),
        );
    };
    select([0, 0], [0, 2]);
    state.table()?.paint("red", state);
    select([0, 1], [2, 1]);
    state.table()?.paint("blue", state);
    const painted = present(state.table(), "a table");

    // expect the row and the column painted, and no cell storing a background of its own
    expect([
        painted.rows.map((row) => nth(state.current(), row.index).value),
        painted.value.columns.map(({ background }) => background),
        state
            .current()
            .filter((line) => line.type === "tableCell")
            .map((line) => line.value),
    ]).toEqual([
        [{ background: "red" }, { background: null }, { background: null }],
        [null, "blue", null],
        Array.from({ length: 3 }, () =>
            ["a", "b", "c"].map((column) => ({ column, background: null })),
        ).flat(),
    ]);

    // clear one cell of the column, which leaves the others blue
    select([1, 0], [1, 1]);
    const mixed = state.table()?.backgrounds(state);
    state.table()?.paint(null, state);
    const cleared = present(state.table(), "a table");
    expect([
        mixed,
        cleared.backgrounds(state),
        cleared.value.columns.map(({ background }) => background),
        cleared.rows.map((row) =>
            [...row.cells.values()].map(
                (index) => TextValue.tableCell.parse(nth(state.current(), index).value).background,
            ),
        ),
    ]).toEqual([
        new Set([null, "blue"]),
        new Set([null]),
        [null, null, null],
        [
            [null, "blue", null],
            [null, null, null],
            [null, "blue", null],
        ],
    ]);
});

test("mark the text of the selected cells alone", () => {
    // fill the first two rows, then toggle bold on the first column
    const { state } = edit();
    state.insert(TABLE);
    const grid = [
        ["Item", "Cost"],
        ["Venue", "4,000"],
    ];
    state.table()?.fill(grid, state);
    const table = present(state.table(), "a table");
    const start = (row: number) =>
        state.start(nth(state.current(), present(table.cell(row, 0), "the first cell")));
    const marked = () =>
        state
            .current()
            .filter((line) =>
                line.spans.some((span) => "text" in span && span.marks?.["bold"] === true),
            )
            .map((line) => line.spans.map((span) => ("text" in span ? span.text : "")).join(""));
    state.select(start(0), start(2));
    state.toggle(TextType.bold);
    const on = [marked(), state.isMarkedThroughout("bold")];
    state.toggle(TextType.bold);

    // expect the column bold, its empty cell aside, then plain
    expect([on, marked(), state.isMarkedThroughout("bold")]).toEqual([
        [["Item", "Venue"], true],
        [],
        false,
    ]);
});

test("indent lines with their nested blocks", () => {
    // write a toggle with a line in it, split the toggle's end, then indent the lines under a paragraph
    const { state } = edit();
    state.write("Intro");
    state.split();
    state.turn({ type: "toggle", value: null });
    state.write("More");
    state.split();
    state.indent(1);
    state.write("Inside");
    state.select(state.start(state.lineAt(8)) + 4);
    state.split();
    const split = outline(state);
    state.selectBlocks(1, 1);
    state.indent(1);

    expect([split, outline(state)]).toEqual([
        ["paragraph Intro", "toggle More", "  paragraph", "  paragraph Inside"],
        ["paragraph Intro", "  toggle More", "    paragraph", "    paragraph Inside"],
    ]);
});

test("send the change of another text with an edit", () => {
    // store a title and a body by a call each, recording what is sent
    const sent: string[][] = [];
    const open = (method: string, text: string) => {
        const local = new LocalTextBuffer(PLAIN_TEXT);
        local.replace(text);
        const send = (calls: readonly Call[]) => {
            sent.push(calls.map((call) => call.method));

            return local.send([]);
        };
        const call = Call.parse({
            type: { packageId: "package-01996ab0-0000-7000-8000-00000000c0de", type: "note" },
            method,
            input: {},
            release: "2026.9.0",
            edition: 1,
        });
        const buffer: TextBuffer = {
            schema: local.schema,
            end: local.end,
            read: () => local.read(),
            watch: (signal) => local.watch(signal),
            replace: (value) => local.replace(value),
            send,
            edit: (build, submit = send) => {
                local.edit(build);

                return submit([call]);
            },
        };

        return new TextState(buffer, "text");
    };
    const title = open("rename", "Hello world");
    const body = open("write", "");

    // move the title's end to the body, then type in the body alone
    const erase = () => {
        title.select(6, 11);
        title.erase("backward");
    };
    body.edit(() => body.insert([{ text: "world" }]), { text: title, change: erase });
    body.edit(() => body.insert([{ text: "!" }]));

    expect({
        texts: [title, body].map((state) => read(state).lines.map(({ text }) => text)),
        sent,
    }).toEqual({
        texts: [["Hello "], ["world!"]],
        sent: [["rename", "write"], ["write"]],
    });
});

test("put the caret after the last letter a refused edit leaves", () => {
    // read a text that drops its latest edits, as a store that refuses them
    const local = new LocalTextBuffer(TextSchema.of(...RICH_TEXT));
    let kept: TextRope | undefined;
    const state = new TextState({
        schema: local.schema,
        end: local.end,
        read: () => kept ?? local.read(),
        watch: (signal) => local.watch(signal),
        edit: (build, send) => local.edit(build, send),
        send: (calls) => local.send(calls),
        replace: (value) => local.replace(value),
    });

    // keep two letters and select over two more
    state.write("ab");
    const first = local.read();
    state.write("cd");
    const { anchor, head } = state.selected();
    state.select(anchor - 3, head);
    const typed = state.selected();

    // drop the last two letters, then every letter
    kept = first;
    const refused = { selection: state.selected(), head: state.edges.head };
    kept = new TextRope();

    expect({ typed, refused, emptied: state.selected() }).toEqual({
        typed: { anchor: first.length - 1, head: first.length + 2, kind: "text" },
        refused: {
            selection: { anchor: first.length - 1, head: first.length, kind: "text" },
            head: first.anchor(first.length),
        },
        emptied: { anchor: 0, head: 0, kind: "text" },
    });
});
