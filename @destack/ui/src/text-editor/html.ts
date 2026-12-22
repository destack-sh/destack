import { canonicalize, type JsonValue, nth } from "@destack/schema";
import { type TextBlock, type TextSpan, TextValue } from "@destack/object";
import { InlineIcon, Mention } from "@destack/object/markdown";

/** The elements of each mark, outermost first. */
const TAGS: readonly (readonly [mark: string, tag: string])[] = [
    ["bold", "strong"],
    ["italic", "em"],
    ["underline", "u"],
    ["strike", "s"],
    ["code", "code"],
];

/** The marks of each inline element. */
const MARKS: ReadonlyMap<string, string> = new Map([
    ["B", "bold"],
    ["STRONG", "bold"],
    ["I", "italic"],
    ["EM", "italic"],
    ["U", "underline"],
    ["INS", "underline"],
    ["S", "strike"],
    ["DEL", "strike"],
    ["STRIKE", "strike"],
    ["CODE", "code"],
    ["KBD", "code"],
    ["SAMP", "code"],
]);

/** The elements that start a block. */
const BLOCKS = new Set(
    `ADDRESS ARTICLE ASIDE BLOCKQUOTE DD DETAILS DIV DL DT FIGCAPTION FIGURE FOOTER
     H1 H2 H3 H4 H5 H6 HEADER HR IMG LI MAIN NAV OL P PRE SECTION SUMMARY TABLE TBODY
     TD TFOOT TH THEAD TR UL`.split(/\s+/u),
);

/** The elements whose text does not show. */
const HIDDEN = new Set(["HEAD", "META", "NOSCRIPT", "SCRIPT", "STYLE", "TEMPLATE", "TITLE"]);

/** The DOM node type of an element. */
const ELEMENT_NODE = 1;

/** The DOM node type of text. */
const TEXT_NODE = 3;

/** The lowest bold font weight, CSS semibold. */
const BOLD_WEIGHT = 600;

/** The characters HTML escapes. */
const ESCAPED: Readonly<Record<string, string>> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
};

/** Text as HTML, as browsers copy and paste it. */
export const Html = {
    /** Read the blocks of an HTML document or fragment. */
    parse(root: ParentNode): TextBlock[] {
        return new Reader().blocks(root.childNodes, {});
    },

    /** Write blocks as HTML; unknown blocks become paragraphs. */
    stringify(blocks: readonly TextBlock[]): string {
        return blocksOf(blocks);
    },
};

/** Reads elements as blocks. */
class Reader {
    /** The count of blocks read, which sets the next key. */
    #count = 0;

    /** Read nodes as blocks, with loose text as paragraphs. */
    blocks(nodes: Iterable<Node>, marks: Marks): TextBlock[] {
        // collect loose text into a paragraph
        const blocks: TextBlock[] = [];
        let spans: TextSpan[] = [];
        const close = () => {
            const line = trim(spans);
            if (line.length > 0) {
                blocks.push(this.#block("paragraph", null, line));
            }
            spans = [];
        };
        for (const child of nodes) {
            // read a block, or an inline element that wraps blocks
            if (isElement(child) && (startsBlock(child) || hasBlocks(child))) {
                close();
                blocks.push(...this.#element(child, marksOf(child, marks)));
            }
            // else add the node to the paragraph
            else {
                spans.push(...spansOf(child, marks, false));
            }
        }
        close();

        return blocks;
    }

    /** Read a block element as blocks. */
    #element(element: Element, marks: Marks): TextBlock[] {
        const tag = element.tagName;
        const heading = /^H([1-6])$/u.exec(tag);

        // read a heading by level, and code as is
        if (heading !== null) {
            const level = Number(heading[1]);

            const value = { level, isToggle: false };

            return [this.#block("heading", value, trim(spansOf(element, marks, false)))];
        } else if (tag === "PRE") {
            const value = { language: languageOf(element) ?? null };

            return [this.#block("codeBlock", value, [{ text: element.textContent }])];
        }
        // read an image, and a toggle by its summary
        else if (tag === "IMG") {
            const source = element.getAttribute("src") ?? "";
            const alternative = element.getAttribute("alt") ?? "";

            return source === "" ? [] : [this.#block("image", { source, alternative }, [])];
        } else if (tag === "DETAILS") {
            const summary = [...element.children].find((child) => child.tagName === "SUMMARY");
            const spans = summary === undefined ? [] : trim(spansOf(summary, marks, false));
            const rest = [...element.childNodes].filter((child) => child !== summary);

            return [{ ...this.#block("toggle", null, spans), blocks: this.blocks(rest, marks) }];
        }
        // read a rule, a quote and list items
        else if (tag === "HR") {
            return [this.#block("divider", null, [])];
        } else if (tag === "BLOCKQUOTE") {
            return [
                {
                    ...this.#block("quote", null, []),
                    blocks: this.blocks(element.childNodes, marks),
                },
            ];
        } else if (tag === "UL" || tag === "OL") {
            const start = Number(element.getAttribute("start") ?? "1");
            const value =
                tag === "OL"
                    ? { style: "number", start: Number.isInteger(start) && start >= 0 ? start : 1 }
                    : { style: "bullet" };

            return this.#list(element, value, marks);
        }
        // read a table
        else if (tag === "TABLE") {
            return [this.#table(element, marks)];
        }
        // read the blocks in any other element
        else {
            return this.blocks(element.childNodes, marks);
        }
    }

    /** Read a list's items, with what stands between them nested in the item before. */
    #list(element: Element, value: JsonValue, marks: Marks): TextBlock[] {
        const items: TextBlock[] = [];
        for (const child of element.childNodes) {
            // read an item
            const last = items.at(-1);
            if (isElement(child) && child.tagName === "LI") {
                items.push(this.#item(child, value, marks));
            }
            // nest anything else, such as a list some word processors put beside its item
            else {
                const blocks = this.blocks([child], marks);
                if (last === undefined) {
                    items.push(...blocks);
                } else {
                    items[items.length - 1] = { ...last, blocks: [...last.blocks, ...blocks] };
                }
            }
        }

        return items;
    }

    /** Read a table's rows; a first row of header cells is the header row. */
    #table(table: Element, marks: Marks): TextBlock {
        // read this table's rows and its widest row's column count
        const rows = [...table.querySelectorAll("tr")].filter(
            (row) => row.closest("table") === table,
        );
        const cells = rows.map((row) =>
            [...row.children].filter((cell) => cell.tagName === "TD" || cell.tagName === "TH"),
        );
        const count = Math.max(1, ...cells.map((each) => each.length));
        const columns = Array.from({ length: count }, (_, index) => ({
            id: `column-${String(index)}`,
            width: null,
            align: "start" as const,
            background: null,
        }));
        const hasHeaderRow = cells[0]?.every((cell) => cell.tagName === "TH") === true;

        // read each row and its cells
        const blocks = cells.map((row) => ({
            ...this.#block("tableRow", { background: null }, []),
            blocks: row.map((cell, index) =>
                this.#block(
                    "tableCell",
                    { column: nth(columns, index).id, background: null },
                    linesOf(this.blocks(cell.childNodes, marksOf(cell, marks))),
                ),
            ),
        }));
        const value = { columns, hasHeaderRow, hasHeaderColumn: false };

        return { ...this.#block("table", value, []), blocks };
    }

    /** Read a list item: its text and the blocks after it. */
    #item(item: Element, list: JsonValue, marks: Marks): TextBlock {
        // read a checkbox as a todo
        const box = [...item.querySelectorAll("input[type=checkbox]")].find(
            (each) => each.closest("li") === item,
        );
        const value = box === undefined ? list : { isChecked: box.hasAttribute("checked") };
        const type = box === undefined ? "list" : "todo";

        // take the item's loose text, else its first paragraph's text
        const [first, ...rest] = this.blocks(item.childNodes, marks);
        const isParagraph =
            first !== undefined && first.type === "paragraph" && first.blocks.length === 0;
        const spans = isParagraph ? first.spans : [];
        const blocks = isParagraph ? rest : [...(first === undefined ? [] : [first]), ...rest];

        return { ...this.#block(type, value, spans), blocks };
    }

    /** Make a block with the next key. */
    #block(type: string, value: JsonValue, spans: readonly TextSpan[]): TextBlock {
        this.#count += 1;

        return { key: String(this.#count), type, value, spans, blocks: [] };
    }
}

/** The mark values on text, by type. */
type Marks = Readonly<Record<string, JsonValue>>;

/** Join the text of blocks and the blocks in them into one, a row for each. */
function linesOf(blocks: readonly TextBlock[]): TextSpan[] {
    const rows = blocks
        .flatMap((block) => [block.spans, linesOf(block.blocks)])
        .filter((spans) => spans.length > 0);

    return joined(
        rows.flatMap((spans, index) => (index === 0 ? spans : [{ text: "\n" }, ...spans])),
    );
}

/** Read the text of a node as spans, collapsing spaces outside code. */
function spansOf(node: Node, marks: Marks, isCode: boolean): TextSpan[] {
    // read text, collapsing spaces outside code
    if (node.nodeType === TEXT_NODE) {
        const text = isCode
            ? (node.textContent ?? "")
            : (node.textContent ?? "").replace(/[\t\n\r ]+/gu, " ");
        const hasMarks = Object.keys(marks).length > 0;

        return text === "" ? [] : [hasMarks ? { text, marks } : { text }];
    } else if (!isElement(node) || HIDDEN.has(node.tagName)) {
        return [];
    }

    // read a break as a new line, a subject link as a mention, and an icon's image as the icon
    const subject =
        node.tagName === "A" ? Mention.subject(node.getAttribute("href") ?? "") : undefined;
    const icon = iconOf(node);
    if (node.tagName === "BR") {
        return [{ text: "\n" }];
    } else if (subject !== undefined) {
        return [{ node: Mention.node(subject) }];
    } else if (icon !== undefined) {
        return [{ node: InlineIcon.node(icon) }];
    }

    // read the text with the element's marks
    const inner = marksOf(node, marks);
    const isInnerCode = isCode || inner["code"] === true;

    return [...node.childNodes].flatMap((child) => spansOf(child, inner, isInnerCode));
}

/** Add an element's marks from its tag, link and style. */
function marksOf(element: Element, around: Marks): Marks {
    // add the tag's mark and the link
    const marks: Record<string, JsonValue> = { ...around };
    const mark = MARKS.get(element.tagName);
    const href = element.tagName === "A" ? element.getAttribute("href") : null;
    if (mark !== undefined) {
        marks[mark] = true;
    }
    if (href !== null && href !== "") {
        marks["link"] = { href };
    }

    // read the style, which overrides the tag
    const style = styleOf(element);
    const weight = style.get("font-weight");
    const slant = style.get("font-style");
    const decoration = `${style.get("text-decoration") ?? ""} ${style.get("text-decoration-line") ?? ""}`;
    if (weight !== undefined) {
        const number = weight === "bold" || weight === "bolder" ? BOLD_WEIGHT : Number(weight);
        setMark(marks, "bold", number >= BOLD_WEIGHT);
    }
    if (slant !== undefined) {
        setMark(marks, "italic", slant === "italic" || slant.startsWith("oblique"));
    }
    if (decoration.includes("underline")) {
        marks["underline"] = true;
    }
    if (decoration.includes("line-through")) {
        marks["strike"] = true;
    }

    return marks;
}

/** Read an element's inline style by property. */
function styleOf(element: Element): ReadonlyMap<string, string> {
    const declarations = (element.getAttribute("style") ?? "").split(";");

    return new Map(
        declarations.flatMap((declaration): [string, string][] => {
            const colon = declaration.indexOf(":");

            return colon === -1
                ? []
                : [
                      [
                          declaration.slice(0, colon).trim().toLowerCase(),
                          declaration
                              .slice(colon + 1)
                              .trim()
                              .toLowerCase(),
                      ],
                  ];
        }),
    );
}

/** Set or clear a style mark. */
function setMark(marks: Record<string, JsonValue>, type: string, isOn: boolean): void {
    if (isOn) {
        marks[type] = true;
    } else {
        delete marks[type];
    }
}

/** Read the code language from a class such as language-ts. */
function languageOf(element: Element): string | undefined {
    const code = element.querySelector("code") ?? element;
    const name = [...code.classList, ...element.classList].find((each) =>
        each.startsWith("language-"),
    );

    return name === undefined || name === "language-" ? undefined : name.slice("language-".length);
}

/** Report whether an inline element wraps blocks, as some editors do on copy. */
function hasBlocks(element: Element): boolean {
    return [...element.querySelectorAll("*")].some(startsBlock);
}

/** Report whether a node is an element. */
function isElement(node: Node): node is Element {
    return node.nodeType === ELEMENT_NODE;
}

/** Trim a line's text and merge stretches with the same marks. */
function trim(spans: readonly TextSpan[]): TextSpan[] {
    return joined(trimmed(spans)).filter((span) => !("text" in span) || span.text !== "");
}

/** Merge adjacent stretches with the same marks. */
function joined(spans: readonly TextSpan[]): TextSpan[] {
    return spans.reduce<TextSpan[]>((kept, span) => {
        // extend the last stretch if the marks match
        const last = kept.at(-1);
        const isSame =
            last !== undefined &&
            "text" in last &&
            "text" in span &&
            canonicalize(last.marks ?? {}) === canonicalize(span.marks ?? {});
        if (isSame) {
            kept[kept.length - 1] = { ...last, text: last.text + span.text };
        } else {
            kept.push(span);
        }

        return kept;
    }, []);
}

/** Trim the spaces and blank stretches at a line's edges. */
function trimmed(spans: readonly TextSpan[]): TextSpan[] {
    // find the first and last stretch with text
    const first = spans.findIndex((span) => !isBlank(span));
    const last = spans.findLastIndex((span) => !isBlank(span));
    if (first === -1) {
        return [];
    }

    // trim the first and the last
    return spans.slice(first, last + 1).map((span, index, kept) => {
        if (!("text" in span)) {
            return span;
        }
        const start = index === 0 ? span.text.trimStart() : span.text;
        const text = index === kept.length - 1 ? start.trimEnd() : start;

        return { ...span, text };
    });
}

/** Write blocks as elements, with list and quote items grouped. */
function blocksOf(blocks: readonly TextBlock[]): string {
    // group adjacent items of one list kind
    const groups: { readonly tag: string | undefined; readonly blocks: TextBlock[] }[] = [];
    for (const block of blocks) {
        const tag = groupOf(block);
        const last = groups.at(-1);
        if (tag !== undefined && last?.tag === tag) {
            last.blocks.push(block);
        } else {
            groups.push({ tag, blocks: [block] });
        }
    }

    // write each group in its element
    return groups
        .map(({ tag, blocks: group }) => {
            const inner = group.map((block) => itemOf(block));

            return tag === undefined
                ? blockOf(nth(group, 0))
                : `<${tag}${tag === "ol" ? startOf(nth(group, 0)) : ""}>${inner.join("")}</${tag}>`;
        })
        .join("");
}

/** Read the element that groups a block, none for a lone block. */
function groupOf(block: TextBlock): "ul" | "ol" | undefined {
    if (block.type === "todo") {
        return "ul";
    } else if (block.type === "list") {
        return TextValue.list.parse(block.value).style === "number" ? "ol" : "ul";
    }

    return undefined;
}

/** Write a numbered list's start, nothing for one. */
function startOf(block: TextBlock): string {
    const item = TextValue.list.parse(block.value);

    return item.style === "number" && item.start !== 1 ? ` start="${String(item.start)}"` : "";
}

/** Write a list item, its checkbox, its text and its nested blocks. */
function itemOf(block: TextBlock): string {
    const isChecked =
        block.type === "todo" ? TextValue.todo.parse(block.value).isChecked : undefined;
    const box =
        isChecked === undefined
            ? ""
            : `<input type="checkbox" disabled${isChecked ? " checked" : ""}> `;

    return `<li>${box}${spansHtml(block.spans)}${blocksOf(block.blocks)}</li>`;
}

/** Write a block as its element, then its nested blocks. */
function blockOf(block: TextBlock): string {
    const text = spansHtml(block.spans);
    const inner = blocksOf(block.blocks);
    switch (block.type) {
        case "heading": {
            const { level } = TextValue.heading.parse(block.value);

            return `<h${String(level)}>${text}</h${String(level)}>${inner}`;
        }
        case "quote":
            return `<blockquote><p>${text}</p>${inner}</blockquote>`;
        case "toggle":
            return `<details><summary>${text}</summary>${inner}</details>`;
        case "image": {
            const image = TextValue.image.parse(block.value);

            return `<img src="${escape(image.source)}" alt="${escape(image.alternative)}">`;
        }
        case "table":
            return tableOf(block);
        case "codeBlock": {
            const { language } = TextValue.codeBlock.parse(block.value);
            const attribute = language === null ? "" : ` class="language-${escape(language)}"`;
            const code = block.spans.map((span) => ("text" in span ? span.text : "")).join("");

            return `<pre><code${attribute}>${escape(code)}</code></pre>`;
        }
        case "divider":
            return "<hr>";
        default:
            return `${text === "" ? "" : `<p>${text}</p>`}${inner}`;
    }
}

/** Write spans in their mark elements, with mentions as links and icons as images. */
function spansHtml(spans: readonly TextSpan[]): string {
    return spans
        .map((span) => {
            // write a mention as a link, an icon as its image, and skip other inline nodes
            if (!("text" in span)) {
                const subject = Mention.of(span.node);
                const icon = InlineIcon.of(span.node);

                return subject !== undefined
                    ? `<a href="${escape(Mention.address(subject))}">@${escape(subject.id)}</a>`
                    : icon !== undefined
                      ? `<img src="${escape(InlineIcon.address(icon))}" alt="${escape(icon)}">`
                      : "";
            }

            // wrap the text in each mark's element, links outermost
            const marks = span.marks ?? {};
            const text = escape(span.text).replaceAll("\n", "<br>");
            const styled = TAGS.toReversed().reduce(
                (inner, [mark, tag]) =>
                    marks[mark] === undefined ? inner : `<${tag}>${inner}</${tag}>`,
                text,
            );
            const link = marks["link"];
            const href = link === undefined ? undefined : TextValue.link.parse(link).href;

            return href === undefined ? styled : `<a href="${escape(href)}">${styled}</a>`;
        })
        .join("");
}

/** Write a table's rows with cells in column order. */
function tableOf(block: TextBlock): string {
    const table = TextValue.table.parse(block.value);
    const rows = block.blocks.map((row, rowIndex) => {
        // write a cell per column
        const cells = table.columns.map((column, columnIndex) => {
            // find the cell and whether it is a header
            const cell = row.blocks.find(
                (each) => TextValue.tableCell.parse(each.value).column === column.id,
            );
            const isHeader =
                (table.hasHeaderRow && rowIndex === 0) ||
                (table.hasHeaderColumn && columnIndex === 0);
            const tag = isHeader ? "th" : "td";

            return `<${tag}>${spansHtml(cell?.spans ?? [])}</${tag}>`;
        });

        return `<tr>${cells.join("")}</tr>`;
    });

    return `<table><tbody>${rows.join("")}</tbody></table>`;
}

/** Report whether an element starts a block, as an image does but an icon does not. */
function startsBlock(element: Element): boolean {
    return BLOCKS.has(element.tagName) && iconOf(element) === undefined;
}

/** Read the icon an image shows, none for anything else. */
function iconOf(element: Element): ReturnType<typeof InlineIcon.icon> {
    return element.tagName === "IMG"
        ? InlineIcon.icon(element.getAttribute("src") ?? "")
        : undefined;
}

/** Escape text for HTML. */
function escape(text: string): string {
    return text.replace(/[&<>"]/gu, (character) => ESCAPED[character] ?? character);
}

/** Report whether a span is only spaces. */
function isBlank(span: TextSpan): boolean {
    return "text" in span && span.text.trim() === "";
}
