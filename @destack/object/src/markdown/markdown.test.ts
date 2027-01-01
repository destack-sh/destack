import { canonicalize, type JsonValue, nth } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Subject } from "@destack/sync";
import { RICH_TEXT, TEXT_DEPTH, type TextBlock, TextSchema, TextSpan } from "../sequence/index.ts";
import { Embed, Markdown, MarkdownParser, Mention } from "./index.ts";
import { CALLOUT_KINDS, CALLOUTS } from "./dialect.ts";
import { Writer } from "./writer.ts";

/** The package of the people mentioned. */
const PEOPLE = "package-01a0c80b-614e-739e-a21a-66fd749e17ca";

/** The schema of every built-in type. */
const RICH = TextSchema.of(...RICH_TEXT);

/** A document with every construct. */
const DOCUMENT = [
    "# Plan **now**",
    "",
    "Ship _it_ ~~soon~~ with `code`, a [link](https://example.com) and",
    "a second line.\\",
    "After a break &amp; <br> <b>bold</b> \\*stars\\* https://destack.sh",
    "",
    "- one",
    "- two",
    "  - nested",
    "",
    "    with a paragraph",
    "- [x] done",
    "- [ ] open",
    "",
    "3. three",
    "4. four",
    "",
    "> quoted",
    ">",
    "> - in a list",
    "",
    "```ts",
    "const x = `1`;",
    "",
    "run();",
    "```",
    "",
    "| Name | Price |",
    "|:-----|------:|",
    "| **A** | 1 |",
    "| b \\| c |  |",
    "|  | x<br>y |",
    "",
    "---",
    "",
    "![A harbour](https://example.com/a.png)",
    "",
    "See [the notes][notes] and [a place](<https://example.com/a(b)>).",
    "",
    "[notes]: https://example.com/notes",
].join("\n");

/** A block without its key, its empty parts left out. */
interface Outline {
    /** The type. */
    readonly type: string;
    /** The value, absent for none. */
    readonly value?: JsonValue;
    /** The spans, absent for none. */
    readonly spans?: TextBlock["spans"];
    /** The blocks, absent for none. */
    readonly blocks?: readonly Outline[];
}

/** Read blocks without their keys and empty parts. */
function outlineOf(blocks: readonly TextBlock[]): Outline[] {
    return blocks.map(({ type, value, spans, blocks: inner }) => ({
        type,
        ...(value === null ? {} : { value }),
        ...(spans.length === 0 ? {} : { spans }),
        ...(inner.length === 0 ? {} : { blocks: outlineOf(inner) }),
    }));
}

/** Read Markdown in pieces of a size. */
function streamed(text: string, size: number): MarkdownParser {
    const parser = new MarkdownParser();
    for (let start = 0; start < text.length; start += size) {
        parser.append(text.slice(start, start + size));
    }

    return parser;
}

/** Read the last block of Markdown being written. */
function last(text: string): Outline | undefined {
    return outlineOf(streamed(text, 5).blocks(true)).at(-1);
}

/** Outline a paragraph. */
function paragraph(...spans: TextBlock["spans"]): Outline {
    return { type: "paragraph", spans };
}

/** Mark a text. */
function marked(text: string, mark: string): TextBlock["spans"][number] {
    return { text, marks: { [mark]: true } };
}

test("read every construct as blocks", () => {
    const bold = { bold: true };
    expect(outlineOf(Markdown.parse(DOCUMENT))).toEqual([
        {
            type: "heading",
            value: { level: 1, isToggle: false },
            spans: [{ text: "Plan " }, { text: "now", marks: bold }],
        },
        {
            type: "paragraph",
            spans: [
                { text: "Ship " },
                { text: "it", marks: { italic: true } },
                { text: " " },
                { text: "soon", marks: { strike: true } },
                { text: " with " },
                { text: "code", marks: { code: true } },
                { text: ", a " },
                { text: "link", marks: { link: { href: "https://example.com" } } },
                { text: " and a second line.\nAfter a break & \n" },
                { text: "bold", marks: bold },
                { text: " *stars* " },
                {
                    text: "https://destack.sh",
                    marks: { link: { href: "https://destack.sh" } },
                },
            ],
        },
        { type: "list", value: { style: "bullet" }, spans: [{ text: "one" }] },
        {
            type: "list",
            value: { style: "bullet" },
            spans: [{ text: "two" }],
            blocks: [
                {
                    type: "list",
                    value: { style: "bullet" },
                    spans: [{ text: "nested" }],
                    blocks: [{ type: "paragraph", spans: [{ text: "with a paragraph" }] }],
                },
            ],
        },
        { type: "todo", value: { isChecked: true }, spans: [{ text: "done" }] },
        { type: "todo", value: { isChecked: false }, spans: [{ text: "open" }] },
        { type: "list", value: { style: "number", start: 3 }, spans: [{ text: "three" }] },
        { type: "list", value: { style: "number", start: 3 }, spans: [{ text: "four" }] },
        {
            type: "quote",
            spans: [{ text: "quoted" }],
            blocks: [{ type: "list", value: { style: "bullet" }, spans: [{ text: "in a list" }] }],
        },
        {
            type: "codeBlock",
            value: { language: "ts" },
            spans: [{ text: "const x = `1`;\n\nrun();" }],
        },
        {
            type: "table",
            value: {
                columns: [
                    { id: "column-0", width: null, align: "start", background: null },
                    { id: "column-1", width: null, align: "end", background: null },
                ],
                hasHeaderRow: true,
                hasHeaderColumn: false,
            },
            blocks: [
                {
                    type: "tableRow",
                    value: { background: null },
                    blocks: [cellIn(0, [{ text: "Name" }]), cellIn(1, [{ text: "Price" }])],
                },
                {
                    type: "tableRow",
                    value: { background: null },
                    blocks: [cellIn(0, [{ text: "A", marks: bold }]), cellIn(1, [{ text: "1" }])],
                },
                {
                    type: "tableRow",
                    value: { background: null },
                    blocks: [cellIn(0, [{ text: "b | c" }]), cellIn(1)],
                },
                {
                    type: "tableRow",
                    value: { background: null },
                    blocks: [cellIn(0), cellIn(1, [{ text: "x\ny" }])],
                },
            ],
        },
        { type: "divider" },
        { type: "image", value: { source: "https://example.com/a.png", alternative: "A harbour" } },
        {
            type: "paragraph",
            spans: [
                { text: "See " },
                { text: "the notes", marks: { link: { href: "https://example.com/notes" } } },
                { text: " and " },
                { text: "a place", marks: { link: { href: "https://example.com/a(b)" } } },
                { text: "." },
            ],
        },
    ]);
});

test("roundtrip blocks", () => {
    const blocks = Markdown.parse(DOCUMENT);
    const written = Markdown.stringify(blocks);

    expect(outlineOf(Markdown.parse(written))).toEqual(outlineOf(blocks));
    expect(Markdown.stringify(Markdown.parse(written))).toBe(written);
});

test("roundtrip any rich text in pieces", () => {
    // draw documents of every type, from text that looks like marks, tags, lists and tables
    const random = new Random(1);
    const changed: string[] = [];
    for (let draw = 0; draw < 150; draw += 1) {
        const blocks = random.blocks(0);
        const written = Markdown.stringify(blocks);
        const read = Markdown.parse(written);
        if (JSON.stringify(shownOf(read)) !== JSON.stringify(shownBlocks(blocks))) {
            changed.push(written);
        }

        // read it in pieces as whole
        const parser = new MarkdownParser();
        while (parser.text.length < written.length) {
            parser.append(written.slice(parser.text.length, parser.text.length + random.below(90)));
            parser.blocks(true);
        }
        if (JSON.stringify(parser.blocks(false)) !== JSON.stringify(read)) {
            changed.push(`in pieces: ${written}`);
        }
    }

    // expect no change, and every type of rich text drawn
    expect(changed).toEqual([]);
    expect([...random.drawn].toSorted()).toEqual(RICH_TEXT.map(({ name }) => name).toSorted());
});

test("read todos with paragraphs", () => {
    expect(outlineOf(Markdown.parse("- [ ] Send\n\n  the proof"))).toEqual([
        {
            type: "todo",
            value: { isChecked: false },
            spans: [{ text: "Send" }],
            blocks: [{ type: "paragraph", spans: [{ text: "the proof" }] }],
        },
    ]);
});

test.for([1, 3, 7, 40])("read text in pieces of %i as whole, finished blocks the same", (size) => {
    // collect the blocks after each piece
    const parser = new MarkdownParser();
    let redrawn = 0;
    let before: readonly TextBlock[] = [];
    for (let start = 0; start < DOCUMENT.length; start += size) {
        parser.append(DOCUMENT.slice(start, start + size));
        const blocks = parser.blocks(false);
        for (const [index, block] of before.slice(0, -1).entries()) {
            redrawn +=
                block === blocks[index] || JSON.stringify(block) !== JSON.stringify(blocks[index])
                    ? 0
                    : 1;
        }
        before = blocks;
    }

    expect(parser.blocks(false)).toEqual(Markdown.parse(DOCUMENT));
    expect(redrawn).toBe(0);
});

test("close marks while streaming", () => {
    expect([
        last("It is **bol"),
        last("It is *ital"),
        last("It is `cod"),
        last("It is ~~gon"),
        last("It is **bold and *both"),
        last("It is **"),
        last("It is `a ** b` and 2 * 3"),
        last("See [the not"),
        last("See [the notes](https://exa"),
        last("See ![a har"),
        last("Title\n-"),
        last("One\n\n-"),
        last("```ts\nconst x = **"),
        last("snake_case_name"),
        last("```ts\na * b **\n```\nIt is **bol"),
    ]).toEqual([
        paragraph({ text: "It is " }, marked("bol", "bold")),
        paragraph({ text: "It is " }, marked("ital", "italic")),
        paragraph({ text: "It is " }, marked("cod", "code")),
        paragraph({ text: "It is " }, marked("gon", "strike")),
        paragraph({ text: "It is " }, marked("bold and ", "bold"), {
            text: "both",
            marks: { bold: true, italic: true },
        }),
        paragraph({ text: "It is" }),
        paragraph({ text: "It is " }, marked("a ** b", "code"), { text: " and 2 * 3" }),
        paragraph({ text: "See the not" }),
        paragraph({ text: "See the notes" }),
        paragraph({ text: "See" }),
        paragraph({ text: "Title" }),
        paragraph({ text: "One" }),
        { type: "codeBlock", value: { language: "ts" }, spans: [{ text: "const x = **" }] },
        paragraph({ text: "snake_case_name" }),
        paragraph({ text: "It is " }, marked("bol", "bold")),
    ]);
});

test("escape underscores only at a word's edge", () => {
    // read words with every underscore escaped, then write them anew
    const read = Markdown.parse("snake\\_case \\_a a\\_ _b\\_c_");
    const written = Markdown.stringify(read);

    expect({ written, again: Markdown.parse(written) }).toEqual({
        written: "snake_case \\_a a\\_ _b_c_",
        again: read,
    });
});

test("hide unfinished marks", () => {
    // read a sentence character by character
    const text = "Use **bold**, *italics*, `code`, ~~gone~~ and [a link](https://example.com).";
    const shown: string[] = [];
    for (let end = 1; end <= text.length; end += 1) {
        const parser = streamed(text.slice(0, end), 1);
        shown.push(
            parser
                .blocks(true)
                .map(({ spans }) => spans.map((span) => ("text" in span ? span.text : "")).join(""))
                .join(),
        );
    }

    expect(shown.filter((line) => /[*`~[\]()]/u.test(line))).toEqual([]);
});

/** A person random text mentions. */
const ADA = Subject.parse({ packageId: PEOPLE, type: "user", scope: "universe", id: "ada" });

/** A page random text embeds. */
const PAGE = Subject.object(
    Subject.parse({ packageId: PEOPLE, type: "page", scope: "launch", id: "brief" }),
);

/** The names of the blocks that stand anywhere. */
const BLOCKS = RICH_TEXT.flatMap((type) =>
    "kind" in type && type.kind === "block" && type.parents.length === 0 ? [type.name] : [],
);

/** What random text is made of, some of it what Markdown reads as more. */
const WORDS = [
    ..."one x 5 * ! a*b snake_case _a a_ #no [b] <t> a|b ~~s a~b \\e &amp; `q > +".split(" "),
    ..."1. - --- === www.e.com a@b.c https://e.com".split(" "),
    ..."<u> </u> <p> </p> </callout> <date> <br> &#42; :x: \\".split(" "),
];

/** Random blocks, the same every run. */
class Random {
    /** The state the next number comes from. */
    #state: number;
    /** The names of the types drawn so far. */
    readonly drawn = new Set<string>();

    /** Start from a seed. */
    constructor(seed: number) {
        this.#state = seed;
    }

    /** Draw a number from zero up to another. */
    below(end: number): number {
        this.#state = (Math.imul(this.#state, 1_103_515_245) + 12_345) & 2_147_483_647;

        return Math.floor((this.#state / 2_147_483_648) * end);
    }

    /** Draw one of some. */
    one<Item>(items: readonly Item[]): Item {
        return nth(items, this.below(items.length));
    }

    /** Draw as many as a number from one up to another. */
    many<Item>(end: number, draw: (index: number) => Item): Item[] {
        return Array.from({ length: 1 + this.below(end) }, (_, index) => draw(index));
    }

    /** Draw the blocks at a depth. */
    blocks(depth: number): TextBlock[] {
        return this.many(3, () => this.block(depth));
    }

    /** Draw true once in so many times. */
    isOnce(times: number): boolean {
        return this.below(times) === 0;
    }

    /** Draw a hue or none. */
    hue(): JsonValue {
        return this.one([null, "red", "blue"]);
    }

    /** Draw a block, with others in it but for deep ones. */
    block(depth: number): TextBlock {
        // draw what is in it
        const inner = depth < 3 && this.isOnce(2) ? this.blocks(depth + 1) : [];
        const spans = this.isOnce(6) ? [] : this.spans();
        const type = this.one(BLOCKS);
        const code = this.one(["a", "``` x", "a\n\n  b", "", " $$", "$$\nx", "</p>"]);
        switch (type) {
            case "heading": {
                const value = { level: 1 + this.below(6), isToggle: this.isOnce(2) };

                return this.blockOf(type, value, spans, inner);
            }
            case "list": {
                const style = this.one([
                    { style: "bullet" },
                    { style: "number", start: this.one([1, 3, 1_234_567_890]) },
                ]);

                return this.blockOf(type, style, spans, inner);
            }
            case "todo":
                return this.blockOf(type, { isChecked: this.isOnce(2) }, spans, inner);
            case "callout": {
                const icon = this.one([null, { emoji: "🚀" }, { icon: "rocket" }]);
                const look = this.isOnce(2)
                    ? { ...CALLOUTS[this.one(CALLOUT_KINDS)] }
                    : { icon, color: this.hue() };

                return this.blockOf(type, look, spans, inner);
            }
            case "codeBlock": {
                const language = this.one([null, "ts", "math", "c `sharp`"]);

                return this.blockOf(type, { language }, code === "" ? [] : [{ text: code }]);
            }
            case "mathBlock":
                return this.blockOf(type, null, code === "" ? [] : [{ text: code }]);
            case "columns": {
                const columns = this.many(3, () =>
                    this.blockOf("column", null, [], this.isOnce(5) ? [] : this.blocks(depth + 1)),
                );

                return depth < 3 ? this.blockOf(type, null, [], columns) : this.block(depth);
            }
            case "table":
                return this.table(depth);
            case "embed": {
                const look = {
                    layout: this.one([null, "Board", 'A "b" <c>', "1"]),
                    width: this.one([null, 0.5, 1]),
                    align: this.one(["start", "center", "end"]),
                };

                return this.blockOf(type, { object: PAGE, ...look });
            }
            case "image": {
                const alternative = this.one(["", "A cat", "a [b] `c` \\ &amp; <p>\nd"]);

                return this.blockOf(type, { source: "https://e.com/a.png", alternative });
            }
            case "bookmark":
                return this.blockOf(type, { href: 'https://e.com/?a=1&b="2"' });
            case "divider":
            case "contents":
                return this.blockOf(type, null);
            default:
                return this.blockOf(type, null, spans, inner);
        }
    }

    /** Draw a table, plain or with a look, some of its cells empty. */
    table(depth: number): TextBlock {
        const isPlain = this.isOnce(2);
        const look = () => (isPlain ? null : this.hue());
        const columns = this.many(3, (index) => ({
            id: `column-${String(index)}`,
            width: isPlain ? null : this.one([null, 120, 80.5]),
            align: this.one(["start", "center", "end"]),
            background: look(),
        }));
        const cell = ({ id }: { readonly id: string }) =>
            this.blockOf(
                "tableCell",
                { column: id, background: look() },
                this.isOnce(5) ? [] : this.spans(),
                isPlain || depth > 1 || !this.isOnce(4) ? [] : this.blocks(depth + 2),
            );
        const rows = this.many(3, () =>
            this.blockOf("tableRow", { background: look() }, [], columns.map(cell)),
        );
        const value = {
            columns,
            hasHeaderRow: isPlain || this.isOnce(2),
            hasHeaderColumn: !isPlain && this.isOnce(2),
        };

        return this.blockOf("table", value, [], rows);
    }

    /** Draw spans, each with some marks, and inline nodes among them. */
    spans(): TextSpan[] {
        return this.many(4, (index) => {
            // draw a node
            if (this.isOnce(4)) {
                const node = this.one([
                    { type: "mention", value: ADA },
                    { type: "date", value: "2027-01-15" },
                    { type: "date", value: "2027-01-15T10:00:00+02:00" },
                    { type: "icon", value: "bell" },
                    ...["x^2", "a|b", "a$b", " x", "\\"].map((value) => ({ type: "math", value })),
                ]);
                this.drawn.add(node.type);

                return { node };
            }

            // draw words with marks
            const space = this.one([" ", " ", " ", "\n"]);
            const words = this.many(3, () => this.one(WORDS)).join(space);
            const drawn: Record<string, [times: number, value: JsonValue]> = {
                bold: [3, true],
                italic: [3, true],
                strike: [5, true],
                underline: [5, true],
                code: [6, true],
                color: [6, this.one(["red", "blue"])],
                background: [6, this.one(["red", "blue"])],
                suggestion: [8, { kind: this.one(["insert", "delete"]) }],
                link: [6, { href: `https://e.com/${this.one(["a", "b(c)", "d e"])}` }],
            };
            const marks = Object.fromEntries(
                Object.entries(drawn)
                    .filter(([, [times]]) => this.isOnce(times))
                    .map(([name, [, value]]) => [name, value]),
            );
            for (const name of Object.keys(marks)) {
                this.drawn.add(name);
            }

            return { text: (index > 0 && this.isOnce(2) ? " " : "") + words, marks };
        });
    }

    /** Write a block, and remember its type as drawn. */
    blockOf(
        type: string,
        value: JsonValue,
        spans: readonly TextSpan[] = [],
        blocks: readonly TextBlock[] = [],
    ): TextBlock {
        this.drawn.add(type);

        return { key: "", type, value, spans, blocks };
    }
}

/** Write blocks read from Markdown as they show in a text. */
function shownOf(blocks: readonly TextBlock[]): unknown[] {
    return shownBlocks(RICH.nest(RICH.flatten(blocks)));
}

/** Write blocks as they show: words and code with their marks, and lists by their first number. */
function shownBlocks(blocks: readonly TextBlock[]): unknown[] {
    let list: JsonValue = null;

    return blocks.map((block) => {
        // put a same mark's stretches together
        const stretches: [marks: string, text: string][] = [];
        for (const span of block.spans) {
            if ("node" in span) {
                stretches.push(["node", canonicalize(span.node)]);
                continue;
            }
            const marks = span.marks ?? {};
            const pieces = span.text.match(marks["code"] === true ? /\n|[^\n]+/gu : /\s+|\S+/gu);
            for (const piece of pieces ?? []) {
                const isSpace = piece === "\n" || (marks["code"] !== true && piece.trim() === "");
                const key = canonicalize(isSpace ? {} : marks);
                const before = stretches.at(-1);
                if (before?.[0] === key) {
                    before[1] += piece;
                } else {
                    stretches.push([key, piece]);
                }
            }
        }

        // read the number of a list from its first item
        const isNumbered = canonicalize(block.value).includes('"number"');
        list = isNumbered ? (list ?? block.value) : null;

        return [block.type, list ?? block.value, stretches, shownBlocks(block.blocks)];
    });
}

test("roundtrip mentions as links", () => {
    // mention a person in a paragraph
    const ada = Subject.parse({
        packageId: PEOPLE,
        type: "user",
        scope: "universe",
        id: "user-01a21a7f-2e63-7660-89cf-b07f2165d270",
    });
    const text = `Ask ${Mention.markdown(ada, "ada")} today`;
    const blocks = Markdown.parse(text);

    // expect the mention node, the Markdown written back, and the label alone as text
    expect({
        spans: nth(blocks, 0).spans,
        written: Writer.write(nth(blocks, 0).spans, () => "ada"),
        stringified: Markdown.stringify([...blocks, ...Markdown.parse(`- ${text}`)], () => "ada"),
        read: Markdown.stringify(blocks, () => "ada", "text"),
    }).toEqual({
        spans: [{ text: "Ask " }, { node: { type: "mention", value: ada } }, { text: " today" }],
        written: text,
        stringified: `${text}\n\n- ${text}`,
        read: "Ask @ada today",
    });
});

test("roundtrip mentions as words between any text", () => {
    // draw text that looks like mentions, icons and marks around two mentions and an icon
    const people = new Map(
        ["ada", "BEN-1"].map((id) => [
            id,
            Subject.parse({ packageId: PEOPLE, type: "user", scope: "universe", id }),
        ]),
    );
    const nodes = [...people.values()].map((subject) => ({ node: Mention.node(subject) }));
    const random = new Random(2);
    const changed: unknown[] = [];
    for (let draw = 0; draw < 300; draw += 1) {
        const text = () =>
            random
                .many(4, () =>
                    random.one([
                        "@ada",
                        "\\",
                        "@",
                        "x",
                        " ",
                        "_",
                        "-",
                        "#",
                        ":x:",
                        "[[a]]",
                        "`",
                        "a@b.c",
                        "é",
                    ]),
                )
                .join("");
        const spans: TextSpan[] = random
            .many(4, () => [{ text: text() }, random.one([...nodes, iconSpan("bell")])])
            .flat();

        // read back what is written, each word found
        const written = Writer.write(spans, ({ id }) => id, "word");
        const read = Markdown.parse(written, { mention: (word) => people.get(word) });
        const shown = lineOf(read.flatMap((block) => block.spans));
        if (shown !== lineOf(spans)) {
            changed.push([written, lineOf(spans), shown]);
        }
    }

    expect(changed).toEqual([]);
});

/** Write spans as one line: each node by its value, and text without the space around the line. */
function lineOf(spans: readonly TextSpan[]): string {
    return spans
        .map((span) => ("text" in span ? span.text : `<${Mention.of(span.node)?.id ?? "icon"}>`))
        .join("")
        .trim();
}

test("roundtrip icons as images of their addresses", () => {
    // write an icon within text, one alone, a filled one in a list, and an image that is no icon
    const text = [
        "Meet ![calendar](icon:calendar) on Friday",
        "![logo/github](icon:logo/github)",
        "- **Ship** ![fill/bell](icon:fill/bell)",
        "![A cat](https://example.com/cat.png)",
        "Not :calendar: or ![Bad](icon:Bad_Name)",
    ].join("\n\n");
    const blocks = Markdown.parse(text);

    // expect the icon nodes and the Markdown written back, the last line as its words
    expect(blocks.map((block) => [block.type, block.spans])).toEqual([
        ["paragraph", [{ text: "Meet " }, iconSpan("calendar"), { text: " on Friday" }]],
        ["paragraph", [iconSpan("logo/github")]],
        ["list", [{ text: "Ship", marks: { bold: true } }, { text: " " }, iconSpan("fill/bell")]],
        ["image", []],
        ["paragraph", [{ text: "Not :calendar: or Bad" }]],
    ]);
    const written = Markdown.stringify(blocks.slice(0, 4));
    expect(written).toEqual(text.split("\n\n").slice(0, 4).join("\n\n"));

    // expect the word for a person to read
    const read = Markdown.stringify(blocks.slice(0, 1), () => "", "text");
    expect(read).toEqual("Meet :calendar: on Friday");
});

test("roundtrip embeds as images of their objects", () => {
    // embed a page below a paragraph
    const brief = Subject.object(
        Subject.parse({
            packageId: "package-01a1075a-34ee-7343-832f-9faf3e1c456c",
            type: "page",
            scope: "launch",
            id: "page-01a21a7f-2e63-7660-89cf-b07f2165d270",
        }),
    );
    const embed = Embed.markdown(brief, "Brief [draft]");
    const blocks = Markdown.parse(`Plan\n\n${embed}`);

    // expect the embed block, the Markdown written back, and the label alone as text
    expect({
        blocks: blocks.map(({ type, value }) => ({ type, value })),
        written: Markdown.stringify(blocks, () => "Brief [draft]"),
        read: Markdown.stringify(blocks, () => "Brief [draft]", "text"),
    }).toEqual({
        blocks: [
            { type: "paragraph", value: null },
            { type: "embed", value: { object: brief, layout: null, width: null, align: "start" } },
        ],
        written: `Plan\n\n![Brief \\[draft\\]](${Mention.address(brief)})`,
        read: "Plan\n\nBrief [draft]",
    });
});

test("read line ends as breaks if asked", () => {
    // read a paragraph with spaces, then with breaks that drop the indent
    const text = "Ship the\n  **beta** now\n\n- one\n  two";
    const read = (breaks: boolean) =>
        Markdown.parse(text, { breaks }).map(({ type, spans }) => ({ type, spans }));

    expect([read(false), read(true)]).toEqual([
        [
            {
                type: "paragraph",
                spans: [
                    { text: "Ship the " },
                    { text: "beta", marks: { bold: true } },
                    { text: " now" },
                ],
            },
            { type: "list", spans: [{ text: "one two" }] },
        ],
        [
            {
                type: "paragraph",
                spans: [
                    { text: "Ship the\n" },
                    { text: "beta", marks: { bold: true } },
                    { text: " now" },
                ],
            },
            { type: "list", spans: [{ text: "one\ntwo" }] },
        ],
    ]);
});

/** Outline a table cell by its Markdown column. */
function cellIn(column: number, spans?: readonly TextSpan[]) {
    return {
        type: "tableCell",
        value: { column: `column-${String(column)}`, background: null },
        ...(spans === undefined ? {} : { spans }),
    };
}

test("read the block a typed line start marks", () => {
    const written = [
        "# ",
        "- ",
        "* ",
        "2. ",
        "- [ ] ",
        "- [x] ",
        "> ",
        "---",
        "```ts ",
        "#",
        "hello ",
        "## x ",
        "$$ ",
        "$$",
        "> [!WARNING] ",
    ];

    expect(written.map((each) => [each, Markdown.prefix(each)])).toEqual([
        ["# ", { type: "heading", value: { level: 1, isToggle: false }, depth: 0 }],
        ["- ", { type: "list", value: { style: "bullet" }, depth: 0 }],
        ["* ", { type: "list", value: { style: "bullet" }, depth: 0 }],
        ["2. ", { type: "list", value: { style: "number", start: 2 }, depth: 0 }],
        ["- [ ] ", { type: "todo", value: { isChecked: false }, depth: 0 }],
        ["- [x] ", { type: "todo", value: { isChecked: true }, depth: 0 }],
        ["> ", { type: "quote", value: null, depth: 0 }],
        ["---", { type: "divider", value: null, depth: 0 }],
        ["```ts ", { type: "codeBlock", value: { language: "ts" }, depth: 0 }],
        ["#", undefined],
        ["hello ", undefined],
        ["## x ", undefined],
        ["$$ ", { type: "mathBlock", value: null, depth: 0 }],
        ["$$", undefined],
        [
            "> [!WARNING] ",
            {
                type: "callout",
                value: { icon: { icon: "triangle-exclamation-point" }, color: "yellow" },
                depth: 0,
            },
        ],
    ]);
});

test("read and write math, callouts and toggles", () => {
    const written = [
        "$$",
        "\\sum_{i=1}^{n} t_i",
        "\\le B",
        "$$",
        "",
        "$$x^2$$",
        "",
        "Costs $c_i \\ge 0$ for each team, not \\$5 or $ 6$.",
        "",
        "> [!TIP]",
        "> Book the venue",
        ">",
        "> - early",
        "",
        "> [!unknown]",
        "",
        "<details>",
        "<summary>Agenda &amp; notes</summary>",
        "",
        "Invite",
        "",
        "<details>",
        "<summary><h2>Launch</h2></summary>",
        "</details>",
        "",
        "</details>",
    ].join("\n");

    const blocks = Markdown.parse(written);
    expect(outlineOf(blocks)).toEqual([
        { type: "mathBlock", spans: [{ text: "\\sum_{i=1}^{n} t_i\n\\le B" }] },
        { type: "mathBlock", spans: [{ text: "x^2" }] },
        {
            type: "paragraph",
            spans: [
                { text: "Costs " },
                { node: { type: "math", value: "c_i \\ge 0" } },
                { text: " for each team, not $5 or $ 6$." },
            ],
        },
        {
            type: "callout",
            value: { icon: { icon: "circle-check" }, color: "green" },
            spans: [{ text: "Book the venue" }],
            blocks: [{ type: "list", value: { style: "bullet" }, spans: [{ text: "early" }] }],
        },
        { type: "quote", spans: [{ text: "[!unknown]" }] },
        {
            type: "toggle",
            spans: [{ text: "Agenda & notes" }],
            blocks: [
                { type: "paragraph", spans: [{ text: "Invite" }] },
                {
                    type: "heading",
                    value: { level: 2, isToggle: true },
                    spans: [{ text: "Launch" }],
                },
            ],
        },
    ]);

    // write them back as they were read, the one-line math on its own lines
    expect(Markdown.stringify(blocks)).toBe(
        written
            .replace("$$x^2$$", () => "$$\nx^2\n$$")
            .replace("or $ 6$", () => "or \\$ 6\\$")
            .replace("> [!unknown]", "> \\[!unknown\\]"),
    );
});

/** Write the span of an icon. */
function iconSpan(name: string): TextSpan {
    return { node: { type: "icon", value: name } };
}

test("roundtrip links with brackets in their text", () => {
    // read links with brackets in their text
    const link = { href: "https://example.com/a" };
    const text = [
        "See [[1]](https://example.com/a) and [a [b **c**] d](https://example.com/a).",
        "[[1] and [one](https://example.com/a)",
        "[[1]] stays, [x] too",
    ].join("\n\n");
    const blocks = Markdown.parse(text);

    // expect the links
    expect(outlineOf(blocks)).toEqual([
        paragraph(
            { text: "See " },
            { text: "[1]", marks: { link } },
            { text: " and " },
            { text: "a [b ", marks: { link } },
            { text: "c", marks: { link, bold: true } },
            { text: "] d", marks: { link } },
            { text: "." },
        ),
        paragraph({ text: "[[1] and " }, { text: "one", marks: { link } }),
        paragraph({ text: "[[1]] stays, [x] too" }),
    ]);
    expect(outlineOf(Markdown.parse(Markdown.stringify(blocks)))).toEqual(outlineOf(blocks));
});

test("read brackets in time that grows with their number", () => {
    const text = "[".repeat(20_000);

    expect(outlineOf(Markdown.parse(text))).toEqual([paragraph({ text })]);
});

test("write plain text", () => {
    // draw text of the characters that Markdown reads as more than themselves
    const random = new Random(2);
    const characters = "#*_`[]()<>&$~!|\\:.@-+=1a \n".split("");
    const changed = Array.from({ length: 500 }, () =>
        Array.from({ length: 24 }, () => characters[random.below(characters.length)])
            .join("")
            .replace(/[ \n]*\n[ \n]*/gu, "\n")
            .trim(),
    ).filter((written) => {
        const read = Markdown.parse(Markdown.plain(written));

        return read.length > 1 || TextSpan.plain(read[0]?.spans ?? []) !== written;
    });

    expect(changed).toEqual([]);
});

test("roundtrip prices beside formulas", () => {
    const blocks = Markdown.parse("From $5 and $6, with $a+b$ for $7");

    expect(outlineOf(blocks)).toEqual([
        paragraph(
            { text: "From $5 and $6, with " },
            { node: { type: "math", value: "a+b" } },
            { text: " for $7" },
        ),
    ]);
    expect(Markdown.stringify(blocks)).toBe("From \\$5 and \\$6, with $a+b$ for \\$7");
});

test("write what Markdown lacks as tags", () => {
    // read a page of tags
    const written = [
        '<callout icon="rocket" color="blue">Launch on Friday</callout>',
        "",
        '<span color="red" background="yellow">Late</span>, <u>not</u> on <date>2027-01-15</date>',
        "",
        "<columns>",
        "",
        "<column>",
        "",
        "Left",
        "",
        "</column>",
        "",
        "<column>",
        "",
        "- Right",
        "",
        "</column>",
        "",
        "</columns>",
        "",
        "<details>",
        "<summary>",
        "",
        "Costs **now**",
        "",
        "</summary>",
        "",
        '<bookmark href="https://example.com/?a=1&amp;b=2">https://example.com/?a=1&amp;b=2</bookmark>',
        "",
        "</details>",
        "",
        '<table hasHeaderRow="false" hasHeaderColumn="true">',
        '<colgroup><col width="120"><col align="end"></colgroup>',
        '<tr background="gray">',
        "<th>Hall</th>",
        "<td>$ 5</td>",
        "</tr>",
        "</table>",
        "",
        "<contents />",
        "",
        "<p></p>",
    ].join("\n");
    const blocks = Markdown.parse(written);

    // expect the blocks, and the Markdown written back
    expect(outlineOf(blocks)).toEqual([
        {
            type: "callout",
            value: { icon: { icon: "rocket" }, color: "blue" },
            spans: [{ text: "Launch on Friday" }],
        },
        paragraph(
            { text: "Late", marks: { color: "red", background: "yellow" } },
            { text: ", " },
            marked("not", "underline"),
            { text: " on " },
            { node: { type: "date", value: "2027-01-15" } },
        ),
        {
            type: "columns",
            blocks: [
                { type: "column", blocks: [paragraph({ text: "Left" })] },
                {
                    type: "column",
                    blocks: [
                        { type: "list", value: { style: "bullet" }, spans: [{ text: "Right" }] },
                    ],
                },
            ],
        },
        {
            type: "toggle",
            spans: [{ text: "Costs " }, marked("now", "bold")],
            blocks: [{ type: "bookmark", value: { href: "https://example.com/?a=1&b=2" } }],
        },
        {
            type: "table",
            value: {
                columns: [
                    { id: "column-0", width: 120, align: "start", background: null },
                    { id: "column-1", width: null, align: "end", background: null },
                ],
                hasHeaderRow: false,
                hasHeaderColumn: true,
            },
            blocks: [
                {
                    type: "tableRow",
                    value: { background: "gray" },
                    blocks: [cellIn(0, [{ text: "Hall" }]), cellIn(1, [{ text: "$ 5" }])],
                },
            ],
        },
        { type: "contents" },
        { type: "paragraph" },
    ]);
    expect(Markdown.stringify(blocks)).toBe(written.replace("$ 5", "&#36; 5"));

    // expect the text alone for a person to read
    expect(Markdown.stringify(blocks.slice(0, 3), undefined, "text")).toBe(
        "> Launch on Friday\n\nLate, not on 2027-01-15\n\nLeft\n\n- Right",
    );
});

test("keep unknown and invalid tags as text", () => {
    const lines = [
        "Press <kbd>K</kbd> or <span>go</span>",
        '<callout color="mauve">Go</callout>',
        "Bye</p>",
        "<date>soon</date>",
    ];

    expect(outlineOf(Markdown.parse(lines.join("\n\n")))).toEqual([
        paragraph({ text: lines[0] ?? "" }),
        paragraph({ text: '<callout color="mauve">' }),
        paragraph({ text: "Go" }),
        paragraph({ text: "</callout>" }),
        paragraph({ text: "Bye" }),
        paragraph({ text: "</p>" }),
        paragraph({ text: "<date>soon</date>" }),
    ]);
});

test("hide unfinished tags while streaming", () => {
    expect([
        last('Due <span color="re'),
        last('Due <span color="red">la'),
        last("Due <date>2027-"),
        last('<callout color="blue">Go'),
    ]).toEqual([
        paragraph({ text: "Due" }),
        paragraph({ text: "Due " }, { text: "la", marks: { color: "red" } }),
        paragraph({ text: "Due" }),
        { type: "callout", value: { icon: null, color: "blue" }, spans: [{ text: "Go" }] },
    ]);
});

test.for(["<u>", "</u>", "<p>", "</p>", "<callout>\n", "<p a='"])(
    "read many '%s' in time that grows with their number",
    (tag) => {
        // read a text of tags without a pair, a few milliseconds each thousand
        const text = tag.repeat(20_000);
        const read = Markdown.parse(text);

        // expect a depth the text can have
        expect(depthOf(read.slice(0, 100))).toBeLessThanOrEqual(TEXT_DEPTH + 1);
    },
);

/** Count the levels of nested blocks. */
function depthOf(blocks: readonly TextBlock[]): number {
    return blocks.length === 0 ? 0 : 1 + Math.max(...blocks.map((each) => depthOf(each.blocks)));
}
