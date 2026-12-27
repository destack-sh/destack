import { type SyntaxNode, type Tree, TreeFragment } from "@lezer/common";
import { GFM, parser } from "@lezer/markdown";
import { canonicalize, nth } from "@destack/schema";
import type { Subject } from "@destack/sync";
import { TextBlock } from "../sequence/block.ts";
import { closed } from "./close.ts";
import { Embed } from "./embed.ts";
import {
    ALERT,
    BRACKETS,
    CALLOUTS,
    kindOf,
    DETAILS,
    DETAILS_CLOSE,
    DETAILS_OPEN,
    INLINE_MATH,
    MATH,
    SUMMARY_HEADING,
} from "./dialect.ts";
import { Inline } from "./inline.ts";

/** The parser of Markdown with GitHub's extensions, math and toggles. */
const PARSER = parser.configure([GFM, MATH, INLINE_MATH, BRACKETS, DETAILS]);

/** The type of a toggle's opening while its blocks are read. */
const OPEN = "<details>";

/** The type of a toggle's closing while its blocks are read. */
const CLOSE = "</details>";

/** Markdown read as it is written, finished blocks staying the ones they are. */
export class MarkdownParser {
    /** The text so far. */
    #text = "";
    /** The parts of the last tree the next one takes over. */
    #fragments: readonly TreeFragment[] = [];
    /** The parts at the root, such as a list, with the blocks of each. */
    #sections: readonly Section[] = [];
    /** The blocks read last. */
    #blocks: readonly TextBlock[] = [];
    /** The addresses the text defines for its links, by their labels. */
    #references: ReadonlyMap<string, string> = new Map();
    /** Whether a line end in a paragraph is a break, as in pasted text. */
    readonly #isBreaking: boolean;
    /** Find the subject of a typed word, absent to read each as text. */
    readonly #mention: ((word: string) => Subject | undefined) | undefined;

    /** Read Markdown, a line end as a space and a typed word as text by default. */
    constructor(
        options: {
            readonly breaks?: boolean;
            readonly mention?: (word: string) => Subject | undefined;
        } = {},
    ) {
        this.#isBreaking = options.breaks === true;
        this.#mention = options.mention;
    }

    /** Read the text so far. */
    get text(): string {
        return this.#text;
    }

    /** Add text to the end. */
    append(text: string): void {
        // parse on from what the text does not change
        const from = this.#text.length;
        this.#text += text;
        const change = { fromA: from, toA: from, fromB: from, toB: this.#text.length };
        const kept = TreeFragment.applyChanges(this.#fragments, [change]);
        const tree = PARSER.parse(this.#text, kept);
        this.#fragments = TreeFragment.addTree(tree, kept);

        // read the sections anew that the text may change: the last, and all once an address is defined
        const references = referencesOf(tree, this.#text);
        const isSame = canonicalize([...references]) === canonicalize([...this.#references]);
        this.#references = references;
        const finished = new Map(
            isSame ? this.#sections.slice(0, -1).map((section) => [section.from, section]) : [],
        );
        const inline = new Inline(this.#text, references, this.#isBreaking, this.#mention);
        this.#sections = sectionsOf(tree, inline, finished);
    }

    /** Read the blocks, the last ones with their unfinished marks closed while they are written. */
    blocks(isWriting: boolean): readonly TextBlock[] {
        // read every section as it is
        const last = this.#sections.at(-1);
        if (!isWriting || last === undefined) {
            this.#blocks = TextBlock.kept(
                folded(this.#sections.flatMap(({ blocks }) => blocks)),
                this.#blocks,
            );

            return this.#blocks;
        }

        // else the last from its closed text, its places moved back into the whole
        const text = closed(this.#text.slice(last.from));
        const inline = new Inline(text, this.#references, this.#isBreaking, this.#mention);
        const reread = sectionsOf(PARSER.parse(text), inline, new Map(), last.from);
        this.#blocks = TextBlock.kept(
            folded([...this.#sections.slice(0, -1), ...reread].flatMap(({ blocks }) => blocks)),
            this.#blocks,
        );

        return this.#blocks;
    }
}

/** A part at the root of some Markdown, such as a list. */
interface Section {
    /** Where it starts. */
    readonly from: number;
    /** Where it ends. */
    readonly to: number;
    /** Its blocks. */
    readonly blocks: readonly TextBlock[];
}

/** Read the sections of a tree, those finished before as they were. */
function sectionsOf(
    tree: Tree,
    inline: Inline,
    finished: ReadonlyMap<number, Section>,
    offset = 0,
): Section[] {
    const sections: Section[] = [];
    for (let node = tree.topNode.firstChild; node !== null; node = node.nextSibling) {
        const { from, to } = node;
        const before = finished.get(from);
        sections.push(
            before?.to === to ? before : { from, to, blocks: blocksOf(node, inline, offset) },
        );
    }

    return sections;
}

/** Read the addresses a text defines for its links. */
function referencesOf(tree: Tree, text: string): Map<string, string> {
    const references = new Map<string, string>();
    for (let node = tree.topNode.firstChild; node !== null; node = node.nextSibling) {
        const label = node.name === "LinkReference" ? node.getChild("LinkLabel") : null;
        const url = label === null ? null : node.getChild("URL");
        if (label !== null && url !== null) {
            references.set(
                Inline.label(text.slice(label.from, label.to)),
                text.slice(url.from, url.to),
            );
        }
    }

    return references;
}

/** Read the blocks of a node, none for one that shows nothing. */
function blocksOf(node: SyntaxNode, inline: Inline, offset: number): TextBlock[] {
    // read a heading by its level
    const key = String(node.from + offset);
    const block = (
        type: string,
        value: TextBlock["value"],
        rest: Partial<TextBlock> = {},
    ): TextBlock[] => [{ key, type, value, spans: [], blocks: [], ...rest }];
    const heading = /^(?:ATX|Setext)Heading([1-6])$/u.exec(node.name);
    if (heading !== null) {
        const level = Number(nth(heading, 1));

        return block("heading", { level, isToggle: false }, { spans: inline.spans(node) });
    }

    // read each other type, none for what shows nothing
    switch (node.name) {
        case "Details":
            return detailsOf(key, inline.written(node));
        case "HTMLBlock":
        case "Paragraph": {
            const image = inline.image(node);
            const object = image === undefined ? undefined : Embed.object(image.source);
            // read a lone image of an object as its embed
            if (object !== undefined) {
                return block("embed", { object, layout: null, width: null, align: "start" });
            }
            // read any other image as an image
            else if (image !== undefined) {
                return block("image", image);
            }
            // read anything else as a paragraph
            else {
                return block("paragraph", null, { spans: inline.spans(node) });
            }
        }
        case "HorizontalRule":
            return block("divider", null);
        case "FencedCode":
        case "CodeBlock":
            return block(
                "codeBlock",
                { language: inline.language(node) },
                { spans: inline.code(node) },
            );
        case "MathBlock":
            return block("mathBlock", null, { spans: inline.math(node) });
        case "Blockquote": {
            const blocks = childrenOf(node, inline, offset);
            const first = blocks[0]?.type === "paragraph" ? node.getChild("Paragraph") : null;
            const alert = first === null ? null : ALERT.exec(inline.written(first));
            const kind = alert === null ? undefined : kindOf(nth(alert, 1));
            const value = kind === undefined ? undefined : { ...CALLOUTS[kind] };

            // read a quote, or a callout with the text after its alert
            return first === null || alert === null || value === undefined
                ? block("quote", null, { blocks })
                : block("callout", value, {
                      spans: inline.spans(first, first.from + alert[0].length),
                      blocks: blocks.slice(1),
                  });
        }
        case "BulletList":
        case "OrderedList":
            return itemsOf(node, inline, offset);
        case "Table": {
            const columns = inline.alignments(node).map((align, index) => ({
                id: columnOf(index),
                width: null,
                align,
                background: null,
            }));
            const value = { columns, hasHeaderRow: true, hasHeaderColumn: false };

            return block("table", value, { blocks: rowsOf(node, columns.length, inline, offset) });
        }
        default:
            return [];
    }
}

/** Read the blocks in a node. */
function childrenOf(node: SyntaxNode, inline: Inline, offset: number): TextBlock[] {
    const blocks: TextBlock[] = [];
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
        blocks.push(...blocksOf(child, inline, offset));
    }

    return folded(blocks);
}

/** Read a toggle's opening or closing. */
function detailsOf(key: string, written: string): TextBlock[] {
    // read a closing
    const opening = DETAILS_OPEN.exec(written);
    if (opening === null) {
        return [{ key, type: CLOSE, value: null, spans: [], blocks: [] }];
    }

    // read an opening, its summary and any heading level
    const summary = opening.groups?.["summary"] ?? "";
    const heading = SUMMARY_HEADING.exec(summary);
    const level = heading === null ? null : Number(heading.groups?.["level"]);
    const text = plainOf(heading?.groups?.["text"] ?? summary);
    const spans = text === "" ? [] : [{ text }];
    const open = { key, type: OPEN, value: level, spans, blocks: [] };

    // close it when the same block ends it
    const isClosed = DETAILS_CLOSE.test(opening.groups?.["rest"] ?? "");

    return isClosed ? folded([open, { ...open, type: CLOSE }]) : [open];
}

/** Fold the blocks between a toggle's opening and closing into the toggle. */
function folded(blocks: readonly TextBlock[]): TextBlock[] {
    // collect blocks into the innermost open toggle, else the top
    const top: TextBlock[] = [];
    const open: { readonly block: TextBlock; readonly blocks: TextBlock[] }[] = [];
    const into = (block: TextBlock) => (open.at(-1)?.blocks ?? top).push(block);
    for (const block of blocks) {
        // open a toggle, close the innermost, or add the block
        if (block.type === OPEN) {
            open.push({ block, blocks: [] });
        } else if (block.type === CLOSE) {
            const closing = open.pop();
            if (closing !== undefined) {
                into(toggleOf(closing.block, closing.blocks));
            }
        } else {
            into(block);
        }
    }

    // close the toggles still open, such as while typing
    for (let closing = open.pop(); closing !== undefined; closing = open.pop()) {
        into(toggleOf(closing.block, closing.blocks));
    }

    return top;
}

/** Build a toggle, or a toggle heading for an opening with a level. */
function toggleOf(opening: TextBlock, blocks: readonly TextBlock[]): TextBlock {
    const { key, spans } = opening;

    return typeof opening.value === "number"
        ? { key, type: "heading", value: { level: opening.value, isToggle: true }, spans, blocks }
        : { key, type: "toggle", value: null, spans, blocks };
}

/** Read the plain text of HTML. */
function plainOf(html: string): string {
    return html
        .replace(/<[^>]*>/gu, "")
        .replace(/&lt;/gu, "<")
        .replace(/&gt;/gu, ">")
        .replace(/&amp;/gu, "&")
        .trim();
}

/** Read the items of a list, each with its first line's text and the blocks after it. */
function itemsOf(list: SyntaxNode, inline: Inline, offset: number): TextBlock[] {
    const isNumbered = list.name === "OrderedList";
    const start = isNumbered ? inline.start(list) : 1;

    return list.getChildren("ListItem").map((item): TextBlock => {
        // take the text from a paragraph or task beside the mark
        const first = leading(item);
        const isTask = first?.name === "Task";
        const isText = first !== null && (isTask || first.name === "Paragraph");
        const blocks: TextBlock[] = [];
        for (let child = item.firstChild; child !== null; child = child.nextSibling) {
            if (!(isText && child.from === first.from)) {
                blocks.push(...blocksOf(child, inline, offset));
            }
        }
        const items = folded(blocks);
        const spans = isText ? inline.spans(first) : [];
        const style = isNumbered ? "number" : "bullet";

        return {
            key: String(item.from + offset),
            type: isTask ? "todo" : "list",
            value: isTask
                ? { isChecked: inline.isChecked(first) }
                : isNumbered
                  ? { style, start }
                  : { style },
            spans,
            blocks: items,
        };
    });
}

/** Find the first node of an item beside its mark, null for an empty one. */
function leading(item: SyntaxNode): SyntaxNode | null {
    let child = item.firstChild;
    while (child !== null && child.name === "ListMark") {
        child = child.nextSibling;
    }

    return child;
}

/** Read the rows of a table, the header first, each with a cell in every column. */
function rowsOf(table: SyntaxNode, columns: number, inline: Inline, offset: number): TextBlock[] {
    const rows: TextBlock[] = [];
    for (let row = table.firstChild; row !== null; row = row.nextSibling) {
        if (row.name === "TableHeader" || row.name === "TableRow") {
            const blocks = cellsOf(row, inline, offset);
            while (blocks.length < columns) {
                blocks.push(cellOf(`${row.from + offset}:${blocks.length}`, blocks.length));
            }
            rows.push({
                key: String(row.from + offset),
                type: "tableRow",
                value: { background: null },
                spans: [],
                blocks: blocks.slice(0, columns),
            });
        }
    }

    return rows;
}

/** Read the cells of a row in their columns, an empty one where it has none. */
function cellsOf(row: SyntaxNode, inline: Inline, offset: number): TextBlock[] {
    // start a column at each mark but one before every cell
    const cells: TextBlock[] = [];
    let isOpen = false;
    for (let child = row.firstChild; child !== null; child = child.nextSibling) {
        const key = `${row.from + offset}:${cells.length}`;
        if (child.name === "TableCell") {
            cells.push(cellOf(key, cells.length, inline.spans(child)));
            isOpen = false;
        } else if (child.name === "TableDelimiter") {
            if (isOpen) {
                cells.push(cellOf(key, cells.length));
            }
            isOpen = true;
        }
    }

    return cells;
}

/** Write a table's cell in a column. */
function cellOf(key: string, column: number, spans: TextBlock["spans"] = []): TextBlock {
    const value = { column: columnOf(column), background: null };

    return { key, type: "tableCell", value, spans, blocks: [] };
}

/** Make a column identifier from its index, since Markdown columns have none. */
function columnOf(index: number): string {
    return `column-${String(index)}`;
}
