import { expect, test } from "@destack/test";
import { Memo } from "./cache.ts";

test("remove the least recently read sequence", () => {
    // read an old sequence between newer ones, with room for two
    const memo = new Memo<number>(2);
    const computed: number[] = [];
    for (const sequence of [8, 9, 1, 1, 9, 1, 8, 1, 9]) {
        memo.take(sequence, "rows", () => computed.push(sequence));
    }

    // expect one computation per stored sequence
    expect(computed).toEqual([8, 9, 1, 8, 9]);
});
