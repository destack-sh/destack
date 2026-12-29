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
