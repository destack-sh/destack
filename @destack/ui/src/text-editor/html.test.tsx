import { expect, test } from "@destack/test";
import { RICH_TEXT, TextBlock, TextSchema } from "@destack/object";
import { Html } from "./html.ts";

/** The rich text schema the lines fit. */
const SCHEMA = TextSchema.of(...RICH_TEXT);

/** Read HTML as the lines of rich text it pastes as. */
function paste(html: string) {
    const document = new DOMParser().parseFromString(html, "text/html");

    return SCHEMA.split(SCHEMA.flatten(Html.parse(document.body)));
}

/** Read lines as the blocks they nest into. */
function nested(lines: ReturnType<typeof paste>): TextBlock[] {
    return TextBlock.nested(lines.map((line, index) => ({ ...line, key: String(index) })));
}

test("write lines as HTML and read them back", () => {
    // write every block type and mark, nested lists, quote lines and code with its spaces
    const lines = [
        {
            type: "heading",
            value: { level: 2, isToggle: false },
            depth: 0,
            spans: [{ text: "Launch <plan>" }],
        },
        {
            type: "paragraph",
            value: null,
            depth: 0,
            spans: [
                { text: "Ship " },
                { text: "the", marks: { bold: true, italic: true } },
                { text: " " },
                { text: "beta", marks: { underline: true, strike: true } },
                { text: " with " },
                { text: "bun", marks: { code: true } },
                { text: " to " },
                { text: "teams", marks: { link: { href: "https://example.com/?a=1&b=2" } } },
                { text: "\nsoon" },
            ],
        },
        { type: "list", value: { style: "bullet" }, depth: 0, spans: [{ text: "Invite" }] },
        { type: "list", value: { style: "bullet" }, depth: 1, spans: [{ text: "Write" }] },
        {
            type: "list",
            value: { style: "number", start: 1 },
            depth: 0,
            spans: [{ text: "First" }],
        },
        { type: "todo", value: { isChecked: true }, depth: 0, spans: [{ text: "Pick" }] },
        { type: "todo", value: { isChecked: false }, depth: 1, spans: [{ text: "Book" }] },
        { type: "quote", value: null, depth: 0, spans: [{ text: "Small" }] },
        { type: "quote", value: null, depth: 0, spans: [{ text: "and early" }] },
        {
            type: "codeBlock",
            value: { language: "ts" },
            depth: 0,
            spans: [{ text: "a < b\n  && c" }],
        },
        { type: "divider", value: null, depth: 0, spans: [] },
        { type: "toggle", value: null, depth: 0, spans: [{ text: "More" }] },
        { type: "paragraph", value: null, depth: 1, spans: [{ text: "Inside" }] },
        {
            type: "table",
            value: {
                columns: [
                    { id: "column-0", width: null, align: "start", background: null },
                    { id: "column-1", width: null, align: "start", background: null },
                ],
                hasHeaderRow: true,
                hasHeaderColumn: false,
            },
            depth: 0,
            spans: [],
        },
        { type: "tableRow", value: { background: null }, depth: 1, spans: [] },
        cellOf("column-0", "Name"),
        cellOf("column-1", "Due"),
        {
            type: "image",
            value: { source: "https://example.com/a.png", alternative: "A" },
            depth: 0,
            spans: [],
        },
    ];

    expect(paste(Html.stringify(nested(lines)))).toEqual(lines);
});

test("read a document copied from a word processor", () => {
    // read weights and slants from styles; a normal weight on an outer element leaves text plain
    const html = [
        '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">',
        '<p dir="ltr"><span style="font-weight:700;">Bold</span><span style="font-weight:400;"> plain</span></p>',
        '<ul><li dir="ltr"><p dir="ltr"><span style="font-style:italic;">item</span></p></li></ul>',
        '<h1><span style="text-decoration:underline">Title</span></h1>',
        "</b>",
    ].join("\n");

    expect(paste(html)).toEqual([
        {
            type: "paragraph",
            value: null,
            depth: 0,
            spans: [{ text: "Bold", marks: { bold: true } }, { text: " plain" }],
        },
        {
            type: "list",
            value: { style: "bullet" },
            depth: 0,
            spans: [{ text: "item", marks: { italic: true } }],
        },
        {
            type: "heading",
            value: { level: 1, isToggle: false },
            depth: 0,
            spans: [{ text: "Title", marks: { underline: true } }],
        },
    ]);
});

test("read task lists, tables, images and loose text", () => {
    // read checkboxes as todos, a table by rows, and text between blocks
    const html = [
        '<ul class="contains-task-list"><li><input type="checkbox" checked disabled> Done',
        '<ul><li><input type="checkbox"> Nested</li></ul></li></ul>',
        "loose <i>text</i>",
        "<table><tr><th>Name</th><th>Due</th></tr><tr><td>Venue</td><td>May</td></tr></table>",
        "<p>  </p><script>ignored()</script><img src='x.png'>",
    ].join("\n");

    expect(paste(html)).toEqual([
        { type: "todo", value: { isChecked: true }, depth: 0, spans: [{ text: "Done" }] },
        { type: "todo", value: { isChecked: false }, depth: 1, spans: [{ text: "Nested" }] },
        {
            type: "paragraph",
            value: null,
            depth: 0,
            spans: [{ text: "loose " }, { text: "text", marks: { italic: true } }],
        },
        {
            type: "table",
            value: {
                columns: [
                    { id: "column-0", width: null, align: "start", background: null },
                    { id: "column-1", width: null, align: "start", background: null },
                ],
                hasHeaderRow: true,
                hasHeaderColumn: false,
            },
            depth: 0,
            spans: [],
        },
        { type: "tableRow", value: { background: null }, depth: 1, spans: [] },
        cellOf("column-0", "Name"),
        cellOf("column-1", "Due"),
        { type: "tableRow", value: { background: null }, depth: 1, spans: [] },
        cellOf("column-0", "Venue"),
        cellOf("column-1", "May"),
        {
            type: "image",
            value: { source: "x.png", alternative: "" },
            depth: 0,
            spans: [],
        },
    ]);
});

test("read lists beside their items, loose text in a toggle and rows in a cell", () => {
    const html = [
        "<ul><li><p>One</p></li><ul><li><p>Nested</p></li></ul><li>Two</li></ul>",
        "<details><summary>More</summary>Loose <b>text</b></details>",
        "<table><tr><td><p>First</p><p>Second</p></td></tr></table>",
    ].join("\n");
    const list = { type: "list", value: { style: "bullet" } };

    expect(paste(html)).toEqual([
        { ...list, depth: 0, spans: [{ text: "One" }] },
        { ...list, depth: 1, spans: [{ text: "Nested" }] },
        { ...list, depth: 0, spans: [{ text: "Two" }] },
        { type: "toggle", value: null, depth: 0, spans: [{ text: "More" }] },
        {
            type: "paragraph",
            value: null,
            depth: 1,
            spans: [{ text: "Loose " }, { text: "text", marks: { bold: true } }],
        },
        {
            type: "table",
            value: {
                columns: [{ id: "column-0", width: null, align: "start", background: null }],
                hasHeaderRow: false,
                hasHeaderColumn: false,
            },
            depth: 0,
            spans: [],
        },
        { type: "tableRow", value: { background: null }, depth: 1, spans: [] },
        cellOf("column-0", "First\nSecond"),
    ]);
});

test("write an icon as an image in its line and read it back", () => {
    const html = '<p>Meet <img src="icon:calendar" alt="calendar"> on Friday</p>';
    const spans = [
        { text: "Meet " },
        { node: { type: "icon", value: "calendar" } },
        { text: " on Friday" },
    ];

    // expect one paragraph, and the same HTML from it
    expect(paste(html)).toEqual([{ type: "paragraph", value: null, depth: 0, spans }]);
    expect(Html.stringify(nested(paste(html)))).toEqual(html);
});

/** Write a table cell's line in a column, with text. */
function cellOf(column: string, text: string): ReturnType<typeof paste>[number] {
    return { type: "tableCell", value: { column, background: null }, depth: 2, spans: [{ text }] };
}
