import { toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { CHANNEL_FORMAT, ChannelEnvelope, ChannelFrame } from "./channel.ts";

test("digest the channel beside its format", async () => {
    // describe the envelope and every frame a tab and a device worker exchange
    const { crypto } = testSimulation().environment("test");
    const described = { envelope: toJsonShape(ChannelEnvelope), frame: toJsonShape(ChannelFrame) };

    // compare the digest beside the tag: a changed channel takes a raised number and a new digest
    expect(await CHANNEL_FORMAT.describe(described, crypto)).toEqual({
        format: "destack.object.channel/3",
        oldest: 3,
        digest: "e639145111d71243e7c9ac056f98768d1c4bbfcf90121b478694ca69a25969ad",
    });
});
