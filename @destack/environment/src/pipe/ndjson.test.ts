import { expect, test } from "@destack/test";
import { NdjsonDecoderStream, NdjsonEncoderStream } from "./ndjson.ts";

/** Stream some values, then close. */
function streamOf<Value>(values: readonly Value[]): ReadableStream<Value> {
    return new ReadableStream({
        start(controller) {
            for (const value of values) {
                controller.enqueue(value);
            }
            controller.close();
        },
    });
}

/** Stream a text's bytes in chunks cut at the given offsets. */
function chunks(text: string, cuts: readonly number[]): ReadableStream<Uint8Array> {
    const bytes = new TextEncoder().encode(text);
    const ends = [...cuts, bytes.byteLength];

    return streamOf(ends.map((end, index) => bytes.subarray(ends[index - 1] ?? 0, end)));
}

test("decode values across lines, chunks and split characters", async () => {
    // cut inside the first value, inside the two bytes of "é", and leave the last line open
    const text = '{"count":1}\n\n{"word":"café"}\n[2]';
    const cut = new TextEncoder().encode('{"count":1}\n\n{"word":"caf').byteLength + 1;
    const decoded = chunks(text, [3, cut]).pipeThrough(new NdjsonDecoderStream());

    expect(await Array.fromAsync(decoded)).toEqual([{ count: 1 }, { word: "café" }, [2]]);
});

test("encode values as lines that decode to the same values", async () => {
    // encode values, then decode the bytes
    const values = [{ count: 1 }, { word: "café\nau lait" }, [2], null];
    const bytes = await new Response(
        streamOf(values).pipeThrough(new NdjsonEncoderStream()),
    ).text();
    const decoded = chunks(bytes, []).pipeThrough(new NdjsonDecoderStream());

    expect({ bytes, decoded: await Array.fromAsync(decoded) }).toEqual({
        bytes: '{"count":1}\n{"word":"café\\nau lait"}\n[2]\nnull\n',
        decoded: values,
    });
});
