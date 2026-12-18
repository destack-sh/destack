import type { SearchResult } from "@destack/object/client";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import type { Terminal } from "../terminal/index.ts";
import type { SearchRequest } from "@destack/object/client";
import { SpaceSearch } from "./search.ts";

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

test("render search results with excerpts, typo notice, facets, and watch distinct updates", async () => {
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
    const rendered = SpaceSearch.render(first, PLAIN_TERMINAL);
    expect(rendered).toBe(
        [
            'Showing results for "deployment"',
            "page  Architecture roadmap  page-1",
            "  Zero-downtime deployment guide by @user-ada.",
            "page (1)",
        ].join("\n"),
    );

    // render empty results plainly
    expect(
        SpaceSearch.render({ text: "missing", isCorrected: false, hits: [] }, PLAIN_TERMINAL),
    ).toBe("No matches.");

    // watch yields the initial result, suppresses duplicate polls, and emits on change
    const second: SearchResult = {
        ...first,
        hits: [
            ...first.hits,
            {
                reference: {
                    packageId: PACKAGE_ID,
                    type: "task",
                    scope: SPACE_ID,
                    id: "task-1",
                },
                row: { id: "task-1", title: "Verify deployment" },
                relevance: 8,
            },
        ],
        facets: { type: { page: 1, task: 1 } },
    };
    const sequence = [first, first, second];
    let step = 0;
    const query: SearchRequest = {
        scope: SPACE_ID,
        text: "deployment",
        limit: 10,
        typos: "correct",
        facets: true,
    };
    const clock = {
        sleep: async (_milliseconds: number, signal?: AbortSignal) => {
            if (signal?.aborted === true) {
                throw signal.reason;
            }
        },
    };
    const controller = new AbortController();
    const emitted: number[] = [];
    for await (const result of SpaceSearch.watch(
        async () => {
            const next = sequence[Math.min(step, sequence.length - 1)] ?? second;
            step += 1;

            return next;
        },
        query,
        clock,
        controller.signal,
        1,
    )) {
        emitted.push(result.hits.length);
        if (emitted.length === 2) {
            controller.abort();
        }
    }
    expect(emitted).toEqual([1, 2]);
});
