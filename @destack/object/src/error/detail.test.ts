import { Localization } from "@destack/locale";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Correction } from "./detail.ts";
import { ObjectError, refuseInput } from "./error.ts";

test("tell what to correct in refused input", () => {
    // refuse an empty title, a count that is no number, and a missing date
    const input = { title: "", count: "two" };
    const shape = schema.object({
        title: schema.string().min(1),
        count: schema.number(),
        due: schema.object({ date: schema.string() }),
    });
    const refused = refuseInput(input, shape.safeParse(input).error?.issues ?? []);

    // refuse a title by a rule with words of its own
    const plain = schema.object({ title: schema.string().refine(() => false, "a plain title") });
    const worded = refuseInput(input, plain.safeParse(input).error?.issues ?? []);

    // expect a correction for each, and none for the rule and another failure
    const localization = Localization.of("en", [], { timeZone: "UTC", bidiIsolation: "none" });
    const corrections = Correction.of(refused).map(({ path, message }) => [
        path,
        localization.render(message),
    ]);
    expect({
        corrections,
        worded: Correction.of(worded),
        other: Correction.of(ObjectError.of("OBJECT_NOT_FOUND", "card not found")),
    }).toEqual({
        corrections: [
            [["title"], "Enter a value"],
            [["count"], "Enter a number"],
            [["due"], "Enter a value"],
        ],
        worded: [],
        other: [],
    });
});
