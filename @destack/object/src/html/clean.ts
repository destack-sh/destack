import { attributesOf, escapedHtml } from "../markdown/html.ts";
import type { HtmlPiece } from "./piece.ts";
import type { StyledElement, StyleSheet } from "./sheet.ts";
import { pictureOf, styleOf, writeStyle } from "./style.ts";

/** The deepest nesting, near the limit of browsers of 512 elements. */
const MAX_DEPTH = 500;

/** The longest copy in characters, as long as the longest email that a bridge reads. */
const MAX_LENGTH = 1_000_000;

/** The attributes of every element, beside the style. */
const COMMON = "align bgcolor dir height lang title valign width".split(" ");

/** The elements that stay without further attributes. */
const PLAIN_ELEMENTS =
    "abbr b big blockquote br caption center code dd div dl dt em h1 h2 h3 h4 h5 h6 i p pre s small span strike strong sub sup tbody tfoot thead tr u";

/** The elements that stay, with further attributes. */
const ELEMENTS = new Map<string, readonly string[]>([
    ...PLAIN_ELEMENTS.split(" ").map((name) => [name, []] as const),
    ["a", ["href"]],
    ["col", ["span"]],
    ["colgroup", ["span"]],
    ["font", ["color", "face", "size"]],
    ["hr", ["color", "size"]],
    ["img", ["alt", "border", "src"]],
    ["li", ["type", "value"]],
    ["ol", ["start", "type"]],
    ["table", ["background", "border", "cellpadding", "cellspacing", "role"]],
    ["td", ["background", "colspan", "nowrap", "rowspan"]],
    ["th", ["background", "colspan", "nowrap", "rowspan"]],
    ["ul", ["type"]],
]);

/** The elements that become a plain block. */
const BLOCKS: ReadonlySet<string> = new Set(
    "address article aside body figcaption figure footer form header html main nav section".split(
        " ",
    ),
);

/** The style of the page, which contains the margins of the content. */
const PAGE = styleOf("display: flow-root");

/** The elements without an end. */
const EMPTY: ReadonlySet<string> = new Set(["br", "col", "hr", "img"]);

/** The elements that end an open paragraph. */
const PARAGRAPH_ENDS: ReadonlySet<string> = new Set(
    "blockquote center dd div dl dt h1 h2 h3 h4 h5 h6 hr li ol p pre table ul".split(" "),
);

/** The elements that an end tag inside does not close. */
const SCOPES: ReadonlySet<string> = new Set(["caption", "table", "td", "th"]);

/** The groups of rows in a table. */
const SECTIONS = ["tbody", "tfoot", "thead"];

/** The scope of each element of a table, in which the element ends the others. */
const TABLE_PARENTS = new Map<string, readonly string[]>([
    ...["caption", "colgroup", ...SECTIONS].map((name) => [name, ["table"]] as const),
    ["col", ["colgroup", "table"]],
    ["tr", [...SECTIONS, "table"]],
    ["td", ["tr", ...SECTIONS, "table"]],
    ["th", ["tr", ...SECTIONS, "table"]],
]);

/** The open elements that an element ends, up to the lists around. */
const SIBLINGS: ReadonlyMap<string, readonly [readonly string[], readonly string[]]> = new Map([
    ["a", [["a"], []]],
    ["dd", [["dd", "dt"], ["dl"]]],
    ["dt", [["dd", "dt"], ["dl"]]],
    ["li", [["li"], ["ol", "ul"]]],
]);

/** The value of an attribute without control characters. */
const PLAIN = /^[^\p{Cc}]*$/u;

/** The protocols of a link. */
const LINKS: ReadonlySet<string> = new Set(["http:", "https:", "mailto:", "tel:"]);

/** A clean copy of an HTML text, written piece by piece. */
export class CleanHtml {
    /** The new Content-IDs of the pictures that go along. */
    readonly #pictures: ReadonlyMap<string, string>;
    /** The rules of the style blocks. */
    readonly #sheet: StyleSheet;
    /** The text so far. */
    readonly #written: string[] = [];
    /** The length of the text so far. */
    #length = 0;
    /** The names of the open elements, the innermost last. */
    readonly #open: string[] = [];
    /** The open elements as a rule matches. */
    readonly #path: StyledElement[] = [];

    /** Begin a copy with the pictures that go along and the rules of the text. */
    constructor(pictures: ReadonlyMap<string, string>, sheet: StyleSheet) {
        this.#pictures = pictures;
        this.#sheet = sheet;
    }

    /** Whether the copy or the work for the copy is too long. */
    get isTooLong(): boolean {
        return this.#length > MAX_LENGTH || this.#sheet.isTooLong;
    }

    /** Add the next piece. */
    add(piece: HtmlPiece): void {
        // write a text, whose entities stay
        if (piece.kind === "text") {
            this.#write(piece.source.replaceAll("<", "&lt;").replaceAll(">", "&gt;"));

            return;
        }

        // start or close a known element
        const name = BLOCKS.has(piece.name) ? "div" : piece.name;
        const allowed = ELEMENTS.get(name);
        if (allowed !== undefined && piece.isEnd) {
            const isTable = TABLE_PARENTS.has(name) || name === "table";
            this.#close([name], isTable ? new Set(["table"]) : SCOPES);
        } else if (allowed !== undefined) {
            this.#start(name, allowed, piece);
        }
    }

    /** Close every open element, and read the copy. */
    end(): string {
        this.#closeTo(0);

        return this.#written.join("");
    }

    /** Write some text of the copy. */
    #write(text: string): void {
        this.#written.push(text);
        this.#length += text.length;
    }

    /** Start an element, and close the elements that end there. */
    #start(name: string, allowed: readonly string[], { name: tag, source }: HtmlTagPiece): void {
        // close down to the parent of an element of a table, and skip one outside
        const parents = TABLE_PARENTS.get(name);
        const parent = this.#open.findLastIndex((each) => parents?.includes(each) === true);
        if (parents !== undefined && parent === -1) {
            return;
        } else if (parents !== undefined) {
            this.#closeTo(parent + 1);
        }

        // close an open paragraph and an open sibling
        if (PARAGRAPH_ENDS.has(name)) {
            this.#close(["p"], SCOPES);
        }
        const [siblings, lists] = SIBLINGS.get(name) ?? [[], []];
        this.#close(siblings, new Set([...SCOPES, ...lists]));

        // skip a picture without an address, and what is too deep
        const given = readAttributes(source);
        const attributes = this.#clean(given, allowed);
        const isMissing = name === "img" && !attributes.has("src");
        if (isMissing || this.#open.length >= MAX_DEPTH) {
            return;
        }

        // write the rules for the element before the element's own style
        this.#path.push({ tag, marks: marksOf(given) });
        const styled = writeStyle([
            ...(tag === "body" ? PAGE : []),
            ...this.#sheet.declarations(this.#path),
            ...styleOf(given.get("style") ?? ""),
        ]);
        if (styled !== "") {
            attributes.set("style", styled);
        }

        // write the tag
        const written = [...attributes].map(([each, value]) => ` ${each}="${escapedHtml(value)}"`);
        this.#write(`<${name}${written.join("")}>`);
        if (EMPTY.has(name)) {
            this.#path.pop();
        } else {
            this.#open.push(name);
        }
    }

    /** Close the innermost of some elements with those inside, none beyond a scope. */
    #close(names: readonly string[], scope: ReadonlySet<string>): void {
        // skip the search where none is open
        if (!names.some((name) => this.#open.includes(name))) {
            return;
        }

        // search from the innermost
        const at = this.#open.findLastIndex((name) => names.includes(name) || scope.has(name));
        if (names.includes(this.#open[at] ?? "")) {
            this.#closeTo(at);
        }
    }

    /** Close the elements down to a depth. */
    #closeTo(depth: number): void {
        this.#path.splice(depth);
        for (const name of this.#open.splice(depth).toReversed()) {
            this.#write(`</${name}>`);
        }
    }

    /** Clean the attributes that stay by kind. */
    #clean(given: ReadonlyMap<string, string>, allowed: readonly string[]): Map<string, string> {
        const attributes = new Map<string, string>();
        for (const [name, value] of given) {
            const isAllowed = COMMON.includes(name) || allowed.includes(name);
            const clean =
                !isAllowed || !PLAIN.test(value)
                    ? undefined
                    : name === "href"
                      ? linkOf(value)
                      : name === "src"
                        ? this.#pictureOf(value)
                        : name === "background"
                          ? pictureOf(value)
                          : value;
            if (clean !== undefined && clean !== "") {
                attributes.set(name, clean);
            }
        }

        return attributes;
    }

    /** Read the address of a picture: one that goes along, or one of the web. */
    #pictureOf(address: string): string | undefined {
        // read one of the web
        const [, given] = /^cid:(.*)$/iu.exec(address) ?? [];
        if (given === undefined) {
            return pictureOf(address);
        }

        // read the new identifier of one that goes along
        const contentId = this.#pictures.get(given);

        return contentId === undefined ? undefined : `cid:${contentId}`;
    }
}

/** A tag of an HTML text. */
type HtmlTagPiece = Extract<HtmlPiece, { readonly kind: "tag" }>;

/** Read the attributes of a tag by name in lowercase, the first of each name. */
function readAttributes(source: string): ReadonlyMap<string, string> {
    const given = new Map<string, string>();
    for (const [written, value] of attributesOf(source)) {
        const name = written.toLowerCase();
        given.set(name, given.get(name) ?? value.trim());
    }

    return given;
}

/** List the classes and the identifier of an element, as written in a selector. */
function marksOf(given: ReadonlyMap<string, string>): ReadonlySet<string> {
    const classes = (given.get("class") ?? "").split(/\s+/u).filter((each) => each !== "");
    const id = given.get("id") ?? "";

    return new Set([...classes.map((each) => `.${each}`), ...(id === "" ? [] : [`#${id}`])]);
}

/** Read the address of a link outside the space. */
function linkOf(address: string): string | undefined {
    const url = URL.parse(address.replace(/^\/\//u, "https://"));

    return url !== null && LINKS.has(url.protocol) ? url.href : undefined;
}
