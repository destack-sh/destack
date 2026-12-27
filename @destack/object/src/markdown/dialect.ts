import { JsonValue } from "@destack/schema";
import type { Hue } from "@destack/style";
import type { Glyph } from "../presentation/glyph.ts";
import type { BlockContext, Element, InlineContext, Line, MarkdownConfig } from "@lezer/markdown";
import { BLOCK_END, BLOCK_START, BLOCK_TAG } from "./html.ts";

/** The character code of a dollar sign. */
const DOLLAR = 36;

/** The fence that opens and closes a block of math. */
const MATH_FENCE = "$$";

/** Block math between lines of two dollar signs. */
export const MATH: MarkdownConfig = {
    defineNodes: [{ name: "MathBlock", block: true }, { name: "MathText" }],
    parseBlock: [
        {
            name: "MathBlock",
            before: "FencedCode",
            parse: (context, line) => parseMath(context, line),
        },
    ],
};

/** Lines of tags that make blocks, each with its tags and the text between them. */
export const TAGS: MarkdownConfig = {
    defineNodes: [
        { name: "Tags", block: true },
        { name: "Tag", block: true },
    ],
    parseBlock: [
        {
            name: "Tags",
            before: "HTMLBlock",
            parse: (context, line) => parseTags(context, line),
            endLeaf: (_context, line) => hasTag(line),
        },
    ],
};

/** Inline math between single dollar signs, with no space inside either one. */
export const INLINE_MATH: MarkdownConfig = {
    defineNodes: [{ name: "InlineMath" }],
    parseInline: [
        {
            name: "InlineMath",
            before: "Emphasis",
            parse: (context, next, position) => parseInlineMath(context, next, position),
        },
    ],
};

/** The character code of an opening bracket. */
const OPENING = 91;

/** The character code of a closing bracket. */
const CLOSING = 93;

/** The longest text of a link with brackets, as long as a link label. */
const LINK_LENGTH = 999;

/** Brackets in a link's text, such as `[[1]](https://example.com)`. */
export const BRACKETS: MarkdownConfig = {
    defineNodes: [{ name: "Brackets" }],
    parseInline: [
        {
            name: "Brackets",
            before: "Link",
            parse: (context, next, position) => parseBrackets(context, next, position),
        },
    ],
};

/** The character code of a backslash. */
const BACKSLASH = 92;

/** The icon and color of each callout kind. */
export const CALLOUTS: Readonly<
    Record<CalloutKind, { readonly icon: Glyph; readonly color: Hue }>
> = {
    NOTE: { icon: { icon: "lightbulb" }, color: "gray" },
    TIP: { icon: { icon: "circle-check" }, color: "green" },
    IMPORTANT: { icon: { icon: "message-square-exclamation-point" }, color: "purple" },
    WARNING: { icon: { icon: "triangle-exclamation-point" }, color: "yellow" },
    CAUTION: { icon: { icon: "octagon-x" }, color: "red" },
};

/** The callout kinds in the order Markdown alerts list them. */
export const CALLOUT_KINDS = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"] as const;

/** A callout kind, such as NOTE. */
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

/** The alert mark that starts a quote's first line, such as `[!NOTE]`. */
export const ALERT = /^\[!(\w+)\][ \t]*\n?/u;

/** Read a block of math, on one line or up to its closing fence. */
function parseMath(context: BlockContext, line: Line): boolean {
    // open at a fence alone, or a whole one-line block
    const written = line.text.slice(line.pos).trimEnd();
    const isOneLine =
        written.length > MATH_FENCE.length * 2 &&
        written.endsWith(MATH_FENCE) &&
        written.startsWith(MATH_FENCE);
    if (line.next !== DOLLAR || (written !== MATH_FENCE && !isOneLine)) {
        return false;
    }

    // take the math between the fences of one line
    const from = context.lineStart + line.pos;
    const children: Element[] = [];
    if (isOneLine) {
        const end = from + written.length - MATH_FENCE.length;
        children.push(context.elt("MathText", from + MATH_FENCE.length, end));
        context.nextLine();
    }
    // else take each line up to the closing fence or a blank line
    else {
        while (context.nextLine() && line.text.slice(line.pos).trim() !== "") {
            children.push(...line.markers);
            if (line.text.slice(line.pos).trimEnd() === MATH_FENCE) {
                context.nextLine();
                break;
            }
            const start = context.lineStart + line.basePos;
            children.push(context.elt("MathText", start, context.lineStart + line.text.length));
        }
    }

    // add the block up to its last line
    context.addElement(context.elt("MathBlock", from, context.prevLineEnd(), children));

    return true;
}

/** Report whether a line starts with a tag that makes a block, or ends with one that closes it. */
function hasTag(line: Line): boolean {
    const written = line.text.slice(line.pos);

    return BLOCK_START.test(written) || BLOCK_END.test(written);
}

/** Read a line of tags, with the text between them as paragraphs. */
function parseTags(context: BlockContext, line: Line): boolean {
    // open at a line with tags
    if (!hasTag(line)) {
        return false;
    }

    // take the text before each tag, then the tag
    const from = context.lineStart + line.pos;
    const written = line.text.slice(line.pos);
    const children: Element[] = [];
    let at = 0;
    for (const { 0: tag, index } of written.matchAll(BLOCK_TAG)) {
        children.push(...textOf(context, written.slice(at, index), from + at));
        at = index + tag.length;
        children.push(context.elt("Tag", from + index, from + at));
    }
    children.push(...textOf(context, written.slice(at), from + at));

    // add the line as one block, which a longer text reads anew as a whole
    context.addElement(context.elt("Tags", from, from + written.length, children));
    context.nextLine();

    return true;
}

/** Read text beside a tag as a paragraph, none for space alone. */
function textOf(context: BlockContext, text: string, from: number): Element[] {
    // leave out space alone
    const trimmed = text.trim();
    if (trimmed === "") {
        return [];
    }
    const start = from + text.indexOf(trimmed);
    const inside = context.parser.parseInline(trimmed, start);

    return [context.elt("Paragraph", start, start + trimmed.length, inside)];
}

/** Read inline math up to a dollar sign with no space before it and no digit after. */
function parseInlineMath(context: InlineContext, next: number, position: number): number {
    // open at a dollar sign before neither a space nor a dollar sign
    const after = context.char(position + 1);
    if (next !== DOLLAR || after === DOLLAR || isSpace(after)) {
        return -1;
    }

    // close at the first closing dollar sign, skipping escaped characters
    for (let at = position + 1; at < context.end; at += 1) {
        const character = context.char(at);
        // skip an escaped character
        if (character === BACKSLASH) {
            at += 1;
        }
        // end the formula
        else if (
            character === DOLLAR &&
            !isSpace(context.char(at - 1)) &&
            !isDigit(context.char(at + 1))
        ) {
            return context.addElement(context.elt("InlineMath", position, at + 1));
        }
        // skip a price such as `$5 and $6`
        else if (
            character === DOLLAR &&
            isSpace(context.char(at - 1)) &&
            !isSpace(context.char(at + 1))
        ) {
            return -1;
        }
    }

    return -1;
}

/** Read brackets within a link's text. */
function parseBrackets(context: InlineContext, next: number, position: number): number {
    // find the end within an open link
    const end = next === OPENING && context.hasOpenLink ? closingOf(context, position + 1) : -1;
    const isLink = end !== -1 && /[([]/u.test(context.slice(end + 1, end + 2));
    if (end === -1 || isLink) {
        return -1;
    }

    // require an address after the text around them
    const outer = closingOf(context, end + 1);
    if (outer === -1 || context.slice(outer + 1, outer + 2) !== "(") {
        return -1;
    }
    const inside = context.parser.parseInline(context.slice(position + 1, end), position + 1);

    return context.addElement(context.elt("Brackets", position, end + 1, inside));
}

/** Find the bracket that closes the text from a position, -1 for none near. */
function closingOf(context: InlineContext, from: number): number {
    // count the brackets that open on the way
    let depth = 0;
    const end = Math.min(context.end, from + LINK_LENGTH);
    for (let at = from; at < end; at += 1) {
        const character = context.char(at);
        // skip an escaped character
        if (character === BACKSLASH) {
            at += 1;
        }
        // open an inner bracket
        else if (character === OPENING) {
            depth += 1;
        }
        // close an inner bracket
        else if (character === CLOSING && depth > 0) {
            depth -= 1;
        }
        // end the text
        else if (character === CLOSING) {
            return at;
        }
    }

    return -1;
}

/** Report whether a character code is white space or past the text. */
function isSpace(code: number): boolean {
    return code === -1 || /\s/u.test(String.fromCharCode(code));
}

/** Report whether a character code is a digit. */
function isDigit(code: number): boolean {
    return /\d/u.test(String.fromCharCode(code));
}

/** Read the callout kind an alert names, such as `note`, undefined for none. */
export function kindOf(alert: string): CalloutKind | undefined {
    return CALLOUT_KINDS.find((kind) => kind === alert.toUpperCase());
}

/** Find the callout kind with an icon and a color, undefined for none. */
export function kindWith(value: JsonValue): CalloutKind | undefined {
    return CALLOUT_KINDS.find((kind) => JsonValue.equals(CALLOUTS[kind], value));
}
