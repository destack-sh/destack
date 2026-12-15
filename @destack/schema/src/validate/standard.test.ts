import { expect, test } from "@destack/test";
import * as z from "zod";
import { describeIssues } from "./standard.ts";

test("describe issues by path", () => {
    // validate a missing nested field and a wrong root
    const nested = z
        .object({ queries: z.object({ notes: z.string() }) })
        .safeParse({ queries: {} });
    const root = z.string().safeParse(1);

    expect(
        [nested.error?.issues, root.error?.issues].map((issues) => describeIssues(issues ?? [])),
    ).toEqual([
        "queries.notes: invalid input: expected string, received undefined",
        "invalid input: expected string, received number",
    ]);
});

test("describe a union by its closest kind's issues", () => {
    // validate a circle whose radius is a string against circles and squares
    const shape = z.object({
        form: z.union([
            z.object({ kind: z.literal("circle"), radius: z.number() }),
            z.object({ kind: z.literal("square"), side: z.number(), corner: z.number() }),
        ]),
    });
    const parsed = shape.safeParse({ form: { kind: "circle", radius: "big" } });

    expect(describeIssues(parsed.error?.issues ?? [])).toEqual(
        "form.radius: invalid input: expected number, received string",
    );
});

test("describe a union by the kind whose tag matches", () => {
    // validate a square with a wrong side, which a circle misses by fewer issues
    const form = z.union([
        z.object({ kind: z.literal("circle") }).strict(),
        z.object({ kind: z.literal("square"), side: z.number(), corner: z.number() }).strict(),
    ]);
    const parsed = form.safeParse({ kind: "square", side: "big", corner: "round" });

    expect(describeIssues(parsed.error?.issues ?? [])).toEqual(
        "side: invalid input: expected number, received string; corner: invalid input: expected number, received string",
    );
});
