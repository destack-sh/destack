import { Markdown, MarkdownParser, Mention } from "@destack/object/markdown";
import { RICH_TEXT, TextSchema, TextSequence } from "@destack/object";
import { Subject } from "@destack/sync";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { markup, render, testWorld } from "@destack/view/test";
import { Text, type TextReveal, TextLine } from "./index.ts";
import { Chunk, type Group } from "./flow.tsx";
import { TextHeading } from "./outline.ts";

/** Render Markdown and read the markup of its blocks. */
function drawn(text: string): string {
    const { container } = render(() => <Text blocks={Markdown.parse(text)} />);
    flush();

    return blocksOf(container);
}

/** Read the markup of a text's blocks, inside the prose and page elements. */
function blocksOf(container: Element): string {
    return markup(container).replace(/^<div[^>]*><div data-chunk="">|<\/div><\/div>$/gu, "");
}

/** Write a link as the page has it. */
function anchor(href: string, text: string): string {
    return `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
}

test("draw blocks by element", () => {
    expect([
        drawn("## Plan\n\n**bold _both_** ~~gone~~ `code`\\\nnext"),
        drawn("- one\n- two\n  1. nested"),
        drawn("> quoted\n\n---"),
    ]).toEqual([
        '<h2 dir="ltr" data-anchor="0">Plan</h2><p dir="ltr"><strong>bold </strong><strong><em>both</em></strong> <s>gone</s> <code>code</code><br>next</p>',
        '<ul dir="ltr"><li>one</li><li>two<ol dir="ltr"><li>nested</li></ol></li></ul>',
        '<blockquote dir="ltr"><p dir="ltr">quoted</p></blockquote><hr>',
    ]);
});

test("guard links and images", () => {
    expect([
        drawn("[web](https://example.com) [mail](mailto:a@b.c)"),
        drawn("[script](javascript:alert) <b onclick=x>html</b>"),
        drawn("![words](https://example.com/a.png?secret=1)"),
    ]).toEqual([
        `<p dir="ltr">${anchor("https://example.com", "web")} <a href="mailto:a@b.c">mail</a></p>`,
        '<p dir="ltr">script <strong>html</strong></p>',
        `<p>${anchor("https://example.com/a.png?secret=1", "words")}</p>`,
    ]);
});

test("keep shown text while streaming", () => {
    // render a streaming list and paragraph, and select a word
    const parser = new MarkdownParser();
    parser.append("# Title\n\n- one\n- two\n\nA long **sen");
    const [blocks, setBlocks] = createSignal(parser.blocks(true));
    const { container } = render(() => <Text blocks={blocks()} isStreaming reveal="none" />);
    flush();
    const nodes = () => {
        const found: Node[] = [];
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
        while (walker.nextNode() !== null) {
            found.push(walker.currentNode);
        }

        return found;
    };
    const before = nodes();
    const word = document.createRange();
    const [, , , sentence] = before;
    word.setStart(sentence ?? container, 2);
    word.setEnd(sentence ?? container, 6);

    // write on, and into another block
    parser.append("tence** goes on.\n\nNext");
    setBlocks(parser.blocks(true));
    flush();
    const after = nodes();

    expect({
        before: before.map((node) => node.textContent),
        same: before.map((node) => after.includes(node)),
        after: after.map((node) => node.textContent),
        selected: word.toString(),
    }).toEqual({
        before: ["Title", "one", "two", "A long ", "sen"],
        same: [true, true, true, true, true],
        after: ["Title", "one", "two", "A long ", "sen", "tence", " goes on.", "Next"],
        selected: "long",
    });
});

test("tell a changed heading from other changed text", () => {
    // type a paragraph under a heading, then a second heading
    const [title, before, after, next] = Markdown.parse("# Plan\n\nShip\n\nShip it\n\n## Next");
    const headings = [
        [title, before],
        [title, after],
        [title, after, next],
    ].map((blocks) => TextHeading.list(blocks.filter((block) => block !== undefined)));

    // compare the headings before and after each change
    const [first = [], second = [], third = []] = headings;
    expect([TextHeading.isSame(first, second), TextHeading.isSame(second, third)]).toEqual([
        true,
        false,
    ]);
});

test("redraw a retyped block", () => {
    const parser = new MarkdownParser();
    parser.append("Title");
    const [blocks, setBlocks] = createSignal(parser.blocks(true));
    const { container } = render(() => <Text blocks={blocks()} />);
    flush();
    const before = blocksOf(container);
    parser.append("\n=====\n\nText");
    setBlocks(parser.blocks(true));
    flush();

    expect([before, blocksOf(container)]).toEqual([
        '<p dir="ltr">Title</p>',
        '<h1 dir="ltr" data-anchor="0">Title</h1><p dir="ltr">Text</p>',
    ]);
});

test("reveal by unit", async () => {
    // write a text that another is added to once it is whole
    const { simulation } = testWorld();
    const shownBy = async (reveal: TextReveal) => {
        const [blocks, setBlocks] = createSignal(Markdown.parse("One two"));
        const [isStreaming, setStreaming] = createSignal(true);
        const { container } = render(() => (
            <Text blocks={blocks()} isStreaming={isStreaming()} reveal={reveal} />
        ));
        const shown: string[] = [];
        const run = async () => {
            for (let frame = 0; frame < 60; frame += 1) {
                await simulation.sleep(17);
                flush();
                const waiting = [...container.querySelectorAll("[data-slot=text-stretch]")];
                const hidden = waiting.filter(
                    (each) => reveal === "line" && !each.hasAttribute("data-revealed"),
                );
                const length = hidden.reduce((sum, { textContent }) => sum + textContent.length, 0);
                const text = container.textContent;
                shown.push(text.slice(0, text.length - length));
            }
        };
        flush();
        await run();
        setStreaming(false);
        flush();
        await run();
        setBlocks(Markdown.parse("One two\n\nthree"));
        setStreaming(true);
        flush();
        const again = container.textContent;
        setStreaming(false);
        flush();
        await run();

        return { steps: [...new Set(shown)], again };
    };

    expect({
        line: await shownBy("line"),
        word: await shownBy("word"),
        character: (await shownBy("character")).steps.length,
        none: await shownBy("none"),
    }).toEqual({
        line: { steps: ["", "One two", "One twothree"], again: "One two" },
        word: { steps: ["One ", "One two", "One twothree"], again: "One two" },
        character: 12,
        none: { steps: ["One two", "One twothree"], again: "One twothree" },
    });
});

test("draw types by component", () => {
    const blocks = [
        {
            key: "a",
            type: "callout",
            value: { tone: "warning" },
            spans: [
                { text: "Mind ", marks: { tint: "red" } },
                { node: { type: "mention", value: "Ada" } },
            ],
            blocks: [],
        },
    ];
    const { container } = render(() => (
        <Text
            blocks={blocks}
            components={{
                blocks: {
                    callout: (properties) => (
                        <aside>
                            <TextLine block={properties.block} element="span" />
                        </aside>
                    ),
                },
                marks: { tint: (properties) => <b>{properties.children}</b> },
                nodes: { mention: (properties) => <i>{JSON.stringify(properties.value)}</i> },
            }}
        />
    ));
    flush();

    expect(container.querySelector("aside")?.outerHTML).toBe(
        '<aside><b>Mind </b><i>"Ada"</i></aside>',
    );
});

test("label todo boxes", () => {
    // render todos without a handler, then with one
    const [todo] = Markdown.parse("- [ ] Ask the printer");
    const changes: unknown[] = [];
    const { container } = render(() => (
        <>
            <Text blocks={Markdown.parse("- [x] Send the proof")} />
            <Text
                blocks={todo === undefined ? [] : [todo]}
                onValueChange={(block, value) => changes.push([block === todo, value])}
            />
        </>
    ));
    flush();
    const boxes = [...container.querySelectorAll<HTMLElement>("[role=checkbox]")];
    for (const box of boxes) {
        box.click();
    }
    flush();

    expect({
        boxes: boxes.map((box) => [
            document.getElementById(box.getAttribute("aria-labelledby") ?? "")?.textContent,
            box.getAttribute("aria-checked"),
            box.getAttribute("aria-readonly"),
        ]),
        changes,
    }).toEqual({
        boxes: [
            ["Send the proof", "true", "true"],
            ["Ask the printer", "false", null],
        ],
        changes: [[true, { isChecked: true }]],
    });
});

test("draw mentions by type outside a view", () => {
    // mention Ada with no mounted view to read her through
    const ada = Subject.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000009",
        type: "person",
        scope: "team",
        id: "ada",
    });
    const text = `Ask ${Mention.markdown(ada, "Ada")}`;
    const { container } = render(() => <Text blocks={Markdown.parse(text)} />);
    flush();

    expect(container.querySelector("p")?.textContent).toBe("Ask @mention");
});

test("draw a version's suggestions as insertions and deletions", () => {
    // suggest a version that replaces a word over a paragraph
    const main = new TextSequence().apply({
        insert: { type: "paragraph", value: null, depth: 0 },
        run: "main",
        start: 0,
    });
    const written = main.apply({
        insert: "Ship the beta",
        run: "main",
        start: 1,
        after: { run: "main", offset: 0 },
    });
    const version = written
        .apply({ delete: [{ run: "main", start: 6, text: 3 }] })
        .apply({ insert: "our", run: "ada", start: 0, after: { run: "main", offset: 5 } });
    const suggested = written.suggest(version);

    // draw the added word as an insertion and the removed one as a deletion
    const { container } = render(() => (
        <Text blocks={suggested.blocks(TextSchema.of(...RICH_TEXT))} />
    ));
    flush();
    expect(
        [...container.querySelectorAll("[data-suggestion]")].map((element) => [
            element.tagName,
            element.textContent,
        ]),
    ).toEqual([
        ["INS", "our"],
        ["DEL", "the"],
    ]);
});

test("cut a long text into chunks no longer than the limit", () => {
    // cut a thousand groups whose key never hashes to a cut
    const groups: Group[] = Array.from({ length: 1000 }, () => ({
        key: "line",
        list: null,
        blocks: [],
    }));
    const sizes = Chunk.cut(groups, []).map((chunk) => chunk.groups.length);

    // expect full chunks, then the rest
    expect(sizes).toEqual([256, 256, 256, 232]);
});
