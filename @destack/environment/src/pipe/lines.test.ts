import { expect, test } from "@destack/test";
import { JsonLines } from "./lines.ts";

/** Yield a text's bytes in chunks cut at the given offsets. */
async function* chunks(text: string, cuts: readonly number[]): AsyncGenerator<Uint8Array> {
    const bytes = new TextEncoder().encode(text);
    let start = 0;
    for (const end of [...cuts, bytes.byteLength]) {
        yield bytes.subarray(start, end);
        start = end;
    }
}

test("read values across lines, chunks and split characters", async () => {
    // cut inside the first value, inside the two bytes of "é", and leave the last line open
    const text = '{"count":1}\n\n{"word":"café"}\n[2]';
    const cut = new TextEncoder().encode('{"count":1}\n\n{"word":"caf').byteLength + 1;
    const values = await Array.fromAsync(JsonLines.read(chunks(text, [3, cut])));

    expect(values).toEqual([{ count: 1 }, { word: "café" }, [2]]);
});
