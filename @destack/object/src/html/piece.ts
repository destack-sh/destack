/** A piece of an HTML text: plain text, or a tag. */
export type HtmlPiece =
    | { readonly kind: "text"; readonly source: string }
    | {
          readonly kind: "tag";
          /** The name in lowercase. */
          readonly name: string;
          /** Whether the tag ends an element. */
          readonly isEnd: boolean;
          /** The tag as written. */
          readonly source: string;
          /** What stands inside a silent element, empty for every other. */
          readonly content: string;
      };

/** The elements whose content nobody reads. */
const SILENT: ReadonlySet<string> = new Set(
    "audio canvas iframe math noembed noframes object script select style svg template textarea title video xmp".split(
        " ",
    ),
);

/** The start of a tag, after the bracket. */
const TAG_START = /(\/?)([a-z][a-z\d-]{0,30})/iuy;

/** Read the pieces of a stranger's HTML text in one pass. */
export function* piecesOf(html: string): Generator<HtmlPiece> {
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
            const isSilent = SILENT.has(name) && !isEnd && html[end - 2] !== "/";
            at = isSilent ? contentEndOf(html, name, end) : end;
            yield {
                kind: "tag",
                name,
                isEnd,
                source: html.slice(open, end),
                content: html.slice(end, at),
            };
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
