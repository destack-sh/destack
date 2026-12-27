import type { SyntaxNode } from "@lezer/common";
import { JsonValue, nth } from "@destack/schema";
import type { Subject } from "@destack/sync";
import type { TextNode, TextSpan } from "../sequence/index.ts";
import { TextValue } from "../sequence/rich.ts";
import { entityOf, HtmlTag, INLINE_TYPES, unescaped } from "./html.ts";
import { InlineIcon } from "./icon.ts";
import { Mention, MENTION_WORD } from "./mention.ts";

/** The marks nodes set on the text in them. */
const MARKS: Readonly<Record<string, string>> = {
    StrongEmphasis: "bold",
    Emphasis: "italic",
    Strikethrough: "strike",
    InlineCode: "code",
};

/** The nodes after which a line starts, whose indent shows nothing. */
const STARTS: ReadonlySet<string> = new Set(["HardBreak", "QuoteMark"]);

/** A line break of HTML. */
const BREAK = /^<br\s*\/?>$/iu;

/** The nodes that mark text and show nothing themselves. */
const HIDDEN: ReadonlySet<string> = new Set([
    "EmphasisMark",
    "StrikethroughMark",
    "CodeMark",
    "LinkMark",
    "LinkTitle",
    "LinkLabel",
    "HeaderMark",
    "QuoteMark",
    "ListMark",
    "TaskMarker",
    "TableDelimiter",
    "Comment",
    "CommentBlock",
]);

/** The marks on a stretch of text. */
type Marks = Readonly<Record<string, JsonValue>>;

/** A stretch of text with its marks, or an inline node. */
type Piece = { text: string; marks?: Marks } | Extract<TextSpan, { readonly node: unknown }>;

/** What a tag does: mark the text after it, end its marks, or stand with its text for a node. */
type TagEffect =
    | { readonly kind: "open"; readonly marks: Marks }
    | { readonly kind: "close" }
    | { readonly kind: "node"; readonly node: TextNode | null; readonly to: number };

/** A character of an address or an image's words written as itself or by its entity. */
const ESCAPED = /\\([!-/:-@[-`{-~])|&(?:\w+|#\d+|#x[\da-f]+);/giu;

/** Reads the text within the blocks of some Markdown. */
export class Inline {
    /** The Markdown. */
    readonly #text: string;
    /** The addresses it defines for links, by their labels. */
    readonly #references: ReadonlyMap<string, string>;
    /** Whether a line end in a paragraph is a break, else a space. */
    readonly #isBreaking: boolean;
    /** Find the subject of a typed word, absent to read each as text. */
    readonly #mention: ((word: string) => Subject | undefined) | undefined;
    /** Whether the text is still being written, so its open tags may close later. */
    readonly #isWriting: boolean;

    /** Read the text of some Markdown. */
    constructor(
        text: string,
        references: ReadonlyMap<string, string>,
        isBreaking: boolean,
        mention: ((word: string) => Subject | undefined) | undefined,
        isWriting = false,
    ) {
        // remember the text and how to read it
        this.#text = text;
        this.#references = references;
        this.#isBreaking = isBreaking;
        this.#mention = mention;
        this.#isWriting = isWriting;
    }

    /** Read a label as links compare it, without its brackets. */
    static label(text: string): string {
        return text.slice(1, -1).trim().replace(/\s+/gu, " ").toLowerCase();
    }

    /** Read the text of a node with its marks, from an offset in it or its start. */
    spans(node: SyntaxNode, start = node.from): TextSpan[] {
        // drop the space around the text and after a task's mark
        const spans: Piece[] = [];
        this.#walk(node.firstChild, start, node.to, {}, spans);
        const first = spans[0];
        const last = spans.at(-1);
        if (first !== undefined && "text" in first) {
            first.text = first.text.trimStart();
        }
        if (last !== undefined && "text" in last) {
            last.text = last.text.trimEnd();
        }

        // resolve each span's link
        return spans
            .filter((span) => !("text" in span) || span.text !== "")
            .map((span): TextSpan => {
                if (!("text" in span)) {
                    return span;
                }

                // read the address of the span's link
                const link = span.marks?.["link"];
                const href =
                    link !== undefined && JsonValue.isObject(link) ? link["href"] : undefined;

                // unsafe address: words only
                if (href !== undefined && !TextValue.link.safeParse({ href }).success) {
                    const { link: _, ...marks } = span.marks ?? {};

                    return { ...span, marks };
                }
                // plain span
                else {
                    return span;
                }
            });
    }

    /** Read the Markdown of a node as written. */
    written(node: SyntaxNode): string {
        return this.#text.slice(node.from, node.to);
    }

    /** Read a math block's TeX, without the marks of the blocks around it. */
    math(node: SyntaxNode): TextSpan[] {
        const lines = node
            .getChildren("MathText")
            .map((each) => this.#text.slice(each.from, each.to));
        const math = lines.length === 1 ? nth(lines, 0).trim() : lines.join("\n");

        return math === "" ? [] : [{ text: math }];
    }

    /** Read the code of a block, line by line as it stands in the block. */
    code(node: SyntaxNode): TextSpan[] {
        const text = node
            .getChildren("CodeText")
            .map((each) => this.#text.slice(each.from, each.to))
            .join("");

        return text === "" ? [] : [{ text }];
    }

    /** Report whether a block of code is a formula, as GitHub writes it. */
    isMath(node: SyntaxNode): boolean {
        const written = node.getChild("CodeInfo");

        return written !== null && this.written(written) === "math";
    }

    /** Read the language of a block of code, null for plain text. */
    language(node: SyntaxNode): string | null {
        const written = node.getChild("CodeInfo");
        const language =
            written === null
                ? ""
                : (this.#text.slice(written.from, written.to).split(/\s/u)[0] ?? "");

        return language === "" ? null : unescaped(language);
    }

    /** Read the number a list starts at. */
    start(list: SyntaxNode): number {
        const mark = list.getChild("ListItem")?.getChild("ListMark") ?? null;

        return mark === null ? 1 : Number.parseInt(this.#text.slice(mark.from, mark.to), 10);
    }

    /** Report whether a task is checked. */
    isChecked(task: SyntaxNode): boolean {
        const mark = task.getChild("TaskMarker");

        return mark !== null && /x/iu.test(this.#text.slice(mark.from, mark.to));
    }

    /** Read how the columns of a table align. */
    alignments(table: SyntaxNode): ("start" | "center" | "end")[] {
        // take the line under the header
        const delimiter = table.getChild("TableDelimiter");
        const written = delimiter === null ? "" : this.#text.slice(delimiter.from, delimiter.to);

        // read each column's colons
        return written
            .replace(/^\s*\||\|\s*$/gu, "")
            .split("|")
            .map((each) => {
                const column = each.trim();
                const isEnd = column.endsWith(":");

                return column.startsWith(":") && isEnd ? "center" : isEnd ? "end" : "start";
            });
    }

    /** Read a paragraph that is one image but an icon, undefined for any other. */
    image(
        paragraph: SyntaxNode,
    ): { readonly source: string; readonly alternative: string } | undefined {
        // find an image that is the whole paragraph
        const { firstChild } = paragraph;
        const isAlone =
            firstChild !== null &&
            firstChild.name === "Image" &&
            firstChild.from === paragraph.from &&
            firstChild.to === paragraph.to;

        // leave an icon to the text
        const image = isAlone ? this.#imageOf(firstChild) : undefined;

        return image === undefined || InlineIcon.icon(image.source) !== undefined
            ? undefined
            : image;
    }

    /** Add the text between two places to spans, from its first node on, with some marks. */
    #walk(first: SyntaxNode | null, from: number, to: number, marks: Marks, spans: Piece[]): void {
        // add the text before each node, then the node
        const effects = this.#effects(first, to);
        const open = [marks];
        let at = from;
        for (let child = first; child !== null && child.from < to; child = child.nextSibling) {
            if (child.to <= at) {
                continue;
            }
            const own = nth(open, open.length - 1);
            this.#typed(at, child.from, own, spans);
            const isStart = STARTS.has(child.name) || BREAK.test(this.written(child));
            at = isStart ? this.#indented(child.to, to) : child.to;

            // mark the text after a tag, end its marks, or read its node
            const effect = effects.get(child.from);
            if (effect === undefined) {
                this.#child(child, own, spans);
            } else if (effect.kind === "open") {
                open.push({ ...own, ...effect.marks });
            } else if (effect.kind === "close") {
                open.pop();
            } else {
                at = effect.to;
                if (effect.node !== null) {
                    spans.push({ node: effect.node });
                }
            }
        }
        this.#typed(at, to, nth(open, open.length - 1), spans);
    }

    /** Find where the text after a line's indent starts. */
    #indented(from: number, to: number): number {
        let at = from;
        while (at < to && /[ \t]/u.test(this.#text[at] ?? "")) {
            at += 1;
        }

        return at;
    }

    /** Find what the tags among nodes do, by where each starts, none for a tag without its pair. */
    #effects(first: SyntaxNode | null, to: number): Map<number, TagEffect> {
        // pair each closing tag with the last opening one of its name
        const effects = new Map<number, TagEffect>();
        const open: { readonly tag: HtmlTag; readonly from: number; readonly to: number }[] = [];
        const counts = new Map<string, number>();
        for (let child = first; child !== null && child.from < to; child = child.nextSibling) {
            const tag = child.name === "HTMLTag" ? HtmlTag.read(this.written(child)) : undefined;
            const count = counts.get(tag?.name ?? "") ?? 0;

            // open an element
            if (tag?.kind === "open") {
                open.push({ tag, from: child.from, to: child.to });
                counts.set(tag.name, count + 1);
            }
            // close it, and forget those left open in it
            else if (tag?.kind === "close" && count > 0) {
                let opening = open.pop();
                while (opening !== undefined && opening.tag.name !== tag.name) {
                    counts.set(opening.tag.name, (counts.get(opening.tag.name) ?? 0) - 1);
                    opening = open.pop();
                }
                counts.set(tag.name, count - 1);
                if (opening !== undefined) {
                    this.#pair(opening, child, effects);
                }
            }
        }

        // let the tags of unfinished text go on to its end
        for (const { tag, from } of this.#isWriting ? open : []) {
            const marks = HtmlTag.marks(tag);
            if (marks !== undefined) {
                effects.set(from, { kind: "open", marks });
            } else if (INLINE_TYPES.has(tag.name)) {
                effects.set(from, { kind: "node", node: null, to });
            }
        }

        return effects;
    }

    /** Add what two tags of an element do, none for an unknown or invalid one. */
    #pair(
        opening: { readonly tag: HtmlTag; readonly from: number; readonly to: number },
        closing: SyntaxNode,
        effects: Map<number, TagEffect>,
    ): void {
        // read a node from the text between the tags
        const marks = HtmlTag.marks(opening.tag);
        const type = INLINE_TYPES.get(opening.tag.name);
        const content = unescaped(this.#text.slice(opening.to, closing.from));
        const value = type?.value.safeParse(content).data;
        if (type !== undefined && value !== undefined) {
            const node = { type: type.name, value };
            effects.set(opening.from, { kind: "node", node, to: closing.to });
        }
        // else mark the text between them
        else if (marks !== undefined) {
            effects.set(opening.from, { kind: "open", marks });
            effects.set(closing.from, { kind: "close" });
        }
    }

    /** Add a child's text to spans. */
    #child(child: SyntaxNode, marks: Marks, spans: Piece[]): void {
        const written = this.#text.slice(child.from, child.to);
        const mark = MARKS[child.name];
        if (HIDDEN.has(child.name)) {
            return;
        }
        // mark the text in it
        else if (child.name === "InlineCode") {
            this.#add(this.#codeOf(child), { ...marks, code: true }, spans);
        } else if (mark !== undefined) {
            this.#walk(child.firstChild, child.from, child.to, { ...marks, [mark]: true }, spans);
        }
        // link its text to its address
        else if (child.name === "Link") {
            this.#link(child, marks, spans);
        } else if (child.name === "Autolink" || child.name === "URL") {
            const text = written.replace(/^<|>$/gu, "");
            const href = /^[a-z][a-z0-9+.-]*:/iu.test(text)
                ? text
                : text.includes("@")
                  ? `mailto:${text}`
                  : `https://${text}`;
            this.#add(text, { link: { href }, ...marks }, spans);
        }
        // read a formula as its node
        else if (child.name === "InlineMath") {
            spans.push({ node: { type: "math", value: written.slice(1, -1) } });
        }
        // read an icon as its node, and show any other image within text by its words
        else if (child.name === "Image") {
            const { source, alternative } = this.#imageOf(child);
            const icon = InlineIcon.icon(source);
            if (icon === undefined) {
                this.#add(alternative, marks, spans);
            } else {
                spans.push({ node: InlineIcon.node(icon) });
            }
        }
        // break the line
        else if (child.name === "HardBreak") {
            this.#add("\n", marks, spans);
        }
        // read an escaped character and an entity as what they stand for
        else if (child.name === "Escape") {
            this.#add(written.slice(1), marks, spans);
        } else if (child.name === "Entity") {
            this.#add(entityOf(written), marks, spans);
        }
        // read a line break, and any other tag as text
        else if (child.name === "HTMLTag") {
            this.#add(BREAK.test(written) ? "\n" : written, marks, spans);
        } else {
            this.#walk(child.firstChild, child.from, child.to, marks, spans);
        }
    }

    /** Add a link's words to spans, linked to its address when it has one. */
    #link(link: SyntaxNode, marks: Marks, spans: Piece[]): void {
        // take the words between its first two marks
        const href = this.#addressOf(link);
        const own = href === undefined ? marks : { ...marks, link: { href } };
        const [open, close] = link.getChildren("LinkMark");
        const from = open?.to ?? link.from;
        const subject = href === undefined ? undefined : Mention.subject(href);

        // read a mention as its node
        if (subject !== undefined && this.#text[from] === "@") {
            spans.push({ node: Mention.node(subject) });

            return;
        }

        // add the words, the brackets of an unlinked label with them
        if (href === undefined) {
            this.#add("[", marks, spans);
        }
        this.#walk(open?.nextSibling ?? null, from, close?.from ?? from, own, spans);

        // keep the brackets of an unlinked label
        if (href === undefined && close !== undefined) {
            this.#add(this.#plain(close.from, link.to), marks, spans);
        }
    }

    /** Add typed text to spans, each word that mentions a subject as its node outside a link. */
    #typed(from: number, to: number, marks: Marks, spans: Piece[]): void {
        // find the words, with the character before the text, which may join an at sign
        const mention = marks["link"] === undefined ? this.#mention : undefined;
        const before = Math.max(from - 1, 0);
        const written = mention === undefined ? "" : this.#text.slice(before, to);

        // add each that mentions a subject after the text before it
        let start = from;
        for (const { 0: typed, 1: word = "", index } of written.matchAll(MENTION_WORD)) {
            const at = before + index;
            const subject = at < from ? undefined : mention?.(word);
            if (subject !== undefined) {
                this.#add(this.#plain(start, at), marks, spans);
                spans.push({ node: Mention.node(subject) });
                start = at + typed.length;
            }
        }
        this.#add(this.#plain(start, to), marks, spans);
    }

    /** Add text to the last span with the same marks, else to a new one. */
    #add(text: string, marks: Marks, spans: Piece[]): void {
        const last = spans.at(-1);
        if (text === "") {
            return;
        } else if (
            last !== undefined &&
            "text" in last &&
            JSON.stringify(last.marks ?? {}) === JSON.stringify(marks)
        ) {
            last.text += text;
        } else {
            spans.push(Object.keys(marks).length === 0 ? { text } : { text, marks });
        }
    }

    /** Read code within text, its padding and the escapes of a table off. */
    #codeOf(code: SyntaxNode): string {
        // take the backticks off, and the pipes' escapes in a cell
        const written = this.#text.slice(code.from, code.to);
        const fence = /^`+/u.exec(written)?.[0].length ?? 0;
        let text = written.slice(fence, -fence).replace(/\n/gu, " ");
        for (let node = code.parent; node !== null; node = node.parent) {
            if (node.name === "TableCell") {
                text = text.replaceAll("\\|", "|");
            }
        }

        return /^ [\s\S]*[^ ][\s\S]* $/u.test(text) ? text.slice(1, -1) : text;
    }

    /** Read text between nodes; a line end and the next indent read as one space or a break. */
    #plain(from: number, to: number): string {
        return this.#text
            .slice(from, to)
            .replace(/[ \t]*\n[ \t]*/gu, this.#isBreaking ? "\n" : " ");
    }

    /** Read the address a link or an image has, or its label is defined for. */
    #addressOf(node: SyntaxNode): string | undefined {
        // take its own, after the words
        const close = node.getChildren("LinkMark")[1];
        const url = node.getChildren("URL").find(({ from }) => from > (close?.from ?? 0));
        if (url !== undefined) {
            return this.#text.slice(url.from, url.to).replace(/^<|>$/gu, "");
        }

        // else look up its label, or its text in brackets
        const label = node.getChild("LinkLabel");
        const [open] = node.getChildren("LinkMark");
        const written =
            label !== null && label.to - label.from > 2
                ? this.#text.slice(label.from, label.to)
                : open === undefined || close === undefined
                  ? ""
                  : `[${this.#text.slice(open.to, close.from)}]`;

        return this.#references.get(Inline.label(written));
    }

    /** Read an image: its address, and the words that stand for it. */
    #imageOf(node: SyntaxNode): { readonly source: string; readonly alternative: string } {
        const [open, close] = node.getChildren("LinkMark");
        const alternative =
            open === undefined || close === undefined ? "" : this.#text.slice(open.to, close.from);

        return {
            source: this.#addressOf(node) ?? "",
            alternative: alternative.replace(
                ESCAPED,
                (written, character?: string) => character ?? entityOf(written),
            ),
        };
    }
}
