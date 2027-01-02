import { expect, test } from "@destack/test";
import { Excerpt, Search } from "./search.ts";

/** Mark the matched places of texts by brackets, with the score before them. */
function mark(query: string, ...texts: readonly string[]): string | undefined {
    const search = Search.of(query);
    const score = search.score(texts);
    const marked = texts.map((text) =>
        search
            .ranges(text)
            .reduceRight(
                (left, [start, end]) =>
                    `${left.slice(0, start)}[${left.slice(start, end)}]${left.slice(end)}`,
                text,
            ),
    );

    return score === undefined ? undefined : `${String(score)} ${marked.join(" | ")}`;
}

test("score word starts first", () => {
    expect([
        mark("change status", "Change status"),
        mark("cha", "Change status"),
        mark("change sta", "Change status"),
        mark("status change", "Change status"),
        mark("sta cha", "Change status"),
        mark("priority", "Change status", "Priority"),
        mark("pri", "Change status", "High priority"),
        mark("sta pri", "Change status", "Priority"),
        mark("ange", "Change status"),
        mark("tatus", "Change status", "Estatus"),
        mark("zzz", "Change status"),
        mark("sta zzz", "Change status"),
        mark("", "Change status"),
    ]).toEqual([
        "10 [Change] [status]",
        "8 [Cha]nge status",
        "8 [Change] [sta]tus",
        "6 [Change] [status]",
        "4 [Cha]nge [sta]tus",
        "9 Change status | [Priority]",
        "3 Change status | High [pri]ority",
        "2 Change [sta]tus | [Pri]ority",
        "1 Ch[ange] status",
        "1 Change s[tatus] | Es[tatus]",
        undefined,
        undefined,
        "8 Change status",
    ]);
});

test("mark folded text", () => {
    expect([
        mark("CAFÉ", "Le café"),
        mark("cafe", "Cafe\u0301s"),
        mark("fe", "Café"),
        mark("engine note", "engine-note"),
        mark("i̇st", "İstanbul"),
        mark("strasse", "Straße 12"),
        mark("stras", "Straße 12"),
        mark("a", "a b a"),
        mark("lodz", "Łódź"),
        mark("йод", "Йод"),
        mark("οδος", "Η οδός"),
        mark("한", "한국어"),
        mark("東京", "東京都庁"),
        mark("都庁", "東京都庁"),
        mark("庁", "東京都庁"),
        mark("東京 tower", "東京 Tower"),
        mark("买", "iPhone15买"),
        mark("ครับ", "สวัสดีครับ"),
        mark("हिन्दी", "मेरी हिन्दी"),
        mark("محمد", "مُحَمَّد"),
        mark("abc", "ＡＢＣ"),
        mark("finance", "ﬁnance"),
        mark("١", "١٢"),
    ]).toEqual([
        "6 Le [café]",
        "8 [Cafe\u0301]s",
        "1 Ca[fé]",
        "10 [engine]-[note]",
        "8 [İst]anbul",
        "8 [Straße] 12",
        "8 [Straß]e 12",
        "8 [a] b [a]",
        "10 [Łódź]",
        "10 [Йод]",
        "6 Η [οδός]",
        "8 [한]국어",
        "8 [東京]都庁",
        "6 東京[都庁]",
        "6 東京都[庁]",
        "10 [東京] [Tower]",
        "6 iPhone15[买]",
        "6 สวัสดี[ครับ]",
        "6 मेरी [हिन्दी]",
        "10 [مُحَمَّد]",
        "10 [ＡＢＣ]",
        "10 [ﬁnance]",
        "8 [١]٢",
    ]);
});

test("rank names before keywords", () => {
    // name each item before its keywords
    const items = [
        ["face with tongue", "party"],
        ["start", "art"],
        ["partying face", "birthday"],
        ["party popper", "tada"],
        ["art", "paint"],
    ];
    const rank = (search: string) =>
        Search.of(search)
            .rank(items, (item) => item)
            .map(([name]) => name);

    expect([rank("party"), rank("art"), rank("tada")]).toEqual([
        ["partying face", "party popper", "face with tongue"],
        ["art", "start", "face with tongue", "partying face", "party popper"],
        ["party popper"],
    ]);
});

test("rank stably", () => {
    const items = ["Order book", "Reorder", "Margins", "Order", "The orders", "The order form"];

    expect({
        order: Search.of("order").rank(items, (item) => [item]),
        blank: Search.of(" - ").rank(items, (item) => [item]),
        none: Search.of("zzz").rank(items, (item) => [item]),
    }).toEqual({
        order: ["Order", "Order book", "The order form", "The orders", "Reorder"],
        blank: items,
        none: [],
    });
});

test("cut a passage", () => {
    const text =
        "Two minutes of film.\nWe check the margins before the order form goes to the printer.\nDone";

    expect([
        Search.of("margins order").excerpt(text, 40),
        Search.of("printer").excerpt(text, 40),
        Search.of("two").excerpt(text, 12),
        Search.of("done").excerpt(text),
        Search.of("手紙").excerpt(`東京都庁で手紙を買う。${"東京".repeat(20)}`, 12),
        Search.of("zzz").excerpt(text),
        Search.of("").excerpt(text),
    ]).toEqual([
        { text: "We check the margins before the order…", firstNode: 0 },
        { text: "…goes to the printer. Done", firstNode: 0 },
        { text: "Two minutes…", firstNode: 0 },
        { text: "Done", firstNode: 0 },
        { text: "…京都庁で手紙を買う。東京…", firstNode: 0 },
        undefined,
        undefined,
    ]);
});

test("cut the passage at a text's start", () => {
    const text = "\n\ufffc\nTwo minutes of film, then the margins.\nDone";

    expect([
        Excerpt.start(text, 12),
        Excerpt.start(text),
        Excerpt.start("Short"),
        Excerpt.start("\n \n"),
    ]).toEqual([
        { text: "Two minutes…", firstNode: 1 },
        { text: "Two minutes of film, then the margins. Done", firstNode: 1 },
        { text: "Short", firstNode: 0 },
        undefined,
    ]);
});

test("cut a passage with its inline nodes", () => {
    const text = "Call \ufffc today.\nBook the venue with \ufffc soon, then \ufffc pays.";

    expect([Search.of("venue").excerpt(text), Search.of("pays").excerpt(text, 12)]).toEqual([
        { text: "Book the venue with \ufffc soon, then \ufffc pays.", firstNode: 1 },
        { text: "…\ufffc pays.", firstNode: 2 },
    ]);
});

test("suggest the likely word", () => {
    const terms = ["order", "ordering", "older", "orchid", "harbour", "harbours"].map(
        (term, index) => ({
            term,
            rows: index === 1 ? 9 : 1,
        }),
    );
    const closest = (word: string, isLast = false) => Search.closest(word, terms, isLast);

    expect({
        has: closest("order"),
        start: closest("orch"),
        left: closest("ordr"),
        swapped: closest("odrer"),
        plural: closest("orders"),
        two: closest("harbuors"),
        last: closest("ordri", true),
        short: closest("ord2"),
        far: closest("margin"),
    }).toEqual({
        has: "order",
        start: "orch",
        left: "order",
        swapped: "order",
        plural: "order",
        two: "harbours",
        last: "ordering",
        short: undefined,
        far: undefined,
    });
});

test("refuse empty or long searches", () => {
    const many = Array.from({ length: 33 }, (_each, index) => `w${String(index)}`).join(" ");

    expect(() => Search.parse(" - ")).toThrow("search ' - ' is invalid: has 0 words, not 1 to 32");
    expect(() => Search.parse(many)).toThrow(
        `search '${many}' is invalid: has 33 words, not 1 to 32`,
    );
    expect(Search.of(many).words.length).toBe(32);
    expect(Search.parse("Ada LOV").words).toEqual(["ada", "lov"]);
});

test("mark long texts in time", () => {
    // search words that match everywhere, nowhere, and in one long run
    const length = 200_000;
    const texts = ["a ".repeat(length / 2), "a".repeat(length), "漢".repeat(length)];
    const marked = texts.map((text) =>
        ["a", "漢", "zz"].map((word) => Search.of(word).ranges(text).length),
    );

    // count the places of each word, a run of letters having one
    expect(marked).toEqual([
        [length / 2, 0, 0],
        [1, 0, 0],
        [0, length, 0],
    ]);
});
