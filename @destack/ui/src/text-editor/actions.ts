import { argument, t } from "@destack/locale";
import { defineAction, field } from "@destack/object";
import { Hue } from "@destack/style";
import { DIRECTIONS, items } from "../action/action.ts";
import { TEXT_EDITOR_BLOCKS } from "./block.tsx";

/** Toggle bold on the selection or at the caret. */
export const boldText = defineAction({
    name: "text.bold",
    title: t.context("action")`Bold`,
    icon: "letter-b",
    category: t.context("title")`Format`,
    keybinding: "mod+b",
    focus: "any",
});

/** Toggle italic on the selection or at the caret. */
export const italicText = defineAction({
    name: "text.italic",
    title: t.context("action")`Italic`,
    icon: "italic",
    category: t.context("title")`Format`,
    keybinding: "mod+i",
    focus: "any",
});

/** Toggle underline on the selection or at the caret. */
export const underlineText = defineAction({
    name: "text.underline",
    title: t.context("action")`Underline`,
    icon: "underline",
    category: t.context("title")`Format`,
    keybinding: "mod+u",
    focus: "any",
});

/** Toggle strikethrough on the selection or at the caret. */
export const strikeText = defineAction({
    name: "text.strike",
    title: t.context("action")`Strikethrough`,
    icon: "strikethrough",
    category: t.context("title")`Format`,
    keybinding: "mod+shift+s",
    focus: "any",
});

/** Toggle code on the selection or at the caret. */
export const codeText = defineAction({
    name: "text.code",
    title: t.context("action")`Code`,
    icon: "code",
    category: t.context("title")`Format`,
    keybinding: "mod+e",
    focus: "any",
});

/** Link the selected text to an address. */
export const linkText = defineAction({
    name: "text.link",
    title: t.context("action")`Link`,
    icon: "link",
    category: t.context("title")`Format`,
    keybinding: "mod+k",
    focus: "any",
});

/** Comment on the selected text. */
export const commentText = defineAction({
    name: "text.comment",
    title: t.context("action")`Comment`,
    icon: "message-square",
    category: t.context("title")`Format`,
    keybinding: "mod+shift+m",
    focus: "any",
});

/** The kit's block kinds, by identifier, with their titles and icons. */
const KINDS = field
    .enum(
        Object.fromEntries(
            TEXT_EDITOR_BLOCKS.map(({ id, title, icon }) => [
                id,
                { title, ...("icon" in icon ? { icon: icon.icon } : {}) },
            ]),
        ),
    )
    .labeled(t.context("label")`block`);

/** The colors text and backgrounds take, the default first. */
const COLORS = field.enum({ default: { title: t.context("option")`Default` }, ...Hue.choices });

/** Color the selected text. */
export const colorText = defineAction({
    name: "text.color",
    title: t.context("action")`Text color`,
    icon: "baseline",
    category: t.context("title")`Format`,
    input: { items: items.exactOptional(), color: COLORS.labeled(t.context("label")`text color`) },
    focus: "any",
});

/** Color the background of the selected text, or of the selected cells. */
export const colorBackground = defineAction({
    name: "text.background",
    title: t.context("action")`Background`,
    icon: "highlighter",
    category: t.context("title")`Format`,
    input: { items: items.exactOptional(), color: COLORS.labeled(t.context("label")`background`) },
    focus: "any",
});

/** Accept the suggestion at the caret. */
export const acceptSuggestion = defineAction({
    name: "text.acceptSuggestion",
    title: t.context("action")`Accept suggestion`,
    icon: "check",
    category: t.context("title")`Review`,
    keybinding: "mod+alt+enter",
    focus: "any",
});

/** Reject the suggestion at the caret. */
export const rejectSuggestion = defineAction({
    name: "text.rejectSuggestion",
    title: t.context("action")`Reject suggestion`,
    icon: "x",
    category: t.context("title")`Review`,
    keybinding: "mod+alt+backspace",
    focus: "any",
});

/** Turn the selected lines into a block kind, such as a heading. */
export const turnBlock = defineAction({
    name: "text.turnInto",
    title: t.context("action")`Turn into`,
    icon: "replace",
    summary: t.context("action")`Turn into ${argument("kind")}`,
    category: t.context("title")`Blocks`,
    keybinding: [
        { keys: "mod+alt+0", input: { kind: "text" } },
        { keys: "mod+alt+1", input: { kind: "heading1" } },
        { keys: "mod+alt+2", input: { kind: "heading2" } },
        { keys: "mod+alt+3", input: { kind: "heading3" } },
        { keys: "mod+alt+4", input: { kind: "todo" } },
        { keys: "mod+alt+5", input: { kind: "bulletedList" } },
        { keys: "mod+alt+6", input: { kind: "numberedList" } },
        { keys: "mod+alt+7", input: { kind: "toggle" } },
        { keys: "mod+alt+8", input: { kind: "code" } },
    ],
    input: { items: items.exactOptional(), kind: KINDS },
    focus: "any",
});

/** Check the selected todos, or uncheck them once all are checked. */
export const checkTodo = defineAction({
    name: "text.check",
    title: t.context("action")`Check to-do`,
    icon: "square-check",
    category: t.context("title")`Blocks`,
    keybinding: "mod+enter",
    focus: "any",
});

/** Insert a block kind at the caret, such as a table. */
export const insertBlock = defineAction({
    name: "text.insert",
    title: t.context("action")`Insert`,
    icon: "plus",
    summary: t.context("action")`Insert ${argument("kind")}`,
    category: t.context("title")`Blocks`,
    input: { kind: KINDS },
    focus: "any",
});

/** Indent the lines, or step to the next cell. */
export const indentLine = defineAction({
    name: "text.indent",
    title: t.context("action")`Indent`,
    icon: "list-indent-increase",
    category: t.context("title")`Blocks`,
    keybinding: "tab",
    focus: "any",
});

/** Unindent the lines, or step to the previous cell. */
export const outdentLine = defineAction({
    name: "text.outdent",
    title: t.context("action")`Outdent`,
    icon: "list-indent-decrease",
    category: t.context("title")`Blocks`,
    keybinding: "shift+tab",
    focus: "any",
});

/** Duplicate the selected lines. */
export const duplicateBlock = defineAction({
    name: "text.duplicate",
    title: t.context("action")`Duplicate`,
    icon: "copy",
    category: t.context("title")`Blocks`,
    keybinding: "mod+d",
    input: { items: items.exactOptional() },
    focus: "any",
});

/** Remove the selected lines. */
export const removeBlock = defineAction({
    name: "text.remove",
    title: t.context("action")`Delete`,
    icon: "trash",
    category: t.context("title")`Blocks`,
    input: { items: items.exactOptional() },
    focus: "any",
    isDestructive: true,
});

/** Move the selected lines up or down. */
export const moveBlock = defineAction({
    name: "text.move",
    title: t.context("action")`Move`,
    icon: "grip-vertical",
    summary: t.context("action")`Move ${argument("direction")}`,
    category: t.context("title")`Blocks`,
    keybinding: [
        { keys: "mod+shift+up", input: { direction: "up" } },
        { keys: "mod+shift+down", input: { direction: "down" } },
    ],
    input: { items: items.exactOptional(), direction: DIRECTIONS },
    focus: "any",
});

/** Add a row above the selected rows. */
export const addRowAbove = defineAction({
    name: "text.addRowAbove",
    title: t.context("action")`Insert row above`,
    icon: "between-horizontal-end",
    category: t.context("title")`Table`,
    input: { items: items.exactOptional() },
    focus: "any",
});

/** Add a row below the selected rows. */
export const addRowBelow = defineAction({
    name: "text.addRowBelow",
    title: t.context("action")`Insert row below`,
    icon: "between-horizontal-start",
    category: t.context("title")`Table`,
    keybinding: "mod+enter",
    input: { items: items.exactOptional() },
    focus: "any",
});

/** Add a column before the selected columns. */
export const addColumnBefore = defineAction({
    name: "text.addColumnBefore",
    title: t.context("action")`Insert column before`,
    icon: "between-vertical-end",
    category: t.context("title")`Table`,
    input: { items: items.exactOptional() },
    focus: "any",
});

/** Add a column after the selected columns. */
export const addColumnAfter = defineAction({
    name: "text.addColumnAfter",
    title: t.context("action")`Insert column after`,
    icon: "between-vertical-start",
    category: t.context("title")`Table`,
    input: { items: items.exactOptional() },
    focus: "any",
});

/** Duplicate the selected rows below them. */
export const duplicateRows = defineAction({
    name: "text.duplicateRows",
    title: t.context("action")`Duplicate row`,
    icon: "copy",
    category: t.context("title")`Table`,
    input: { items: items.exactOptional() },
    focus: "any",
});

/** Duplicate the selected columns after them. */
export const duplicateColumns = defineAction({
    name: "text.duplicateColumns",
    title: t.context("action")`Duplicate column`,
    icon: "copy",
    category: t.context("title")`Table`,
    input: { items: items.exactOptional() },
    focus: "any",
});

/** Align the text of the selected cells' columns. */
export const alignCells = defineAction({
    name: "text.alignCells",
    title: t.context("action")`Align`,
    icon: "text-align-start",
    category: t.context("title")`Table`,
    input: {
        items: items.exactOptional(),
        align: field
            .enum({
                start: { title: t.context("option")`Start`, icon: "text-align-start" },
                center: { title: t.context("option")`Center`, icon: "text-align-center" },
                end: { title: t.context("option")`End`, icon: "text-align-end" },
            })
            .labeled(t.context("label")`align`),
    },
    focus: "any",
});

/** Clear the content of the selected cells. */
export const clearCells = defineAction({
    name: "text.clearCells",
    title: t.context("action")`Clear contents`,
    icon: "eraser",
    category: t.context("title")`Table`,
    input: { items: items.exactOptional() },
    focus: "any",
});

/** Remove the selected rows. */
export const removeRows = defineAction({
    name: "text.removeRows",
    title: t.context("action")`Delete row`,
    icon: "trash",
    category: t.context("title")`Table`,
    input: { items: items.exactOptional() },
    focus: "any",
    isDestructive: true,
});

/** Remove the selected columns. */
export const removeColumns = defineAction({
    name: "text.removeColumns",
    title: t.context("action")`Delete column`,
    icon: "trash",
    category: t.context("title")`Table`,
    input: { items: items.exactOptional() },
    focus: "any",
    isDestructive: true,
});

/** Toggle the table's header row. */
export const toggleHeaderRow = defineAction({
    name: "text.toggleHeaderRow",
    title: t.context("action")`Header row`,
    icon: "panel-top",
    category: t.context("title")`Table`,
    input: { items: items.exactOptional() },
    focus: "any",
});

/** Toggle the table's header column. */
export const toggleHeaderColumn = defineAction({
    name: "text.toggleHeaderColumn",
    title: t.context("action")`Header column`,
    icon: "panel-left",
    category: t.context("title")`Table`,
    input: { items: items.exactOptional() },
    focus: "any",
});
