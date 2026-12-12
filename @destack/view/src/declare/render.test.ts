import { WORKLOAD_FORMAT } from "@destack/object/workload";
import { toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { RenderRequest } from "./render.ts";

test("digest the render request beside the sandbox format", async () => {
    // compare the digest beside the tag: a changed request takes a raised sandbox number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await WORKLOAD_FORMAT.describe(toJsonShape(RenderRequest), crypto)).toEqual({
        format: "destack.object.workload/4",
        oldest: 4,
        digest: "f7b7ff8af30f950ab81731054517fd076115cf492a94fc1c17f3db2edb3702dd",
    });
});
