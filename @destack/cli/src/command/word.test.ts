import { expect, test } from "@destack/test";
import { shellWord } from "./word.ts";

test("quote a word for a shell", () => {
    // quote spaces and quotes alone
    const words = ["trip.destack", "@ada/work", "today 15:07", "Ada's trip", "", "$HOME"];
    expect(words.map((each) => shellWord(each))).toEqual([
        "trip.destack",
        "@ada/work",
        "'today 15:07'",
        String.raw`'Ada'\''s trip'`,
        "''",
        "'$HOME'",
    ]);
});
