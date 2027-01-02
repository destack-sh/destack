import { expect, test } from "@destack/test";
import { TextBlock } from "./block.ts";
import { RICH_TEXT } from "./rich.ts";
import { TextSchema } from "./schema.ts";

/** The rich text schema. */
const SCHEMA = TextSchema.of(...RICH_TEXT);

/** Make a block with a type, text and nested blocks. */
function block(
    type: string,
    value: TextBlock["value"],
    text: string,
    blocks: TextBlock[] = [],
): TextBlock {
    return { key: type, type, value, spans: text === "" ? [] : [{ text }], blocks };
}

test("read the direction of blocks", () => {
    // mention a person in Hebrew before the text
    const mention = { node: { type: "mention", value: { type: "person", id: "person-נועה" } } };
    const mentioned = { ...block("paragraph", null, ""), spans: [mention, { text: " hi" }] };
    const cases: readonly (readonly TextBlock[])[] = [
        [block("paragraph", null, "Plan خطة")],
        [block("paragraph", null, "خطة Plan")],
        [block("paragraph", null, "1. 🎉 (תוכנית)")],
        [block("paragraph", null, "12:30 🎉 ?!")],
        [block("paragraph", null, "٣")],
        [],
        [mentioned],
        [block("quote", null, "", [block("paragraph", null, "خطة")])],
        [block("quote", null, "Plan", [block("paragraph", null, "خطة")])],
        [block("paragraph", null, "1"), block("paragraph", null, "خطة")],
    ];

    expect(cases.map((blocks) => TextBlock.direction(blocks))).toEqual([
        "ltr",
        "rtl",
        "rtl",
        undefined,
        undefined,
        undefined,
        "ltr",
        "rtl",
        "ltr",
        "rtl",
    ]);
});

test("flatten blocks to allowed spans", () => {
    // quote paragraphs, nest a list, accept an image, and drop unknown blocks and marks
    const blocks = [
        block("quote", null, "", [
            block("paragraph", null, "Small"),
            block("paragraph", null, "early"),
        ]),
        block("list", { style: "bullet" }, "one", [
            block("list", { style: "number", start: 1 }, "two"),
        ]),
        block("image", { source: "x.png", alternative: "" }, ""),
        block("table", null, "", [block("cell", null, "Venue")]),
        {
            ...block("paragraph", null, ""),
            spans: [
                { text: "glow", marks: { bold: true, highlight: "yellow" } },
                { node: { type: "sticker", value: null } },
            ],
        },
    ];

    expect(SCHEMA.split(SCHEMA.flatten(blocks))).toEqual([
        { type: "quote", value: null, depth: 0, spans: [{ text: "Small" }] },
        { type: "paragraph", value: null, depth: 1, spans: [{ text: "early" }] },
        { type: "list", value: { style: "bullet" }, depth: 0, spans: [{ text: "one" }] },
        { type: "list", value: { style: "number", start: 1 }, depth: 1, spans: [{ text: "two" }] },
        { type: "image", value: { source: "x.png", alternative: "" }, depth: 0, spans: [] },
        { type: "paragraph", value: null, depth: 0, spans: [{ text: "Venue" }] },
        {
            type: "paragraph",
            value: null,
            depth: 0,
            spans: [{ text: "glow", marks: { bold: true } }],
        },
    ]);
});

test("nest spans as blocks and flatten them back", () => {
    // flatten a quote around a paragraph, then nest its spans and flatten them again
    const spans = SCHEMA.flatten([
        block("quote", null, "Small", [block("paragraph", null, "early")]),
        block("list", { style: "bullet" }, "one"),
    ]);
    const blocks = SCHEMA.nest(spans);

    // keep the nesting, and the same spans back
    expect({
        shape: blocks.map(({ type, blocks: inner }) => [type, inner.map(({ type: each }) => each)]),
        spans: SCHEMA.flatten(blocks),
    }).toEqual({
        shape: [
            ["quote", ["paragraph"]],
            ["list", []],
        ],
        spans,
    });
});

test("repair misplaced lines", () => {
    // skip a level, put a cell outside a row, nest under a divider, and use an unknown type
    const cell = { column: "a", background: null };
    const lines = [
        { type: "paragraph", value: null, depth: 2 },
        { type: "tableCell", value: cell, depth: 0 },
        { type: "divider", value: null, depth: 0 },
        { type: "paragraph", value: null, depth: 1 },
        { type: "sticker", value: { size: 2 }, depth: 0 },
        {
            type: "table",
            value: { columns: [], hasHeaderRow: false, hasHeaderColumn: false },
            depth: 0,
        },
        { type: "tableRow", value: { background: null }, depth: 1 },
        { type: "tableCell", value: cell, depth: 2 },
        { type: "paragraph", value: null, depth: 3 },
    ];

    expect(SCHEMA.repair(lines)).toEqual({
        lines: [
            { type: "paragraph", value: null, depth: 0 },
            { type: "paragraph", value: null, depth: 0 },
            { type: "divider", value: null, depth: 0 },
            { type: "paragraph", value: null, depth: 0 },
            { type: "paragraph", value: null, depth: 0 },
            {
                type: "table",
                value: { columns: [], hasHeaderRow: false, hasHeaderColumn: false },
                depth: 0,
            },
            { type: "tableRow", value: { background: null }, depth: 1 },
            { type: "tableCell", value: cell, depth: 2 },
            { type: "paragraph", value: null, depth: 3 },
        ],
        open: ["table", "tableRow", "tableCell", "paragraph"],
    });

    // repair in two runs, carrying the open types, the same as in one
    const head = SCHEMA.repair(lines.slice(0, 6));
    const tail = SCHEMA.repair(lines.slice(6), head.open);
    expect([...head.lines, ...tail.lines]).toEqual(SCHEMA.repair(lines).lines);
});
