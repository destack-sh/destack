import { schema } from "@destack/schema";
import { attributesOf, escapedHtml, unescaped } from "../markdown/html.ts";
import { TextValue } from "../sequence/rich.ts";
import { TextBlock } from "../sequence/block.ts";
import type { TextSpan } from "../sequence/mark.ts";
import { CleanHtml } from "./clean.ts";
import { piecesOf } from "./piece.ts";
import { isWide, StyleSheet } from "./sheet.ts";

/** The tag of each text mark, outermost first. */
const STYLES = { bold: "strong", italic: "em", underline: "u", strike: "s", code: "code" } as const;

/** The value of a heading. */
const Heading = schema.looseObject({ level: schema.number().int().min(1).max(6) });

/** The value of a list item. */
const ListItem = schema.looseObject({
    style: schema.string(),
    start: schema.number().int().default(1),
});

/** The edge of a block, where several are one line end. */
const BLOCK = "\v";

/** The edge of a paragraph, with an empty line. */
const PARAGRAPH = "\n\n";

/** What a tag becomes at the start and at the end. */
interface TagMarks {
    /** The Markdown, absent for a tag that stays as text. */
    readonly markdown?: readonly [string, string];
    /** The breaks in plain text, absent for none. */
    readonly text?: readonly [string, string];
}

/** The marks of a tag with paragraphs around. */
const SECTION: TagMarks = { markdown: ["", PARAGRAPH], text: [PARAGRAPH, PARAGRAPH] };

/** The marks of each tag. */
const MARKS: ReadonlyMap<string, TagMarks> = new Map([
    ["a", { markdown: ["", ""] }],
    ["b", { markdown: ["**", "**"] }],
    ["blockquote", { text: [PARAGRAPH, PARAGRAPH] }],
    ["br", { markdown: ["\n", "\n"], text: ["\n", ""] }],
    ["div", { markdown: ["", PARAGRAPH], text: [BLOCK, BLOCK] }],
    ["em", { markdown: ["*", "*"] }],
    ["h1", SECTION],
    ["h2", SECTION],
    ["h3", SECTION],
    ["h4", SECTION],
    ["h5", SECTION],
    ["h6", SECTION],
    ["html-blob", { markdown: ["", ""] }],
    ["i", { markdown: ["*", "*"] }],
    ["li", { markdown: ["\n- ", ""], text: ["\n- ", ""] }],
    ["ol", SECTION],
    ["p", SECTION],
    ["span", { markdown: ["", ""] }],
    ["strong", { markdown: ["**", "**"] }],
    ["table", { text: [PARAGRAPH, PARAGRAPH] }],
    ["td", { text: ["", " "] }],
    ["th", { text: ["", " "] }],
    ["tr", { text: [BLOCK, BLOCK] }],
    ["u", { markdown: ["", ""] }],
    ["ul", SECTION],
]);

/** A text of a stranger that can contain HTML. */
export class Html {
    /** The text as written. */
    readonly source: string;

    /** Read a text. */
    constructor(source: string) {
        this.source = source;
    }

    /** Whether the text has a tag that formats it. */
    get isFormatted(): boolean {
        for (const piece of piecesOf(this.source)) {
            if (piece.kind === "tag" && MARKS.get(piece.name)?.markdown !== undefined) {
                return true;
            }
        }

        return false;
    }

    /** Convert the text to Markdown, a plain one as it is. */
    markdown(): string {
        // return plain text as it is
        if (!this.isFormatted) {
            return this.source;
        }

        // replace the known tags
        const written: string[] = [];
        let link: { readonly at: number; readonly address: string } | undefined;
        for (const piece of piecesOf(this.source)) {
            const marks = piece.kind === "tag" ? MARKS.get(piece.name)?.markdown : undefined;
            const isLink = piece.kind === "tag" && piece.name === "a" && !piece.isEnd;
            const address = isLink ? attributeOf(piece.source, "href") : undefined;
            if (piece.kind === "text" || marks === undefined) {
                written.push(unescaped(piece.source));
            }
            // open a link once it ends
            else if (piece.name === "a" && piece.isEnd && link !== undefined) {
                written[link.at] = "[";
                written.push(`](${link.address})`);
                link = undefined;
            } else if (address !== undefined) {
                link = { at: written.length, address };
                written.push("");
            } else {
                written.push(marks[piece.isEnd ? 1 : 0]);
            }
        }

        return written
            .join("")
            .replaceAll(/\n{3,}/gu, "\n\n")
            .trim();
    }

    /** Read the text without its markup. */
    text(): string {
        // turn blocks into lines, where the line ends of the source are spaces
        const written: string[] = [];
        for (const piece of piecesOf(this.source)) {
            written.push(
                piece.kind === "text"
                    ? piece.source.replaceAll(/\s+/gu, " ")
                    : (MARKS.get(piece.name)?.text?.[piece.isEnd ? 1 : 0] ?? ""),
            );
        }

        return unescaped(written.join(""))
            .replaceAll(/[^\S\n\v]+/gu, " ")
            .replaceAll(/ ?\v[ \v]*/gu, "\n")
            .replaceAll(/ ?\n ?/gu, "\n")
            .replaceAll(/\n{3,}/gu, "\n\n")
            .trim();
    }

    /**
     * Clean the text to elements and styles that stay in place, with some of the pictures.
     *
     * The rules of style blocks move to the elements, as on a wide and light screen.
     * The map has the new Content-ID of each picture that goes along.
     * A text that is too long gives undefined.
     */
    clean(pictures: ReadonlyMap<string, string>): Html | undefined {
        // read the style blocks
        const sheet = new StyleSheet();
        for (const piece of piecesOf(this.source)) {
            const isStyle = piece.kind === "tag" && piece.name === "style";
            if (isStyle && isWide(attributeOf(piece.source, "media") ?? "")) {
                sheet.add(piece.content);
            }
        }

        // write the clean copy
        const copy = new CleanHtml(pictures, sheet);
        for (const piece of piecesOf(this.source)) {
            copy.add(piece);
            if (copy.isTooLong) {
                return undefined;
            }
        }

        return new Html(copy.end());
    }

    /**
     * Write formatted text as HTML.
     *
     * It supports paragraphs, headings, quotes, lists, code, dividers and text marks.
     */
    static of(blocks: readonly TextBlock[]): Html {
        return new Html(blocksOf(blocks));
    }

    /** Decode the entities of a text. */
    static decode(text: string): string {
        return unescaped(text);
    }
}

/** Read an attribute of a tag by name in lowercase, undefined for none. */
function attributeOf(source: string, name: string): string | undefined {
    const attributes = [...attributesOf(source)];

    return attributes.find(([each]) => each.toLowerCase() === name)?.[1];
}

/** Write blocks, with consecutive items in one list. */
function blocksOf(blocks: readonly TextBlock[]): string {
    // group consecutive list items
    const written: string[] = [];
    let open: "ul" | "ol" | undefined;
    for (const [index, block] of blocks.entries()) {
        // end the open list
        const list = listOf(block);
        if (open !== undefined && open !== list) {
            written.push(`</${open}>`);
        }

        // start a new list
        if (list !== undefined && open !== list) {
            const end = blocks.findIndex((each, at) => at > index && listOf(each) !== list);
            const items = blocks.slice(index, end === -1 ? undefined : end);
            const { start } = ListItem.parse(block.value);
            const first = list === "ol" && start !== 1 ? ` start="${start}"` : "";
            written.push(`<${list}${directionOf(items)}${first}>`);
        }
        open = list;
        written.push(blockOf(block));
    }

    return [...written, ...(open === undefined ? [] : [`</${open}>`])].join("");
}

/** Read the list element of a block, undefined for one outside a list. */
function listOf({ type, value }: TextBlock): "ul" | "ol" | undefined {
    if (type !== "list") {
        return undefined;
    }

    return ListItem.parse(value).style === "number" ? "ol" : "ul";
}

/** Write the direction of blocks as an attribute, empty for blocks without a letter. */
function directionOf(blocks: readonly TextBlock[]): string {
    const direction = TextBlock.direction(blocks);

    return direction === undefined ? "" : ` dir="${direction}"`;
}

/** Write a block and its children. */
function blockOf(block: TextBlock): string {
    // write the text, the children and the direction
    const { type, value, spans, blocks } = block;
    const text = spansOf(spans);
    const inside = blocksOf(blocks);
    const direction = directionOf([block]);
    if (type === "list") {
        return `<li>${text}${inside}</li>`;
    } else if (type === "heading") {
        const { level } = Heading.parse(value);

        return `<h${level}${direction}>${text}</h${level}>${inside}`;
    } else if (type === "quote") {
        return `<blockquote${direction}>${text}${inside}</blockquote>`;
    } else if (type === "codeBlock") {
        return `<pre><code>${text}</code></pre>`;
    } else if (type === "divider") {
        return "<hr>";
    } else if (type === "paragraph") {
        return `<p${direction}>${text === "" ? "<br>" : text}</p>${inside}`;
    }

    // refuse other blocks
    throw new TypeError(`block ${type} is invalid: must be one with an element of HTML`);
}

/** Write spans with their marks. */
function spansOf(spans: readonly TextSpan[]): string {
    const written = spans.map((span) => {
        // refuse mentions and other nodes
        if (!("text" in span)) {
            throw new TypeError("text is invalid: must be without mentions and other nodes");
        }

        // apply the marks, innermost first
        const { marks = {} } = span;
        const text = escapedHtml(span.text).replaceAll("\n", "<br>");
        const styled = Object.entries(STYLES)
            .toReversed()
            .filter(([name]) => marks[name] !== undefined)
            .reduce((inner, [, tag]) => `<${tag}>${inner}</${tag}>`, text);

        // add a link to an outside address
        const link = TextValue.link.safeParse(marks["link"]);

        return link.success ? `<a href="${escapedHtml(link.data.href)}">${styled}</a>` : styled;
    });

    return written.join("");
}
