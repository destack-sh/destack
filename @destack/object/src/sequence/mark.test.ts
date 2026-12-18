import { expect, test } from "@destack/test";
import { TextSpan } from "./mark.ts";

test("read an excerpt of spans with its mentions", () => {
    const ada = { type: "mention", value: { type: "person", id: "person-ada" } };
    const bo = { type: "mention", value: { type: "person", id: "person-bo" } };
    const spans: TextSpan[] = [
        { node: { type: "paragraph", value: null, depth: 0 } },
        { text: "Call " },
        { node: ada },
        { node: { type: "paragraph", value: null, depth: 0 } },
        { text: "Book the venue with " },
        { node: bo },
        { text: " soon ￼ typed" },
    ];
    const lines = TextSpan.lines(spans);

    // cut the second line, its node read back from the text's nodes
    expect({
        lines,
        excerpt: TextSpan.excerpt(
            { text: "Book the venue with ￼ soon", nodes: 1 },
            TextSpan.nodes(spans),
        ),
    }).toEqual({
        lines: "\nCall ￼\nBook the venue with ￼ soon   typed",
        excerpt: [{ text: "Book the venue with " }, { node: bo }, { text: " soon" }],
    });
});
