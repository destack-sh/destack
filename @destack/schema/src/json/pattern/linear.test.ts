import { expect, test } from "@destack/test";
import * as linear from "./linear.ts";
import * as native from "./native.ts";

/** Read the message a refused pattern throws, or "accepted". */
function refused(run: () => unknown): string {
    try {
        run();

        return "accepted";
    } catch (error) {
        return error instanceof TypeError ? error.message : "other";
    }
}

test("match patterns in linear time", () => {
    // match a plain pattern with both
    const linearPattern = new linear.Pattern("^[a-z]+-[0-9]+$");
    const nativePattern = new native.Pattern("^[a-z]+-[0-9]+$");
    const backreference = "^(a)\\1$";

    // expect the same matches, and the backreference refused by RE2 alone, constructed or required
    expect({
        linear: [linearPattern.test("ada-1"), linearPattern.test("Ada 1")],
        native: [nativePattern.test("ada-1"), nativePattern.test("Ada 1")],
        constructed: refused(() => new linear.Pattern(backreference)),
        required: refused(() => linear.Pattern.require(backreference)),
        nativeRequired: refused(() => native.Pattern.require(backreference)),
        accepted: new native.Pattern(backreference).test("aa"),
    }).toEqual({
        linear: [true, false],
        native: [true, false],
        constructed: "json schema pattern '^(a)\\1$' is not declarable",
        required: "json schema pattern '^(a)\\1$' is not declarable",
        nativeRequired: "accepted",
        accepted: true,
    });
});
