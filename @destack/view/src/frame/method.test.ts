import { toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { FRAME_FORMAT, FRAME_METHODS, FrameConnect, FrameMessage } from "./method.ts";

test("digest the frame protocol beside its format", async () => {
    // describe the opening message, the channel's messages and each method
    const { crypto } = testSimulation().environment("test");
    const methods = Object.entries(FRAME_METHODS).map(([name, method]) => ({
        name,
        from: method.from,
        parameters: toJsonShape(method.parameters),
        result: method.result === undefined ? null : toJsonShape(method.result),
    }));
    const described = {
        connect: toJsonShape(FrameConnect),
        message: toJsonShape(FrameMessage),
        methods,
    };

    // compare the digest beside the tag: a changed protocol takes a raised number and a new digest
    expect(await FRAME_FORMAT.describe(described, crypto)).toEqual({
        format: "destack.view.frame/7",
        oldest: 7,
        digest: "1d3cf3f1724165452023d9a6c872b60849c2980b4813b45880c88ff1993000bd",
    });
});
