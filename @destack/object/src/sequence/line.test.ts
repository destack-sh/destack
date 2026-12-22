import { expect, test } from "@destack/test";
import { MarkdownLine, TITLE_LINE } from "./line.ts";

/** Lines whose syntax a title leaves as written. */
const PLAIN = [
    "# 1 of the **plan**",
    "- [ ] call _Ada_ ~~today~~",
    "1. read [the docs](https://destack.sh)",
    "> C:\\*.ts &amp; <b>x</b> $x$ https://destack.sh",
    "    four spaces",
    "one ` backtick",
    "| a | b |",
    "",
];

test("read code in a title, leaving all other syntax as written", () => {
    // read lines without code, then some with it
    const plain = PLAIN.map((text) => TITLE_LINE.plain(text));
    const spans = ["Fix `sorts()` in **bold**", "`a`", "`` x`y ``  # `b`"].map((text) =>
        TITLE_LINE.spans(text),
    );

    expect(plain).toEqual(PLAIN);
    expect(spans).toEqual([
        [{ text: "Fix " }, { text: "sorts()", marks: { code: true } }, { text: " in **bold**" }],
        [{ text: "a", marks: { code: true } }],
        [
            { text: "x`y", marks: { code: true } },
            { text: "  # " },
            { text: "b", marks: { code: true } },
        ],
    ]);
});

test("find where each character of a plain title is written", () => {
    const text = "Fix `a` and `` x`y ``!";
    const plain = TITLE_LINE.plain(text);
    const written = plain.split("").map((_, index) => text[TITLE_LINE.offset(text, index + 1) - 1]);

    expect([written.join(""), TITLE_LINE.offset(text, 0)]).toEqual([plain, 0]);
});

test("leave a mark it does not allow as written", () => {
    expect(new MarkdownLine([]).spans("Fix `sorts()`")).toEqual([{ text: "Fix `sorts()`" }]);
});
