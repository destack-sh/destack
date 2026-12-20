import { toJsonShape } from "@destack/schema";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { broadcastChannel } from "@destack/db/browser";
import { CHANNEL_FORMAT, ChannelEnvelope, ChannelFrame, ObjectChannel } from "./channel.ts";

test("digest the channel beside its format", async () => {
    // describe the envelope and every frame a tab and a device worker exchange
    const { crypto } = testSimulation().environment("test");
    const described = { envelope: toJsonShape(ChannelEnvelope), frame: toJsonShape(ChannelFrame) };

    // compare the digest beside the tag: a changed channel takes a raised number and a new digest
    expect(await CHANNEL_FORMAT.describe(described, crypto)).toEqual({
        format: "destack.object.channel/7",
        oldest: 7,
        digest: "9cf334d13f08f1cec961a82635c36784963f54c221c2f61668741b4eec202fe4",
    });
});

test("skip an older build's frames and refuse a newer build's", async () => {
    // join a tab's party to the device channel, collecting what it reports
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        "tab",
        environment,
    );
    onTestFinished(() => party.close());
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => report.mockRestore());

    // wait for the node, then hear an older build's leader and then a newer build's
    const described = refusal(party.describe("inbox"));
    const other = broadcastChannel("destack:notes", environment);
    onTestFinished(() => other.close());
    for (const format of ["destack.object.channel/6", "destack.object.channel/8"]) {
        other.notify({ format, to: "tab", trace: {}, isTraced: false, frame: { kind: "probe" } });
    }

    // fail as outdated once, for the newer build alone
    const failure = [
        "CONFLICT",
        "BUILD_CONFLICT",
        "cannot read the channel: a later page runs format 'destack.object.channel/8'",
    ];
    expect({ described: await described, reported: reported.length }).toEqual({
        described: failure,
        reported: 1,
    });
});
