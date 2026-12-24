import type { TextBlock } from "../sequence/block.ts";
import { type TextBlockNode, type TextSpan, TextValue } from "../sequence/index.ts";
import { DETAILS_CLOSE, kindOfColor } from "./dialect.ts";
import { Embed } from "./embed.ts";
import type { MentionForm } from "./mention.ts";
import { MarkdownParser } from "./parser.ts";
import { addressOf, Writer } from "./writer.ts";
import type { Subject } from "@destack/sync";

/** The first characters of block marks: headings, quotes, lists, rules, fences and math. */
const MARKERS = /^[#>*+\-_`$\d]/u;

/** The blocks a fence and a space start. */
const FENCED: ReadonlySet<string> = new Set(["codeBlock", "mathBlock"]);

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

    /** Write blocks as Markdown, mentions in a form, what it has no writing for as its text. */
    stringify(
        blocks: readonly TextBlock[],
        label: (subject: Subject) => string = (subject) => subject.id,
        form: MentionForm = "link",
    ): string {
        return new BlockWriter(label, form).lines(blocks).join("\n");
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

            // split an item from a toggle above it, as only an empty line ends its HTML
            // NOTE #Suspicious: the empty line makes the list loose, which CommonMark requires here
            const isClosing = DETAILS_CLOSE.test(previous.at(-1) ?? "");
            const isJoined = index === 0 || (isFollowing && !isClosing);
            previous = this.#block(block, number);

            return [...(isJoined ? [] : [""]), ...previous];
        });
    }

    /** Write a block as lines. */
    #block(block: TextBlock, number: number): string[] {
        const text = Writer.write(block.spans, this.label, this.form);

        // write each type as Markdown does, and any other as a paragraph
        switch (block.type) {
            case "heading": {
                const heading = TextValue.heading.safeParse(block.value).data;
                const level = heading?.level ?? 1;

                return heading?.isToggle === true
                    ? this.#details(
                          `<h${level}>${html(plainOf(block.spans))}</h${level}>`,
                          block.blocks,
                      )
                    : [`${"#".repeat(level)} ${text.replace(/\n/gu, " ")}`];
            }
            case "toggle":
                return this.#details(html(plainOf(block.spans)), block.blocks);
            case "callout": {
                const color = TextValue.callout.safeParse(block.value).data?.color ?? null;

                return this.#quote(
                    [`[!${kindOfColor(color)}]`, ...(text === "" ? [] : text.split("\n"))],
                    block.blocks,
                );
            }
            case "mathBlock":
                return [
                    "$$",
                    ...plainOf(block.spans)
                        .split("\n")
                        .filter((line) => line.trim() !== ""),
                    "$$",
                ];
            case "list": {
                const isNumbered = TextValue.list.safeParse(block.value).data?.style === "number";

                return this.#item(isNumbered ? `${number}. ` : "- ", text, block.blocks);
            }
            case "todo": {
                const isChecked = TextValue.todo.safeParse(block.value).data?.isChecked === true;

                return this.#item(`- [${isChecked ? "x" : " "}] `, text, block.blocks, 2);
            }
            case "quote":
                return this.#quote(text === "" ? [] : text.split("\n"), block.blocks);
            case "codeBlock": {
                const code = plainOf(block.spans);
                const longest = Math.max(
                    2,
                    ...Array.from(code.matchAll(/`+/gu), ([run]) => run.length),
                );
                const fence = "`".repeat(longest + 1);

                return [
                    `${fence}${TextValue.codeBlock.safeParse(block.value).data?.language ?? ""}`,
                    ...code.split("\n"),
                    fence,
                ];
            }
            case "divider":
                return ["---"];
            case "image": {
                const image = TextValue.image.safeParse(block.value).data;

                return [`![${image?.alternative ?? ""}](${addressOf(image?.source ?? "")})`];
            }
            case "table":
                return this.#table(block);
            case "embed": {
                // write its object's label, linked to the object unless as text
                const { object } = TextValue.embed.parse(block.value);
                const label = this.label(object);

                return [this.form === "text" ? label : Embed.markdown(object, label)];
            }
            default:
                return [
                    ...text
                        .split("\n")
                        .map((line, index, lines) => line + (index < lines.length - 1 ? "\\" : "")),
                    ...(block.blocks.length === 0 ? [] : ["", ...this.lines(block.blocks)]),
                ];
        }
    }

    /** Write a quote's lines and blocks behind its marks. */
    #quote(own: readonly string[], blocks: readonly TextBlock[]): string[] {
        const inner = this.lines(blocks);
        const gap = own.length > 0 && inner.length > 0 ? [""] : [];

        return [...own, ...gap, ...inner].map((line) => (line === "" ? ">" : `> ${line}`));
    }

    /** Write a toggle as a details element. */
    #details(summary: string, blocks: readonly TextBlock[]): string[] {
        const inner = blocks.length === 0 ? [] : ["", ...this.lines(blocks), ""];

        return ["<details>", `<summary>${summary}</summary>`, ...inner, "</details>"];
    }

    /** Write an item as lines, those after the first under its text. */
    #item(
        mark: string,
        text: string,
        blocks: readonly TextBlock[],
        indent: number = mark.length,
    ): string[] {
        // write the blocks in it after an empty line, but a list right below
        const isList = blocks[0] !== undefined && isItem(blocks[0]);
        const inner = blocks.length === 0 ? [] : [...(isList ? [] : [""]), ...this.lines(blocks)];
        const [first = "", ...rest] = text.split("\n");

        return [
            mark + first,
            ...[...rest, ...inner].map((line) => (line === "" ? "" : " ".repeat(indent) + line)),
        ];
    }

    /** Write a table as lines: the header row, the column alignments, then the rows. */
    #table(table: TextBlock): string[] {
        // write each row's cells in column order
        const columns = TextValue.table.safeParse(table.value).data?.columns ?? [];
        const rows = table.blocks.map(({ blocks }) => {
            const cells = columns.map(({ id }) =>
                blocks.find(
                    (cell) => TextValue.tableCell.safeParse(cell.value).data?.column === id,
                ),
            );
            const written = cells.map((cell) =>
                Writer.write(cell?.spans ?? [], this.label, this.form)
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
}

/** Escape text for HTML. */
function html(text: string): string {
    return text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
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
