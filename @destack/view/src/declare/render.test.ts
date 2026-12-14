import { WORKLOAD_FORMAT } from "@destack/object/workload";
import { toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { RenderRequest } from "./render.ts";

test("digest the render request beside the sandbox format", async () => {
    // compare the digest beside the tag: a changed request takes a raised sandbox number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await WORKLOAD_FORMAT.describe(toJsonShape(RenderRequest), crypto)).toEqual({
        format: "destack.object.workload/7",
        oldest: 7,
        digest: "1b1378f6707636ad180131838a769dc65648dce9226603ab4ffa7c85cb1f6c6b",
    });
});
