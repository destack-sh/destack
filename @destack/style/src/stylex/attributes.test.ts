import { expect, test } from "@destack/test";
import { attributes, attrs, create } from "@destack/style";

/** A dynamic style whose property StyleX names in camel case. */
const styles = create({
    row: (row: number) => ({ gridRow: row }),
});

test("set dynamic variables", () => {
    expect(attrs(styles.row(3))).toEqual({ class: "x33j1x8", style: "--x-gridRow:3" });
});

test("apply inline styles after", () => {
    expect(attributes(styles.row(3), { "pointer-events": "none" })).toEqual({
        class: "x33j1x8",
        style: "--x-gridRow:3;pointer-events:none",
    });
});

test("give nothing for no styles", () => {
    expect(attributes([null, false], undefined)).toEqual({});
});

test("keep CSS text styles", () => {
    expect(attributes(null, "color:red")).toEqual({ style: "color:red" });
});
