import { type SyntaxNode, type Tree, TreeFragment } from "@lezer/common";
import { GFM, parser } from "@lezer/markdown";
import { canonicalize, type JsonValue, nth, present, schema } from "@destack/schema";
import type { Subject } from "@destack/sync";
import { TextBlock } from "../sequence/block.ts";
import { closed } from "./close.ts";
import { Embed } from "./embed.ts";
import { TEXT_DEPTH } from "../sequence/element.ts";
import { TextType, TextValue } from "../sequence/rich.ts";
import { ALERT, BRACKETS, CALLOUTS, INLINE_MATH, kindOf, MATH, TAGS } from "./dialect.ts";
import { BLOCK_TYPES, COLUMN, HtmlTag } from "./html.ts";
import { Inline } from "./inline.ts";

/** The parser of Markdown with GitHub's extensions, math and tags. */
const PARSER = parser.configure([GFM, MATH, INLINE_MATH, BRACKETS, TAGS]);

/** The type of a tag while the blocks between two are read. */
const TAG = "<>";

/** The value of a tag while the blocks between two are read. */
const TagValue = schema.object({
    /** The name in lowercase. */
    name: schema.string(),
    /** The attributes by name. */
    attributes: schema.record(schema.string(), schema.string()),
    /** Whether it opens or closes an element, or is a whole one. */
    kind: schema.enum(["open", "close", "empty"]),
    /** The tag as written. */
    written: schema.string(),
});

/** The tag as written of a tag's value. */
const WrittenTag = schema.looseObject({ written: schema.string() });

/** The tags without content. */
const VOID: ReadonlySet<string> = new Set(["col", "img"]);

/** The tags that show only within a toggle or a table, by the type of their block. */
const INNER = new Set(
    "<summary> <colgroup> <col> <thead> <tbody> <tfoot> <tr> <th> <td>".split(" "),
);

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
        const inline = new Inline(text, this.#references, this.#isBreaking, this.#mention, true);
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
        case "Tags":
            return insideOf(node, inline, offset);
        case "Tag": {
            const written = inline.written(node);
            const tag = HtmlTag.read(written);

            return tag === undefined
                ? block("paragraph", null, { spans: [{ text: written }] })
                : block(TAG, { ...tag, written });
        }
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
            // read a formula, else code
            if (inline.isMath(node)) {
                return block("mathBlock", null, { spans: inline.code(node) });
            }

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

            // read a quote with its first paragraph's text, or a callout with that after its alert
            const [spans, rest] = texted(blocks);

            return first === null || alert === null || value === undefined
                ? block("quote", null, { spans, blocks: rest })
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

/** Read the blocks in a node, those between two tags in their element. */
function childrenOf(node: SyntaxNode, inline: Inline, offset: number): TextBlock[] {
    return folded(insideOf(node, inline, offset));
}

/** Read the blocks in a node one after another. */
function insideOf(node: SyntaxNode, inline: Inline, offset: number): TextBlock[] {
    const blocks: TextBlock[] = [];
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
        blocks.push(...blocksOf(child, inline, offset));
    }

    return blocks;
}

/** An element whose tag is open, with the blocks after it. */
interface OpenElement {
    /** The block of the tag. */
    readonly block: TextBlock;
    /** The blocks after it so far. */
    readonly blocks: TextBlock[];
}

/** Fold the blocks between two tags into the block of their element. */
function folded(blocks: readonly TextBlock[]): TextBlock[] {
    // collect blocks into the innermost open element, else the top
    const top: TextBlock[] = [];
    const open: OpenElement[] = [];
    const counts = new Map<string, number>();
    const add = (added: readonly TextBlock[]) => {
        const into = open.at(-1)?.blocks ?? top;
        for (const block of added) {
            into.push(block);
        }
    };
    const close = (closing: string | null): boolean => {
        // fold the innermost element, and tell whether the tag closes it
        const element = present(open.pop(), "an open element");
        const { name } = TagValue.parse(element.block.value);
        counts.set(name, (counts.get(name) ?? 0) - 1);
        add(elementOf(element, name === closing));

        return name === closing;
    };
    for (const block of blocks) {
        // add a block, a whole element, or a tag without a pair or too deep as its text
        const tag = block.type === TAG ? TagValue.parse(block.value) : undefined;
        if (tag === undefined) {
            add([block]);
        } else if (tag.kind === "empty" || (tag.kind === "open" && VOID.has(tag.name))) {
            add(elementOf({ block, blocks: [] }, true));
        } else if (tag.kind === "open" && open.length === TEXT_DEPTH) {
            add([literal(block)]);
        } else if (tag.kind === "open") {
            open.push({ block, blocks: [] });
            counts.set(tag.name, (counts.get(tag.name) ?? 0) + 1);
        } else if ((counts.get(tag.name) ?? 0) === 0) {
            add([literal(block)]);
        }
        // close the elements up to the opening
        else {
            let isDone = false;
            while (!isDone) {
                isDone = close(tag.name);
            }
        }
    }

    // close the elements still open, such as while typing
    while (open.length > 0) {
        close(null);
    }

    return released(top);
}

/** Read an element as its block, followed by what does not belong in it. */
function elementOf({ block, blocks }: OpenElement, isClosed: boolean): TextBlock[] {
    // read a part of a toggle or a table, which its own element takes
    const { name, attributes } = TagValue.parse(block.value);
    const { key } = block;
    if (INNER.has(`<${name}>`)) {
        return [{ key, type: `<${name}>`, value: attributes, spans: [], blocks }];
    }
    // read a toggle, with a heading from its summary
    else if (name === "details") {
        const summary = blocks.find(({ type }) => type === "<summary>");
        const inside = summary?.blocks ?? [];
        const title = inside[0]?.type === "heading" ? inside[0] : undefined;
        const level = title === undefined ? null : TextValue.heading.parse(title.value).level;
        const [spans, others] =
            title === undefined ? texted(inside) : [title.spans, inside.slice(1)];
        const rest = [...others, ...released(blocks.filter((each) => each !== summary))];

        return [
            level === null
                ? { key, type: "toggle", value: null, spans, blocks: rest }
                : { key, type: "heading", value: { level, isToggle: true }, spans, blocks: rest },
        ];
    }
    // read a table, and an image
    else if (name === "table") {
        return tableOf(key, attributes, blocks);
    } else if (name === "img") {
        const value = { source: attributes["src"] ?? "", alternative: attributes["alt"] ?? "" };

        return value.source === ""
            ? [literal(block)]
            : [{ key, type: "image", value, spans: [], blocks: [] }];
    }
    // read a heading, with what follows its text after it
    else if (/^h[1-6]$/u.test(name)) {
        const [spans, rest] = texted(released(blocks));
        const value = { level: Number(name.slice(1)), isToggle: false };

        return [{ key, type: "heading", value, spans, blocks: [] }, ...rest];
    }

    // read any other type by its name, and an invalid one as text
    const type = present(BLOCK_TYPES.get(name), `the type of '${name}'`);
    const value = HtmlTag.value(type, attributes);
    const inner = released(blocks);
    const [spans, rest] = type.content === "text" ? texted(inner) : [[], inner];
    if (value === undefined) {
        const closing = { ...block, key: `${key}/`, value: { name, written: `</${name}>` } };

        return [literal(block), ...inner, ...(isClosed ? [literal(closing)] : [])];
    }
    // read an element without content, its label left out
    else if (type.children === "none") {
        const isLabel = isClosed && inner.length === 1 && inner[0]?.type === "paragraph";

        return [{ key, type: type.name, value, spans: [], blocks: [] }, ...(isLabel ? [] : inner)];
    }
    // read a paragraph that nothing closes without the blocks after it
    else if (name === "p" && !isClosed) {
        return [{ key, type: type.name, value, spans, blocks: [] }, ...rest];
    } else {
        return [{ key, type: type.name, value, spans, blocks: rest }];
    }
}

/** Read a table from the blocks in its element, followed by what is no row. */
function tableOf(
    key: string,
    attributes: Readonly<Record<string, string>>,
    blocks: readonly TextBlock[],
): TextBlock[] {
    // take the rows and columns out of the groups around them
    const parts = blocks.flatMap((block) =>
        /^<(?:colgroup|thead|tbody|tfoot)>$/u.test(block.type) ? block.blocks : [block],
    );
    const columnTags = parts.filter(({ type }) => type === "<col>");
    const rowTags = parts.filter(({ type }) => type === "<tr>");
    const cells = rowTags.map(({ blocks: row }) => row.filter(isCell));
    const rest = [
        ...parts.filter(({ type }) => type !== "<col>" && type !== "<tr>"),
        ...rowTags.flatMap(({ blocks: row }) => row.filter((each) => !isCell(each))),
    ];

    // read each column, a plain one where its tag is absent or invalid
    const count = cells.reduce((most, row) => Math.max(most, row.length), columnTags.length);
    const columns = Array.from({ length: Math.max(1, count) }, (_, index) => {
        const id = columnOf(index);
        const given = attributesOf(columnTags[index]);

        return COLUMN.value.parse(
            HtmlTag.value(COLUMN, { ...given, id }) ?? HtmlTag.value(COLUMN, { id }),
        );
    });

    // read which edges are headers, else from the cells
    const isRow = cells[0]?.every(isHeader) ?? true;
    const isColumn = cells.length > 1 && cells.every((row) => isHeader(row[0]));
    const value = {
        columns,
        hasHeaderRow: (attributes["hasHeaderRow"] ?? String(isRow)) === "true",
        hasHeaderColumn: (attributes["hasHeaderColumn"] ?? String(isColumn)) === "true",
    };

    // read each row with a cell in every column
    const rows = rowTags.map((row, rowIndex): TextBlock => {
        const inRow = columns.map((_, index): TextBlock => {
            // read the cell's text, and the blocks after it
            const cell = cells[rowIndex]?.[index];
            const [spans, nested] = texted(released(cell?.blocks ?? []));
            const { background } = attributesOf(cell);

            return {
                ...cellOf(cell?.key ?? `${row.key}:${String(index)}`, index, spans),
                value: { column: columnOf(index), background: hueOf(background) },
                blocks: nested,
            };
        });
        const { background } = attributesOf(row);

        return {
            key: row.key,
            type: "tableRow",
            value: { background: hueOf(background) },
            spans: [],
            blocks: inRow,
        };
    });

    return [{ key, type: "table", value, spans: [], blocks: rows }, ...released(rest)];
}

/** Report whether a block is a cell's element. */
function isCell({ type }: TextBlock): boolean {
    return type === "<td>" || type === "<th>";
}

/** Report whether a cell's element is a header's. */
function isHeader(cell: TextBlock | undefined): boolean {
    return cell?.type === "<th>";
}

/** Read the attributes that a block of a tag has as its value. */
function attributesOf(block: TextBlock | undefined): Record<string, string> {
    return schema.record(schema.string(), schema.string()).parse(block?.value ?? {});
}

/** Read a background, null for none or an unknown one. */
function hueOf(background: string | undefined): JsonValue {
    return TextType.background.value.safeParse(background).data ?? null;
}

/** Split blocks into a first paragraph's text and those after it, all for an empty one. */
function texted(blocks: readonly TextBlock[]): [TextBlock["spans"], readonly TextBlock[]] {
    const [first, ...rest] = blocks;

    return first?.type === "paragraph" && first.blocks.length === 0 && first.spans.length > 0
        ? [first.spans, rest]
        : [[], blocks];
}

/** Take the blocks out of the elements that show only within others. */
function released(blocks: readonly TextBlock[]): TextBlock[] {
    return blocks.flatMap((block) => (INNER.has(block.type) ? released(block.blocks) : [block]));
}

/** Read a tag as the text it is written as. */
function literal({ key, value }: TextBlock): TextBlock {
    const { written } = WrittenTag.parse(value);

    return { key, type: "paragraph", value: null, spans: [{ text: written }], blocks: [] };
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
