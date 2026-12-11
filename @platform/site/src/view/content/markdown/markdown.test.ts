import { expect, test } from "@destack/test";
import { renderMarkdown } from "./markdown.ts";

/** A page with a fence, an alert, a quotation, a footnote, a table, a figure and an abstract. */
const PAGE = `# Setup

\`\`\`ts title="install.ts"
const port = 1;
\`\`\`

> [!NOTE]
> Installs in one step.

> Programs must be written for people to read.
>
> — Harold Abelson

Read the notes.[^1]

| Command | Time |
| --- | --- |
| build | 3 s |

![A bull in a few lines](https://example.com/bull.jpg){width=600}
The Bull, 1945

> [!ABSTRACT]
> One stack for personal software.
>
> [Skip to Setup](#setup)

[^1]: One database per space.
`;

test("render blog markdown elements", () => {
    // render the markdown tree and pick top-level elements by index
    const tree = renderMarkdown(PAGE, {
        assets: [],
        kind: "blog",
        ownHeadings: new Set(["setup"]),
    });
    const elements = tree.children.filter((node) => node.type === "element");
    const element = (index: number) => {
        const found = elements[index];
        if (found === undefined) {
            throw new Error(`missing element ${index}`);
        }

        return found;
    };

    // name the heading after its text, one level under the post's title
    expect(element(0)).toEqual({
        type: "element",
        tagName: "h2",
        properties: { id: "setup" },
        children: [{ type: "text", value: "Setup" }],
    });

    // keep the fence's title, format, language and code on the listing
    expect(element(1)).toEqual({
        type: "element",
        tagName: "pre",
        properties: { dataLanguage: "ts", dataTitle: "install.ts", dataFormat: ".ts" },
        children: [
            {
                type: "element",
                tagName: "code",
                properties: { className: ["language-ts"] },
                children: [{ type: "text", value: "const port = 1;\n" }],
            },
        ],
    });

    // write the alert as GitHub does, titled by its kind
    expect(element(2).properties).toEqual({
        className: ["markdown-alert", "markdown-alert-note"],
    });

    // set the credit outside the quoted words, as the figure's caption
    expect([
        element(3).tagName,
        element(3).properties,
        element(3)
            .children.filter((node) => node.type === "element")
            .map((node) => node.tagName),
    ]).toEqual(["figure", { dataKind: "quote" }, ["blockquote", "figcaption"]]);

    // label each body cell with its column's header
    expect(JSON.stringify(element(5)).match(/"dataLabel":"[^"]*"/gu)).toEqual([
        '"dataLabel":"Command"',
        '"dataLabel":"Time"',
    ]);

    // carry the figure's image, width and number, the line under it as the caption
    expect(element(6)).toEqual({
        type: "element",
        tagName: "figure",
        properties: {
            dataKind: "image",
            dataWidth: "600",
            dataSrc: "https://example.com/bull.jpg",
            dataAlt: "A bull in a few lines",
            dataLabel: "Figure 1",
        },
        children: [
            {
                type: "element",
                tagName: "figcaption",
                properties: {},
                children: [{ type: "text", value: "The Bull, 1945" }],
            },
        ],
    });

    // set the abstract aside, its closing link to a heading as the skip link
    expect([
        element(7).tagName,
        element(7).properties,
        element(7)
            .children.filter((node) => node.type === "element")
            .map((node) => node.tagName),
    ]).toEqual([
        "aside",
        { dataKind: "abstract", dataTo: "#setup", dataSkip: "Skip to Setup" },
        ["p"],
    ]);

    // list the footnote under its visible heading, as GitHub does
    expect([element(8).tagName, element(8).properties]).toEqual([
        "section",
        { dataFootnotes: true, className: ["footnotes"] },
    ]);
});
