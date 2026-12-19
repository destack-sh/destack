import { type Message, t } from "@destack/locale";
import type { Glyph, TextBlockNode, TextSpan } from "@destack/object";
import { CALLOUTS } from "@destack/object/markdown";

/** The column identifiers of a new table. */
const COLUMNS = ["a", "b", "c"] as const;

/** The rows of a new table, including the header. */
const ROWS = 3;

/** The TeX of a new inline equation: a variable, opened as TeX by Backspace. */
const INLINE_EQUATION = "x";

/** The columns of a new column layout. */
const SIDE_BY_SIDE = 2;

/** The kit's block kinds. */
export const TEXT_EDITOR_BLOCKS: readonly TextEditorBlock[] = blocksOf();

/** A block kind: its spans, and how people find it. */
export interface TextEditorBlock {
    /** The identifier, such as heading1. */
    readonly id: string;
    /** The title, such as Heading 1. */
    readonly title: Message;
    /** The section of the menu the kind sits in, such as Basic. */
    readonly category: Message;
    /** Other search words, such as h1. */
    readonly keywords: readonly string[];
    /** The icon. */
    readonly icon: Glyph;
    /** The spans to insert: one block node, or a table's rows and cells. */
    readonly spans: readonly TextSpan[];
}

/** Build a block node span, at depth zero by default. */
function nodeOf(type: string, value: TextBlockNode["value"], depth = 0): TextSpan {
    return { node: { type, value, depth } };
}

/** Build the kit's block kinds. */
function blocksOf(): readonly TextEditorBlock[] {
    // file the kinds people use most apart from the rest
    const basic = t.context("title")`Basic`;
    const advanced = t.context("title")`Advanced`;

    // write a table, its rows and their cells
    const table: TextSpan[] = [
        nodeOf("table", {
            columns: COLUMNS.map((id) => ({ id, width: null, align: "start", background: null })),
            hasHeaderRow: true,
            hasHeaderColumn: false,
        }),
        ...Array.from({ length: ROWS }, () => [
            nodeOf("tableRow", { background: null }, 1),
            ...COLUMNS.map((column) => nodeOf("tableCell", { column, background: null }, 2)),
        ]).flat(),
    ];

    // write two columns with a paragraph each
    const columns: TextSpan[] = [
        nodeOf("columns", null),
        ...Array.from({ length: SIDE_BY_SIDE }, () => [
            nodeOf("column", null, 1),
            nodeOf("paragraph", null, 2),
        ]).flat(),
    ];

    return [
        {
            id: "text",
            title: t.context("option")`Text`,
            category: basic,
            keywords: ["paragraph", "plain"],
            icon: { icon: "type" },
            spans: [nodeOf("paragraph", null)],
        },
        {
            id: "heading1",
            title: t.context("option")`Heading 1`,
            category: basic,
            keywords: ["h1", "title"],
            icon: { icon: "heading-1" },
            spans: [nodeOf("heading", { level: 1, isToggle: false })],
        },
        {
            id: "heading2",
            title: t.context("option")`Heading 2`,
            category: basic,
            keywords: ["h2", "subtitle"],
            icon: { icon: "heading-2" },
            spans: [nodeOf("heading", { level: 2, isToggle: false })],
        },
        {
            id: "heading3",
            title: t.context("option")`Heading 3`,
            category: basic,
            keywords: ["h3"],
            icon: { icon: "heading-3" },
            spans: [nodeOf("heading", { level: 3, isToggle: false })],
        },
        {
            id: "bulletedList",
            title: t.context("option")`Bulleted list`,
            category: basic,
            keywords: ["ul", "bullet"],
            icon: { icon: "list" },
            spans: [nodeOf("list", { style: "bullet" })],
        },
        {
            id: "numberedList",
            title: t.context("option")`Numbered list`,
            category: basic,
            keywords: ["ol", "number"],
            icon: { icon: "list-ordered" },
            spans: [nodeOf("list", { style: "number", start: 1 })],
        },
        {
            id: "todo",
            title: t.context("option")`To-do list`,
            category: basic,
            keywords: ["task", "checkbox"],
            icon: { icon: "square-check" },
            spans: [nodeOf("todo", { isChecked: false })],
        },
        {
            id: "toggle",
            title: t.context("option")`Toggle list`,
            category: basic,
            keywords: ["collapse", "fold", "details"],
            icon: { icon: "circle-chevron-right" },
            spans: [nodeOf("toggle", null)],
        },
        {
            id: "toggleHeading1",
            title: t.context("option")`Toggle heading 1`,
            category: advanced,
            keywords: ["h1", "collapse"],
            icon: { icon: "heading-1" },
            spans: [nodeOf("heading", { level: 1, isToggle: true })],
        },
        {
            id: "toggleHeading2",
            title: t.context("option")`Toggle heading 2`,
            category: advanced,
            keywords: ["h2", "collapse"],
            icon: { icon: "heading-2" },
            spans: [nodeOf("heading", { level: 2, isToggle: true })],
        },
        {
            id: "toggleHeading3",
            title: t.context("option")`Toggle heading 3`,
            category: advanced,
            keywords: ["h3", "collapse"],
            icon: { icon: "heading-3" },
            spans: [nodeOf("heading", { level: 3, isToggle: true })],
        },
        {
            id: "quote",
            title: t.context("option")`Quote`,
            category: basic,
            keywords: ["blockquote", "citation"],
            icon: { icon: "quote" },
            spans: [nodeOf("quote", null)],
        },
        {
            id: "callout",
            title: t.context("option")`Callout`,
            category: basic,
            keywords: ["note", "tip", "warning", "info"],
            icon: { icon: "lightbulb" },
            spans: [nodeOf("callout", { ...CALLOUTS.NOTE })],
        },
        {
            id: "code",
            title: t.context("option")`Code`,
            category: advanced,
            keywords: ["pre", "snippet"],
            icon: { icon: "square-code" },
            spans: [nodeOf("codeBlock", { language: null })],
        },
        {
            id: "math",
            title: t.context("option")`Block equation`,
            category: advanced,
            keywords: ["math", "tex", "latex", "formula"],
            icon: { icon: "sigma" },
            spans: [nodeOf("mathBlock", null)],
        },
        {
            id: "inlineMath",
            title: t.context("option")`Inline equation`,
            category: advanced,
            keywords: ["math", "tex", "latex", "formula", "inline"],
            icon: { icon: "sigma" },
            spans: [{ node: { type: "math", value: INLINE_EQUATION } }],
        },
        {
            id: "divider",
            title: t.context("option")`Divider`,
            category: basic,
            keywords: ["hr", "rule", "line", "---"],
            icon: { icon: "minus" },
            spans: [nodeOf("divider", null)],
        },
        {
            id: "table",
            title: t.context("option")`Table`,
            category: basic,
            keywords: ["grid", "cells", "rows", "columns"],
            icon: { icon: "table" },
            spans: table,
        },
        {
            id: "columns",
            title: t.context("option")`Columns`,
            category: advanced,
            keywords: ["layout", "side by side"],
            icon: { icon: "columns-2" },
            spans: columns,
        },
        {
            id: "contents",
            title: t.context("option")`Table of contents`,
            category: advanced,
            keywords: ["toc", "outline", "headings"],
            icon: { icon: "list-minus" },
            spans: [nodeOf("contents", null)],
        },
    ];
}
