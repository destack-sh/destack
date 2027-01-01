import type { TextBlock } from "../sequence/block.ts";
import { type TextBlockNode, type TextSpan, TextValue } from "../sequence/index.ts";
import { kindWith } from "./dialect.ts";
import { Embed } from "./embed.ts";
import { BLOCK_END, BLOCK_TYPES, escapedHtml, HtmlTag } from "./html.ts";
import type { MentionForm } from "./mention.ts";
import { MarkdownParser } from "./parser.ts";
import { addressOf, encoded, escaped, literal, Writer } from "./writer.ts";
import type { Subject } from "@destack/sync";

/** The first characters of block marks: headings, quotes, lists, rules, fences and math. */
const MARKERS = /^[#>*+\-_`$\d]/u;

/** The blocks a fence and a space start. */
const FENCED: ReadonlySet<string> = new Set(["codeBlock", "mathBlock"]);

/** The largest number an item of a list starts with. */
const MAX_NUMBER = 999_999_999;

/** A list's item that may stand right below the text of the item it is in. */
const TIGHT_ITEM = /^(?:-|1\.) \S/u;

/** A paragraph without text, which keeps the one after it from giving its text to their block. */
const EMPTY: TextBlock = { key: "", type: "paragraph", value: null, spans: [], blocks: [] };

/** The text appended to a line start to parse its block. */
const PROBE = "x";

/** Text as Markdown writes it, with GitHub's tables, task lists and strikethrough. */
export const Markdown = {
    /** Read the blocks of Markdown, with optional line breaks in paragraphs, and typed mentions. */
    parse(
        text: string,
        options: {
            readonly breaks?: boolean;
            readonly mention?: (word: string) => Subject | undefined;
        } = {},
    ): readonly TextBlock[] {
        const parser = new MarkdownParser(options);
        parser.append(text);

        return parser.blocks(false);
    },

    /** Read the block that a typed line start marks, such as `# `. */
    prefix(written: string): TextBlockNode | undefined {
        // skip lines that start as plain text
        if (!MARKERS.test(written)) {
            return undefined;
        }

        // read a mark followed by text, such as a heading's
        const [marked, ...rest] = Markdown.parse(`${written}${PROBE}`);
        const nested = marked?.blocks[0];
        const isProbed =
            marked !== undefined &&
            rest.length === 0 &&
            marked.type !== "paragraph" &&
            (isProbe(marked.spans)
                ? marked.blocks.length === 0
                : marked.spans.length === 0 &&
                  marked.blocks.length === 1 &&
                  nested?.type === "paragraph" &&
                  isProbe(nested.spans));
        if (isProbed) {
            return { type: marked.type, value: marked.value, depth: 0 };
        }

        // read a mark alone, such as a rule, or a fence with a trailing space
        const [alone, ...others] = Markdown.parse(written.trimEnd());
        const isAlone =
            alone !== undefined &&
            others.length === 0 &&
            alone.spans.length === 0 &&
            alone.blocks.length === 0 &&
            (alone.type === "divider" || (written.endsWith(" ") && FENCED.has(alone.type)));

        return isAlone ? { type: alone.type, value: alone.value, depth: 0 } : undefined;
    },

    /** Write blocks as Markdown, mentions in a form, and what it has no writing for as tags. */
    stringify(
        blocks: readonly TextBlock[],
        label: (subject: Subject) => string = (subject) => subject.id,
        form: MentionForm = "link",
    ): string {
        return new BlockWriter(label, form).lines(blocks).join("\n");
    },

    /** Write plain text as Markdown that shows the same characters. */
    plain(text: string): string {
        const paragraphs = text.split(/\n{2,}/u).map((each, index) => ({
            key: String(index),
            type: "paragraph",
            value: null,
            spans: [{ text: each }],
            blocks: [],
        }));

        return Markdown.stringify(paragraphs);
    },

    /** Write spans as one line of Markdown, mentions in a form. */
    inline(
        spans: readonly TextSpan[],
        label: (subject: Subject) => string = (subject) => subject.id,
        form: MentionForm = "link",
    ): string {
        return Writer.write(spans, label, form);
    },
};

/** Write blocks as Markdown lines, each mention by its label in a form. */
class BlockWriter {
    /** The label of a mentioned subject. */
    readonly label: (subject: Subject) => string;
    /** How a mention is written. */
    readonly form: MentionForm;

    /** Write mentions by a label in a form. */
    constructor(label: (subject: Subject) => string, form: MentionForm) {
        this.label = label;
        this.form = form;
    }

    /** Write blocks as lines, with an empty one between but for a list's items. */
    lines(blocks: readonly TextBlock[]): string[] {
        let number = 0;
        let previous: string[] = [];

        return blocks.flatMap((block, index) => {
            // count on from the number a list starts at
            const before = blocks[index - 1];
            const isFollowing = before !== undefined && isItem(block) && isSameList(block, before);
            const item = TextValue.list.safeParse(block.value).data;
            const start = item?.style === "number" ? item.start : 1;
            number = isFollowing ? number + 1 : start;

            // leave out a block that shows nothing
            const written = this.#block(block, number);
            if (written.length === 0) {
                return [];
            }

            // split an item from a tag beside it, as only an empty line ends its HTML
            // NOTE #Suspicious: the empty line makes the list loose, which CommonMark requires here
            const isBesideTag =
                BLOCK_END.test(previous.at(-1) ?? "") || written[0]?.startsWith("<") === true;
            const isJoined = previous.length === 0 || (isFollowing && !isBesideTag);
            previous = written;

            return [...(isJoined ? [] : [""]), ...written];
        });
    }

    /** Write a block as lines, as a tag what Markdown would not read back the same. */
    #block(block: TextBlock, number: number): string[] {
        // write its text, then each type as Markdown does
        const { value, spans, blocks } = block;
        const text = Writer.write(spans, this.label, this.form).trim();
        const isRead = this.form === "text";
        const isAlone = blocks.length === 0;
        switch (block.type) {
            case "paragraph":
                return !isRead && (text === "" || !isAlone) ? this.#tag(block) : this.#text(block);
            case "heading": {
                // write a toggle, a heading with blocks in it, or a line
                const { level, isToggle } = TextValue.heading.parse(value);
                const line = `${"#".repeat(level)} ${text.replace(/\n/gu, "<br>")}`;
                if (isRead) {
                    return [line, ...spaced(this.lines(blocks))];
                } else if (isToggle) {
                    const open = `<summary><h${String(level)}>`;

                    return this.#details(open, `</h${String(level)}></summary>`, block);
                } else {
                    return isAlone ? [line] : this.#tag(block);
                }
            }
            case "toggle":
                return isRead ? this.#text(block) : this.#details("<summary>", "</summary>", block);
            case "callout": {
                // write an alert, or a quote for a person to read
                const kind = kindWith(value);
                if (kind === undefined && !isRead) {
                    return this.#tag(block);
                }

                return quoted([
                    ...(kind === undefined ? [] : [`[!${kind}]`]),
                    ...this.#text(block, kind !== undefined),
                ]);
            }
            case "quote":
                return quoted(this.#text(block));
            case "mathBlock": {
                // fence a formula its own fence would cut
                const math = plainOf(spans);
                const lines = math === "" ? [] : math.split("\n");
                const isCut =
                    lines.some((line) => line.trim() === "" || line.trimEnd() === "$$") ||
                    (lines.length === 1 && math !== math.trim());

                return isCut ? fenced(math, "math") : ["$$", ...lines, "$$"];
            }
            case "codeBlock": {
                // write a language that would read as another by the numbers of its characters
                const { language } = TextValue.codeBlock.parse(value);
                const info =
                    language === "math"
                        ? language.replace("m", encoded)
                        : (language ?? "").replace(/[\s`~&\\]/gu, encoded);

                return fenced(plainOf(spans), info);
            }
            case "list": {
                const isNumbered = TextValue.list.parse(value).style === "number";

                return number > MAX_NUMBER
                    ? this.#tag(block)
                    : this.#item(isNumbered ? `${String(number)}. ` : "- ", block);
            }
            case "todo": {
                // write one without text but with blocks in it as a tag
                const { isChecked } = TextValue.todo.parse(value);

                return text === "" && !isAlone && !isRead
                    ? this.#tag(block)
                    : this.#item(`- [${isChecked ? "x" : " "}] `, block, 2);
            }
            case "divider":
                return ["---"];
            case "image": {
                const { source, alternative } = TextValue.image.parse(value);
                const words = escaped(alternative).replace(/\n/gu, encoded);

                return [`![${words}](${addressOf(source)})`];
            }
            case "table":
                return isRead || isPlain(block) ? this.#rows(block) : this.#table(block);
            case "embed": {
                // write its object's label, linked to the object unless for a person to read
                const { object, ...look } = TextValue.embed.parse(value);
                const label = this.label(object);
                const attributes = HtmlTag.attributes(block.type, { object, ...look });
                if (isRead) {
                    return [label];
                }

                return Object.keys(attributes).length === 1
                    ? [Embed.markdown(object, label)]
                    : [`${HtmlTag.write(block.type, attributes)}${literal(label)}</embed>`];
            }
            case "bookmark": {
                // write its address in the tag, for readers that leave the tag out
                const { href } = TextValue.bookmark.parse(value);
                const open = HtmlTag.write(block.type, { href });

                return [isRead ? href : `${open}${escapedHtml(href)}</bookmark>`];
            }
            default:
                return isRead || !BLOCK_TYPES.has(block.type)
                    ? this.#text(block)
                    : this.#tag(block);
        }
    }

    /** Write the text of a block as a paragraph's lines, then the blocks in it. */
    #text(block: TextBlock, isApart = false): string[] {
        // break each line but the last
        const text = Writer.write(block.spans, this.label, this.form).trim();
        const lines = text === "" ? [] : text.replace(/\n/gu, "\\\n").split("\n");
        const inner = this.lines(this.#inner(block, false));

        return [...lines, ...(lines.length > 0 || isApart ? spaced(inner) : inner)];
    }

    /** List the blocks in a block, after an empty paragraph where one would become its text. */
    #inner({ spans, blocks }: TextBlock, isAny: boolean): readonly TextBlock[] {
        // find a paragraph without blocks in it below no text
        const [first] = blocks;
        const isEmpty = spans.every((span) => "text" in span && span.text.trim() === "");
        const isTaken = isAny || (first?.type === "paragraph" && first.blocks.length === 0);

        return this.form !== "text" && isEmpty && first !== undefined && isTaken
            ? [EMPTY, ...blocks]
            : blocks;
    }

    /** Write a block as the tag of its type, with its value as attributes. */
    #tag(block: TextBlock): string[] {
        const name = block.type === "paragraph" ? "p" : block.type;
        const attributes = HtmlTag.attributes(block.type, block.value);

        return BLOCK_TYPES.get(name)?.children === "none"
            ? [HtmlTag.write(name, attributes, "empty")]
            : this.#element(HtmlTag.write(name, attributes), `</${name}>`, block);
    }

    /** Write an element: plain text alone on one line, anything else apart, as HTML ends there. */
    #element(open: string, close: string, block: TextBlock): string[] {
        // write plain text alone
        const isText = block.spans.every(
            (span) => "text" in span && Object.keys(span.marks ?? {}).length === 0,
        );
        if (isText && block.blocks.length === 0) {
            const text = literal(plainOf(block.spans).trim()).replaceAll("&#10;", "<br>");

            return [open + text + close];
        }

        // write Markdown between the tags, but blocks without text as they are in a layout
        const isLayout = BLOCK_TYPES.get(block.type)?.content === "none";
        const inner = isLayout ? this.lines(block.blocks) : this.#text(block);

        return [open, "", ...inner, "", close];
    }

    /** Write a toggle as a details element, its text between two tags. */
    #details(open: string, close: string, block: TextBlock): string[] {
        const inner = this.lines(this.#inner(block, false));

        return [
            "<details>",
            ...this.#element(open, close, { ...block, blocks: [] }),
            ...(inner.length === 0 ? [] : ["", ...inner, ""]),
            "</details>",
        ];
    }

    /** Write an item as lines, those after the first under its text. */
    #item(mark: string, block: TextBlock, indent: number = mark.length): string[] {
        // write the blocks in it after the text, or after an empty paragraph without one
        const own = this.#text({ ...block, blocks: [] });
        const inner = this.lines(this.#inner(block, true));

        // write a list right below the text where it does not read as more of it
        const [first] = block.blocks;
        const isTight = first !== undefined && isItem(first) && TIGHT_ITEM.test(inner[0] ?? "");
        const isApart = own.length > 0 && !isTight;
        const lines = [...own, ...(isApart ? spaced(inner) : inner)];
        const [head = "", ...rest] = lines;

        return [mark + head, ...rest.map((line) => (line === "" ? "" : " ".repeat(indent) + line))];
    }

    /** Write a table as lines: the header row, the column alignments, then the rows. */
    #rows(table: TextBlock): string[] {
        // write each row's cells in column order
        const { columns } = TextValue.table.parse(table.value);
        const rows = table.blocks.map((row) => {
            const written = cellsOf(table, row).map(({ spans }) =>
                Writer.write(spans, this.label, this.form)
                    .replace(/\|/gu, "\\|")
                    .replace(/\n/gu, "<br>"),
            );

            return `| ${written.join(" | ")} |`;
        });

        // write each column's alignment
        const delimiters = columns.map(({ align }) =>
            align === "center" ? ":-:" : align === "end" ? "--:" : "---",
        );
        const [header, ...body] = rows;

        return header === undefined ? [] : [header, `| ${delimiters.join(" | ")} |`, ...body];
    }

    /** Write a table as an element, with what Markdown's own tables lack. */
    #table(table: TextBlock): string[] {
        // write the columns
        const { columns, hasHeaderRow, hasHeaderColumn } = TextValue.table.parse(table.value);
        const columnTags = columns.map(({ id: _, ...look }) =>
            HtmlTag.write("col", HtmlTag.attributes("column", look)),
        );

        // write each row's cells, those of a header as such
        const rows = table.blocks.flatMap((row, rowIndex) => [
            HtmlTag.write("tr", HtmlTag.attributes(row.type, row.value)),
            ...cellsOf(table, row).flatMap((cell, index) => {
                // name a header's cell as such
                const isHeader =
                    (hasHeaderRow && rowIndex === 0) || (hasHeaderColumn && index === 0);
                const name = isHeader ? "th" : "td";
                const { background } = TextValue.tableCell.parse(cell.value);
                const attributes = HtmlTag.attributes(cell.type, { background });

                return this.#element(HtmlTag.write(name, attributes), `</${name}>`, cell);
            }),
            "</tr>",
        ]);

        return [
            HtmlTag.write("table", HtmlTag.attributes("table", { hasHeaderRow, hasHeaderColumn })),
            `<colgroup>${columnTags.join("")}</colgroup>`,
            ...rows,
            "</table>",
        ];
    }
}

/** List a row's cells in column order, an empty one where it has none. */
function cellsOf(table: TextBlock, row: TextBlock): TextBlock[] {
    return TextValue.table.parse(table.value).columns.map(({ id }) => {
        const cell = row.blocks.find(
            ({ value }) => TextValue.tableCell.safeParse(value).data?.column === id,
        );

        return (
            cell ?? {
                key: "",
                type: "tableCell",
                value: { column: id, background: null },
                spans: [],
                blocks: [],
            }
        );
    });
}

/** Report whether a table has only what Markdown's own tables have. */
function isPlain(table: TextBlock): boolean {
    // require a header row alone, and columns without a look
    const { columns, hasHeaderRow, hasHeaderColumn } = TextValue.table.parse(table.value);
    const isColumned = columns.every(
        ({ width, background }) => width === null && background === null,
    );

    // require rows of text without a look, no formula with a bar, which would end its cell
    const isRowed = table.blocks.every(
        (row) =>
            TextValue.tableRow.parse(row.value).background === null &&
            cellsOf(table, row).every(
                ({ value, spans, blocks }) =>
                    TextValue.tableCell.parse(value).background === null &&
                    blocks.length === 0 &&
                    spans.every(
                        (span) =>
                            !("node" in span) ||
                            typeof span.node.value !== "string" ||
                            !span.node.value.includes("|"),
                    ),
            ),
    );

    return hasHeaderRow && !hasHeaderColumn && table.blocks.length > 0 && isColumned && isRowed;
}

/** Write lines behind the marks of a quote. */
function quoted(lines: readonly string[]): string[] {
    return lines.length === 0 ? [">"] : lines.map((line) => (line === "" ? ">" : `> ${line}`));
}

/** Write code between fences longer than any in it. */
function fenced(code: string, info: string): string[] {
    const runs = Array.from(code.matchAll(/`+/gu), ([run]) => run.length);
    const fence = "`".repeat(Math.max(2, ...runs) + 1);

    return [fence + info, ...(code === "" ? [] : code.split("\n")), fence];
}

/** Put an empty line before lines, none for none. */
function spaced(lines: readonly string[]): readonly string[] {
    return lines.length === 0 ? [] : ["", ...lines];
}

/** Read the text of spans alone. */
function plainOf(spans: readonly TextSpan[]): string {
    return spans.map((span) => ("text" in span ? span.text : "")).join("");
}

/** Report whether a block is an item of a list. */
function isItem({ type }: TextBlock): boolean {
    return type === "list" || type === "todo";
}

/** Report whether two items stand in one list. */
function isSameList(one: TextBlock, other: TextBlock): boolean {
    return isItem(one) && isItem(other) && styleOf(one) === styleOf(other);
}

/** Read the style of an item, a bullet's for a todo. */
function styleOf({ value }: TextBlock): string {
    return TextValue.list.safeParse(value).data?.style ?? "bullet";
}

/** Report whether spans are only the probe text. */
function isProbe(spans: readonly TextSpan[]): boolean {
    const [only, ...rest] = spans;

    return (
        rest.length === 0 &&
        only !== undefined &&
        "text" in only &&
        only.text === PROBE &&
        only.marks === undefined
    );
}
