import { canonicalize, type JsonValue, nth } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Subject } from "@destack/sync";
import type { TextBlock, TextSpan } from "../sequence/index.ts";
import { Embed, Markdown, MarkdownParser, Mention } from "./index.ts";
import { CALLOUT_KINDS, CALLOUTS } from "./dialect.ts";
import { Writer } from "./writer.ts";

/** The package of the people mentioned. */
const PEOPLE = "package-01a0c80b-614e-739e-a21a-66fd749e17ca";

/** The summaries of drawn toggles, with characters HTML writes as entities. */
const SUMMARIES = ["Plan", "a < b & c"] as const;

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
                { text: " and a second line.\nAfter a break & \n bold *stars* " },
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
            blocks: [
                { type: "paragraph", spans: [{ text: "quoted" }] },
                { type: "list", value: { style: "bullet" }, spans: [{ text: "in a list" }] },
            ],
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

test("roundtrip any blocks in pieces", () => {
    // draw documents from text that looks like marks, links, lists and tables
    const random = new Random(1);
    const changed: string[] = [];
    for (let draw = 0; draw < 60; draw += 1) {
        const blocks = random.blocks(0);
        const written = Markdown.stringify(blocks);
        const read = Markdown.parse(written);
        if (JSON.stringify(shownOf(read)) !== JSON.stringify(shownOf(blocks))) {
            changed.push(written);
        }

        // read it in pieces as whole
        const parser = new MarkdownParser();
        while (parser.text.length < written.length) {
            parser.append(written.slice(parser.text.length, parser.text.length + random.below(30)));
            parser.blocks(true);
        }
        if (JSON.stringify(parser.blocks(false)) !== JSON.stringify(read)) {
            changed.push(`in pieces: ${written}`);
        }
    }

    expect(changed).toEqual([]);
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

/** What random text is made of, some of it what Markdown reads as more. */
const WORDS = [
    ..."one x 5 * ! a*b snake_case _a a_ #no [b] <t> a|b ~~s a~b \\e &amp; `q > +".split(" "),
    ..."1. - --- === www.e.com a@b.c https://e.com".split(" "),
];

/** Random blocks, the same every run. */
class Random {
    /** The state the next number comes from. */
    #state: number;

    /** Start from a seed. */
    constructor(seed: number) {
        this.#state = seed;
    }

    /** Draw a number from zero up to another. */
    below(end: number): number {
        this.#state = (this.#state * 1_103_515_245 + 12_345) % 2_147_483_648;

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

    /** Draw a block, with others in it but for deep ones. */
    block(depth: number): TextBlock {
        // draw one with text alone
        const inner = depth < 3 && this.below(2) === 0 ? this.blocks(depth + 1) : [];
        switch (this.below(depth < 3 ? 12 : 4)) {
            case 0:
                return blockOf(
                    "heading",
                    { level: 1 + this.below(6), isToggle: false },
                    this.spans(),
                );
            case 1:
                return blockOf("divider", null);
            case 2: {
                const text = this.one(["a", "``` x", "a\n\n  b"]);

                return blockOf("codeBlock", { language: "ts" }, [{ text }]);
            }
            // draw one with others in it
            case 4:
                return blockOf("list", { style: "bullet" }, this.spans(), inner);
            case 5:
                return blockOf("list", { style: "number", start: 1 }, this.spans(), inner);
            case 6:
                return blockOf("todo", { isChecked: this.below(2) === 0 }, this.spans(), inner);
            case 7:
                return this.below(2) === 0
                    ? blockOf("quote", null, [], this.blocks(depth + 1))
                    : this.table();
            case 8: {
                const kind = this.one(CALLOUT_KINDS);

                return blockOf("callout", { ...CALLOUTS[kind] }, this.spans(), inner);
            }
            case 9:
                return blockOf("toggle", null, [{ text: this.one(SUMMARIES) }], inner);
            case 10: {
                const level = 1 + this.below(6);
                const summary = [{ text: this.one(SUMMARIES) }];

                return blockOf("heading", { level, isToggle: true }, summary, inner);
            }
            case 11:
                return blockOf("mathBlock", null, [{ text: this.one(["x^2", "a\n\\le b"]) }]);
            default:
                return blockOf("paragraph", null, this.spans());
        }
    }

    /** Draw a table, some of its cells empty. */
    table(): TextBlock {
        const columns = this.many(3, (index) => ({
            id: `column-${String(index)}`,
            width: null,
            align: this.one(["start", "center", "end"]),
            background: null,
        }));
        const cell = ({ id }: { readonly id: string }) =>
            blockOf(
                "tableCell",
                { column: id, background: null },
                this.below(5) === 0 ? [] : this.spans(),
            );
        const rows = this.many(3, () =>
            blockOf("tableRow", { background: null }, [], columns.map(cell)),
        );
        const value = { columns, hasHeaderRow: true, hasHeaderColumn: false };

        return blockOf("table", value, [], rows);
    }

    /** Draw spans, each with some marks. */
    spans(): TextSpan[] {
        return this.many(3, (index) => {
            const words = this.many(3, () => this.one(WORDS)).join(" ");
            const marks = {
                ...(this.below(3) === 0 ? { bold: true } : {}),
                ...(this.below(3) === 0 ? { italic: true } : {}),
                ...(this.below(5) === 0 ? { strike: true } : {}),
                ...(this.below(6) === 0 ? { code: true } : {}),
                ...(this.below(6) === 0
                    ? {
                          link: {
                              href: this.one([
                                  "https://e.com/a",
                                  "https://e.com/b(c)",
                                  "https://e.com/d e",
                              ]),
                          },
                      }
                    : {}),
            };

            return { text: (index > 0 && this.below(2) === 0 ? " " : "") + words, marks };
        });
    }
}

/** Write a block. */
function blockOf(
    type: string,
    value: TextBlock["value"],
    spans: readonly TextSpan[] = [],
    blocks: readonly TextBlock[] = [],
): TextBlock {
    return { key: "", type, value, spans, blocks };
}

/** Write blocks as they show: each word and code with its marks, the space between without. */
function shownOf(blocks: readonly TextBlock[]): unknown[] {
    return blocks.map((block) => {
        // put a same mark's stretches together
        const stretches: [marks: string, text: string][] = [];
        for (const span of block.spans) {
            const text = "text" in span ? span.text : "";
            const marks = "text" in span ? (span.marks ?? {}) : {};
            const pieces = marks["code"] === true ? [text] : (text.match(/\s+|\S+/gu) ?? []);
            for (const piece of pieces) {
                const written = marks["code"] !== true && piece.trim() === "" ? {} : marks;
                const key = canonicalize(written);
                const before = stretches.at(-1);
                if (before?.[0] === key) {
                    before[1] += piece;
                } else {
                    stretches.push([key, piece]);
                }
            }
        }

        return [block.type, block.value, stretches, shownOf(block.blocks)];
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
        { type: "quote", blocks: [{ type: "paragraph", spans: [{ text: "[!unknown]" }] }] },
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
