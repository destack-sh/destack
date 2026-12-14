import { WORKLOAD_FORMAT } from "@destack/object/workload";
import { present, toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { PageHead, RenderRequest } from "./render.ts";

test("digest the render request beside the sandbox format", async () => {
    // compare the digest beside the tag: a changed request takes a raised sandbox number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await WORKLOAD_FORMAT.describe(toJsonShape(RenderRequest), crypto)).toEqual({
        format: "destack.object.workload/8",
        oldest: 8,
        digest: "174213e62ec5f137f563581ce56b80b447e1bbc0de26ba97940ab06a5874ad32",
    });
});

test("prerender links to the origins below a domain", () => {
    // read the rule for the space domain: links below it, except the page's own origin's
    const html = PageHead.speculation(new URL("https://space.example"));
    const rules = /<script type="speculationrules">(.*?)<\/script>/u.exec(html)?.[1];
    expect(JSON.parse(present(rules, "the speculation rules"))).toEqual({
        prerender: [
            {
                source: "document",
                where: {
                    and: [
                        { href_matches: "https://*.space.example/*" },
                        { not: { href_matches: "/*" } },
                    ],
                },
                eagerness: "moderate",
            },
        ],
    });
});
