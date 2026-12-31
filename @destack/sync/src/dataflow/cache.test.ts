import { expect, test } from "@destack/test";
import { Memo } from "./cache.ts";

test("drop the least recently taken sequence", () => {
    // take an old sequence between newer ones, with room for two
    const memo = new Memo<number>(2);
    const computed: number[] = [];
    for (const sequence of [8, 9, 1, 1, 9, 1, 8, 1, 9]) {
        memo.take(sequence, "rows", () => computed.push(sequence));
    }

    // expect an old sequence to stay while it is taken
    expect(computed).toEqual([8, 9, 1, 8, 9]);
});
