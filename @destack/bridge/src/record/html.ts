import type { TextBlock, TextSpan } from "@destack/object";
import { schema } from "@destack/schema";

/** The marks that a written text can have, the outermost first, with their tags. */
const STYLES = { bold: "strong", italic: "em", underline: "u", strike: "s", code: "code" } as const;

/** The value of a heading. */
const Heading = schema.looseObject({ level: schema.number().int().min(1).max(6) });

/** The value of a list item. */
const ListItem = schema.looseObject({
    style: schema.string(),
    start: schema.number().int().default(1),
});

/** The value of a link. */
const Link = schema.looseObject({ href: schema.string() });

/** The characters of HTML entities. */
const ENTITIES: Readonly<Record<string, string>> = {
    "&nbsp;": " ",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
    "&amp;": "&",
};

/** The last character of Unicode. */
const LAST_CODE = 0x10ffff;

/** What a tag becomes at its start and at its end. */
type TagMarks = readonly [string, string];

/** The Markdown of each tag of a formatted text, at its start and at its end. */
const MARKS: ReadonlyMap<string, TagMarks> = new Map([
    ["a", ["", ""]],
    ["b", ["**", "**"]],
    ["br", ["\n", "\n"]],
    ["div", ["", "\n\n"]],
    ["em", ["*", "*"]],
    ["h1", ["", "\n\n"]],
    ["h2", ["", "\n\n"]],
    ["h3", ["", "\n\n"]],
    ["h4", ["", "\n\n"]],
    ["h5", ["", "\n\n"]],
    ["h6", ["", "\n\n"]],
    ["html-blob", ["", ""]],
    ["i", ["*", "*"]],
    ["li", ["\n- ", ""]],
    ["ol", ["", "\n\n"]],
    ["p", ["", "\n\n"]],
    ["span", ["", ""]],
    ["strong", ["**", "**"]],
    ["u", ["", ""]],
    ["ul", ["", "\n\n"]],
]);

/** The edge of a block, where several are one line end. */
const BLOCK = "\v";

/** The edge of a paragraph, with an empty line. */
const PARAGRAPH = "\n\n";

/** The breaks of each tag in plain text. */
const BREAKS: ReadonlyMap<string, TagMarks> = new Map([
    ["blockquote", [PARAGRAPH, PARAGRAPH]],
    ["br", ["\n", ""]],
    ["div", [BLOCK, BLOCK]],
    ["h1", [PARAGRAPH, PARAGRAPH]],
    ["h2", [PARAGRAPH, PARAGRAPH]],
    ["h3", [PARAGRAPH, PARAGRAPH]],
    ["h4", [PARAGRAPH, PARAGRAPH]],
    ["h5", [PARAGRAPH, PARAGRAPH]],
    ["h6", [PARAGRAPH, PARAGRAPH]],
    ["li", ["\n- ", ""]],
    ["ol", [PARAGRAPH, PARAGRAPH]],
    ["p", [PARAGRAPH, PARAGRAPH]],
    ["table", [PARAGRAPH, PARAGRAPH]],
    ["td", ["", " "]],
    ["th", ["", " "]],
    ["tr", [BLOCK, BLOCK]],
    ["ul", [PARAGRAPH, PARAGRAPH]],
]);

/** The address of a link's tag. */
const HREF = /\bhref="([^"]*)"/iu;

/** A piece of an HTML text: plain text, or a tag. */
type HtmlPiece =
    | { readonly kind: "text"; readonly source: string }
    | {
          readonly kind: "tag";
          /** The name in lowercase. */
          readonly name: string;
          /** Whether the tag ends an element. */
          readonly isEnd: boolean;
          /** The tag as written. */
          readonly source: string;
      };

/** The elements whose content nobody reads. */
const SILENT: ReadonlySet<string> = new Set(["script", "style", "title"]);

/** The start of a tag, after its bracket. */
const TAG_START = /(\/?)([a-z][a-z\d-]{0,30})/iuy;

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
            if (piece.kind === "tag" && MARKS.has(piece.name)) {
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
            const marks = piece.kind === "tag" ? MARKS.get(piece.name) : undefined;
            const address = piece.kind === "tag" ? HREF.exec(piece.source)?.[1] : undefined;
            if (piece.kind === "text" || marks === undefined) {
                written.push(piece.source);
            }
            // open a link once it ends
            else if (piece.name === "a" && piece.isEnd && link !== undefined) {
                written[link.at] = "[";
                written.push(`](${link.address})`);
                link = undefined;
            } else if (piece.name === "a" && address !== undefined) {
                link = { at: written.length, address };
                written.push("");
            } else {
                written.push(marks[piece.isEnd ? 1 : 0]);
            }
        }

        return Html.decode(written.join(""))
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
                    : (BREAKS.get(piece.name)?.[piece.isEnd ? 1 : 0] ?? ""),
            );
        }

        return Html.decode(written.join(""))
            .replaceAll(/[^\S\n\v]+/gu, " ")
            .replaceAll(/ ?\v[ \v]*/gu, "\n")
            .replaceAll(/ ?\n ?/gu, "\n")
            .replaceAll(/\n{3,}/gu, "\n\n")
            .trim();
    }

    /**
     * Write a formatted text for an email.
     *
     * It knows paragraphs, headings, quotes, lists, code, rules and the marks of text.
     */
    static of(blocks: readonly TextBlock[]): Html {
        return new Html(blocksOf(blocks));
    }

    /** Encode the characters that HTML reads as markup, the ampersand first. */
    static encode(text: string): string {
        return ['"', "<", ">"].reduce(
            (before, character) => before.replaceAll(character, entityOf(character)),
            text.replaceAll("&", "&amp;"),
        );
    }

    /** Decode the entities of a text, the ampersand last. */
    static decode(text: string): string {
        // decode numbers, except one without a character
        const numbered = text.replaceAll(/&#(?:x([\da-f]+)|(\d+));/giu, (entity, hex, decimal) => {
            const code = Number.parseInt(String(hex ?? decimal), hex === undefined ? 10 : 16);

            return code > 0 && code <= LAST_CODE ? String.fromCodePoint(code) : entity;
        });

        return Object.entries(ENTITIES).reduce(
            (before, [entity, character]) => before.replaceAll(entity, character),
            numbered,
        );
    }
}

/** Read the pieces of an HTML text in one pass, as strangers write it. */
function* piecesOf(html: string): Generator<HtmlPiece> {
    let at = 0;
    while (at < html.length) {
        // read the text up to the next bracket
        const open = html.indexOf("<", at);
        if (open !== at) {
            yield { kind: "text", source: html.slice(at, open === -1 ? undefined : open) };
        }
        if (open === -1) {
            return;
        }

        // skip a comment, and everything after one without an end
        TAG_START.lastIndex = open + 1;
        const [, slash, written] = TAG_START.exec(html) ?? [];
        if (html.startsWith("<!", open)) {
            const mark = html.startsWith("<!--", open) ? "-->" : ">";
            at = endOf(html, mark, open + 2);
        }
        // read a bracket alone as text
        else if (written === undefined) {
            yield { kind: "text", source: "<" };
            at = open + 1;
        }
        // read a tag, and skip the content of a silent one
        else {
            const name = written.toLowerCase();
            const isEnd = slash === "/";
            const end = endOf(html, ">", open + 1);
            yield { kind: "tag", name, isEnd, source: html.slice(open, end) };
            at = !isEnd && SILENT.has(name) ? contentEndOf(html, name, end) : end;
        }
    }
}

/** Find the end of a mark, the end of the text without one. */
function endOf(html: string, mark: string, from: number): number {
    const found = html.indexOf(mark, from);

    return found === -1 ? html.length : found + mark.length;
}

/** Find the end tag of an element, the end of the text without one. */
function contentEndOf(html: string, name: string, from: number): number {
    const end = new RegExp(`</${name}`, "giu");
    end.lastIndex = from;

    return end.exec(html)?.index ?? html.length;
}

/** Find the entity of a character, the character itself without one. */
function entityOf(character: string): string {
    return Object.entries(ENTITIES).find(([, each]) => each === character)?.[0] ?? character;
}

/** Write blocks, the items of one list together. */
function blocksOf(blocks: readonly TextBlock[]): string {
    // group the items that follow each other
    const written: string[] = [];
    let open: "ul" | "ol" | undefined;
    for (const block of blocks) {
        // end a list before another block or style
        const item = block.type === "list" ? ListItem.parse(block.value) : undefined;
        const list = item === undefined ? undefined : item.style === "number" ? "ol" : "ul";
        if (open !== undefined && open !== list) {
            written.push(`</${open}>`);
        }

        // start a list before its first item
        if (item !== undefined && open !== list) {
            const start = list === "ol" && item.start !== 1 ? ` start="${item.start}"` : "";
            written.push(`<${list}${start}>`);
        }
        open = list;
        written.push(blockOf(block));
    }

    return [...written, ...(open === undefined ? [] : [`</${open}>`])].join("");
}

/** Write a block with the blocks inside. */
function blockOf({ type, value, spans, blocks }: TextBlock): string {
    // write its text and the blocks inside first
    const text = spansOf(spans);
    const inside = blocksOf(blocks);
    if (type === "list") {
        return `<li>${text}${inside}</li>`;
    } else if (type === "heading") {
        const { level } = Heading.parse(value);

        return `<h${level}>${text}</h${level}>${inside}`;
    } else if (type === "quote") {
        return `<blockquote>${text}${inside}</blockquote>`;
    } else if (type === "codeBlock") {
        return `<pre><code>${text}</code></pre>`;
    } else if (type === "divider") {
        return "<hr>";
    } else if (type === "paragraph") {
        return `<p>${text === "" ? "<br>" : text}</p>${inside}`;
    }

    // refuse a block that only a space shows
    throw new TypeError(`block ${type} is invalid: must be one that an email shows`);
}

/** Write text with its marks. */
function spansOf(spans: readonly TextSpan[]): string {
    const written = spans.map((span) => {
        // refuse a node, which only a space can show
        if (!("text" in span)) {
            throw new TypeError("text is invalid: must be without mentions and other nodes");
        }

        // write the marks from the inside
        const { marks = {} } = span;
        const text = Html.encode(span.text).replaceAll("\n", "<br>");
        const styled = Object.entries(STYLES)
            .toReversed()
            .filter(([name]) => marks[name] !== undefined)
            .reduce((inner, [, tag]) => `<${tag}>${inner}</${tag}>`, text);
        const link = marks["link"] === undefined ? undefined : Link.parse(marks["link"]);

        return link === undefined ? styled : `<a href="${Html.encode(link.href)}">${styled}</a>`;
    });

    return written.join("");
}
