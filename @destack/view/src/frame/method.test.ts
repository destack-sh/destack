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
        format: "destack.view.frame/5",
        oldest: 5,
        digest: "40147f041364dc5da13b03abd69956086c9da3903d6a4021a0272118f4e59820",
    });
});
