import type { SearchResult } from "@destack/object/client";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import type { Terminal } from "../terminal/index.ts";
import { References } from "../terminal/frame.ts";
import { TestCli } from "../test/cli.ts";
import { render } from "./search.ts";

/** A sample package identifier for search test hits. */
const PACKAGE_ID = schema
    .identifier("package")
    .parse("package-01996ab0-0000-7000-8000-0000000000a1");

/** A sample space identifier for search test hits. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000a2");

/** Plain identity terminal formatter for deterministic output assertions. */
const PLAIN_TERMINAL: Pick<Terminal, "style"> = {
    style: (_style, text) => text,
};

/** No mentioned objects, which writes each mention by its identifier. */
const NO_REFERENCES = new References(TestCli.terminal(), new Map());

test("render search results with excerpts, typo notice and facets", () => {
    // render a typo-corrected result with an excerpt and type facets
    const first: SearchResult = {
        text: "deployment",
        isCorrected: true,
        hits: [
            {
                reference: {
                    packageId: PACKAGE_ID,
                    type: "page",
                    scope: SPACE_ID,
                    id: "page-1",
                },
                row: { id: "page-1", title: "Architecture roadmap" },
                relevance: 6,
                excerpt: [
                    { text: "Zero-downtime deployment guide by " },
                    {
                        node: {
                            type: "mention",
                            value: {
                                packageId: PACKAGE_ID,
                                type: "user",
                                scope: "universe",
                                id: "user-ada",
                            },
                        },
                    },
                    { text: "." },
                ],
            },
        ],
        facets: { type: { page: 1 } },
    };
    const rendered = render(first, PLAIN_TERMINAL, NO_REFERENCES);
    expect(rendered).toBe(
        [
            'Showing results for "deployment"',
            "page  Architecture roadmap  page-1",
            "  Zero-downtime deployment guide by @user-ada.",
            "type: page (1)",
        ].join("\n"),
    );

    // render empty results plainly
    expect(
        render({ text: "missing", isCorrected: false, hits: [] }, PLAIN_TERMINAL, NO_REFERENCES),
    ).toBe("No matches.");
});
