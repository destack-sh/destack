import { WORKLOAD_FORMAT } from "@destack/object/workload";
import { present, schema, toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Failure } from "@destack/error";
import { FrameFailure, PageHead, RenderRequest } from "./render.ts";

test("digest the render request beside the sandbox format", async () => {
    // compare the digest beside the tag: a changed request takes a raised sandbox number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await WORKLOAD_FORMAT.describe(toJsonShape(RenderRequest), crypto)).toEqual({
        format: "destack.object.workload/3",
        oldest: 3,
        digest: "0e7f01f7d3ebf4d51b91c491abf41eea0b5f811a05db2a4cd361b6b8f058ac35",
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

test("post a frame's failure to its host's origin alone", () => {
    // write the page for a failure whose message closes a script element
    const failure = Failure.of(Failure.http("NOT_FOUND", "view '</script>' not found"));
    const html = FrameFailure.page(failure, new URL("https://home.space.example/apps?tab=1"));
    const posted = /^<!doctype html><script>parent\.postMessage\((.*), (".*")\);<\/script>$/u.exec(
        html,
    );

    // expect the message and the origin back, the script element closed once
    expect({
        message: FrameFailure.parse(JSON.parse(present(posted?.[1], "the posted message"))),
        origin: schema.string().parse(JSON.parse(present(posted?.[2], "the posted origin"))),
        closes: html.split("</script>").length - 1,
    }).toEqual({
        message: { destack: "frame.fail", failure },
        origin: "https://home.space.example",
        closes: 1,
    });
});
