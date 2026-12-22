import { CatalogIconName } from "@destack/icon/name";
import { schema, Url } from "@destack/schema";
import { Hue } from "@destack/style";
import { ObjectReference, Subject } from "@destack/sync";
import { Glyph } from "../presentation/glyph.ts";
import { TextSchema } from "./schema.ts";

/** The narrowest and widest share of the text's width an embed takes. */
export const EMBED_WIDTH = { min: 0.1, max: 1 } as const;

/** Where content sits across its line: at its start, center or end. */
export const TextAlign = schema.enum(["start", "center", "end"]);
/** Where content sits across its line. */
export type TextAlign = schema.Infer<typeof TextAlign>;

/** A theme hue for a block, row or cell, null for none. */
const COLOR = schema.union([Hue, schema.null()]);

/** The values of the built-in types. */
export const TextValue = {
    /** A heading's level, and whether it toggles. */
    heading: schema.object({
        /** The level, one the largest. */
        level: schema.number().int().min(1).max(6),
        /** Whether it toggles its nested blocks. */
        isToggle: schema.boolean(),
    }),
    /** A list item's style: a bullet, or a number. */
    list: schema.discriminatedUnion("style", [
        schema.object({
            /** A bullet before the item. */
            style: schema.literal("bullet"),
        }),
        schema.object({
            /** A number before the item. */
            style: schema.literal("number"),
            /** The list's first number, read from its first item. */
            start: schema.number().int().nonnegative(),
        }),
    ]),
    /** Whether a todo is checked. */
    todo: schema.object({
        /** Whether it is done. */
        isChecked: schema.boolean(),
    }),
    /** A callout's icon and color. */
    callout: schema.object({
        /** The icon, null for none. */
        icon: schema.union([Glyph, schema.null()]),
        /** The background. */
        color: COLOR,
    }),
    /** A code block's language. */
    codeBlock: schema.object({
        /** The language, null for plain text. */
        language: schema.string().min(1).nullable(),
    }),
    /** A table's columns in order, and which of its edges are headers. */
    table: schema.object({
        /** The columns in order. */
        columns: schema.array(
            schema.object({
                /** The column identifier, which cells refer to. */
                id: schema.string().min(1),
                /** The width in CSS pixels, null for an equal share. */
                width: schema.number().positive().nullable(),
                /** The text alignment of its cells. */
                align: TextAlign,
                /** The background. */
                background: COLOR,
            }),
        ),
        /** Whether the first row is a header. */
        hasHeaderRow: schema.boolean(),
        /** Whether the first column is a header. */
        hasHeaderColumn: schema.boolean(),
    }),
    /** A table row's background. */
    tableRow: schema.object({
        /** The background. */
        background: COLOR,
    }),
    /** A table cell's column and background. */
    tableCell: schema.object({
        /** The cell's column identifier. */
        column: schema.string().min(1),
        /** The background. */
        background: COLOR,
    }),
    /** An embedded object and its layout. */
    embed: schema.object({
        /** The object. */
        object: ObjectReference,
        /** The layout's title, null for the object's default layout. */
        layout: schema.string().min(1).nullable(),
        /** The share of the text's width it takes, null for its natural width. */
        width: schema.number().min(EMBED_WIDTH.min).max(EMBED_WIDTH.max).nullable(),
        /** Where it sits across the text's width. */
        align: TextAlign,
    }),
    /** A bookmarked page. */
    bookmark: schema.object({
        /** The page's address. */
        href: Url,
    }),
    /** An image from an address. */
    image: schema.object({
        /** The image's address. */
        source: schema.string().min(1),
        /** The alt text. */
        alternative: schema.string(),
    }),
    /** A suggested change's kind. */
    suggestion: schema.object({
        /** Whether the suggestion adds or removes the text. */
        kind: schema.enum(["insert", "delete"]),
    }),
    /** A link's address. */
    link: schema.object({
        /** The address. */
        href: schema.url({ protocol: /^(?:https?|mailto)$/u }),
    }),
};

/** The built-in mark and node types of rich text. */
export const TextType = {
    // ================================================================================
    // Marks
    // ================================================================================

    /** Bold text, growing as people type after it. */
    bold: TextSchema.mark("bold"),
    /** Italic text, growing as people type after it. */
    italic: TextSchema.mark("italic"),
    /** Underlined text, which grows as people type after it. */
    underline: TextSchema.mark("underline"),
    /** Struck-through text, growing as people type after it. */
    strike: TextSchema.mark("strike"),
    /** Inline code. */
    code: TextSchema.mark("code", { expand: "none", excludes: ["bold", "italic", "strike"] }),
    /** A link to a URL. */
    link: TextSchema.mark("link", { expand: "none", value: TextValue.link }),
    /** Text in a theme color. */
    color: TextSchema.mark("color", { value: Hue }),
    /** Text on a theme background. */
    background: TextSchema.mark("background", { value: Hue }),
    /** A suggested change: added or removed text. */
    suggestion: TextSchema.mark("suggestion", { expand: "none", value: TextValue.suggestion }),

    // ================================================================================
    // Text blocks
    // ================================================================================

    /** A paragraph. */
    paragraph: TextSchema.block("paragraph"),
    /** A heading, which can toggle its nested blocks. */
    heading: TextSchema.block("heading", { value: TextValue.heading }),
    /** A quote with its nested blocks. */
    quote: TextSchema.block("quote"),
    /** A callout with an icon and a color. */
    callout: TextSchema.block("callout", { value: TextValue.callout }),
    /** A line that toggles its nested blocks. */
    toggle: TextSchema.block("toggle"),
    /** A bulleted or numbered list item. */
    list: TextSchema.block("list", { value: TextValue.list, next: {} }),
    /** A todo. */
    todo: TextSchema.block("todo", { value: TextValue.todo, next: { isChecked: false } }),

    // ================================================================================
    // Code and math blocks
    // ================================================================================

    /** A code block. */
    codeBlock: TextSchema.block("codeBlock", {
        content: "code",
        children: "none",
        value: TextValue.codeBlock,
    }),
    /** A block TeX formula. */
    mathBlock: TextSchema.block("mathBlock", { content: "code", children: "none" }),

    // ================================================================================
    // Layout blocks
    // ================================================================================

    /** A horizontal rule. */
    divider: TextSchema.block("divider", { content: "none", children: "none" }),
    /** Columns side by side. */
    columns: TextSchema.block("columns", { content: "none", children: ["column"] }),
    /** A column with its nested blocks. */
    column: TextSchema.block("column", { content: "none", parents: ["columns"] }),
    /** A table of rows and cells. */
    table: TextSchema.block("table", {
        content: "none",
        children: ["tableRow"],
        value: TextValue.table,
    }),
    /** A row of a table. */
    tableRow: TextSchema.block("tableRow", {
        content: "none",
        children: ["tableCell"],
        parents: ["table"],
        value: TextValue.tableRow,
    }),
    /** A row's cell in a column, with its nested blocks. */
    tableCell: TextSchema.block("tableCell", {
        parents: ["tableRow"],
        value: TextValue.tableCell,
    }),

    // ================================================================================
    // Object, media and link blocks
    // ================================================================================

    /** An embedded object rendered by one of its layouts, such as a sub-page. */
    embed: TextSchema.block("embed", {
        content: "none",
        children: "none",
        isReferencing: true,
        value: TextValue.embed,
    }),
    /** An image from an address; uploaded images are embedded files. */
    image: TextSchema.block("image", {
        content: "none",
        children: "none",
        value: TextValue.image,
    }),
    /** A bookmark with its title and preview. */
    bookmark: TextSchema.block("bookmark", {
        content: "none",
        children: "none",
        value: TextValue.bookmark,
    }),
    /** A table of contents. */
    contents: TextSchema.block("contents", { content: "none", children: "none" }),

    // ================================================================================
    // Inline nodes
    // ================================================================================

    /** A mention of a person, a group or any object. */
    mention: TextSchema.inline("mention", { value: Subject, isReferencing: true }),
    /** A date, or a moment with its offset. */
    date: TextSchema.inline("date", {
        value: schema.union([schema.iso.date(), schema.iso.datetime({ offset: true })]),
    }),
    /** An inline TeX formula. */
    math: TextSchema.inline("math", { value: schema.string().min(1) }),
    /** A catalog icon, in the size and color of the text. */
    icon: TextSchema.inline("icon", { value: CatalogIconName }),
};

/** The rich text types: styles, links, colors, blocks, embeds and inline nodes. */
export const RICH_TEXT = Object.values(TextType);
