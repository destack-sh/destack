import { toJsonShape } from "@destack/schema";
import { PackageId } from "@destack/package";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { broadcastChannel } from "@destack/db/browser";
import { CHANNEL_FORMAT, ChannelEnvelope, ChannelFrame, ObjectChannel } from "./channel.ts";
import { Observable } from "../client/observable.ts";
import { ObjectSync } from "./remote.ts";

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

test("fail a send the node refuses", async () => {
    // serve a node to a tab's party, never reaching its replicas
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const stop = ObjectChannel.serve(
        broadcastChannel("destack:notes", environment),
        { $sync: new Observable(ObjectSync.connecting), $export: async () => {} },
        new ObjectChannel(broadcastChannel("destack:remote", environment), "node", environment),
        environment,
        async () => await Promise.reject(new Error("the node reads no replica")),
    );
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        "tab",
        environment,
    );
    onTestFinished(async () => {
        await party.close();
        await stop();
    });

    // declare an object's reference as its type, which the node's schema refuses
    const packageId = PackageId.parse("package-01996ab0-0000-7000-8000-00000000c0de");
    const reference = { packageId, type: "note", scope: "inbox", id: "note-1" };
    const declared = refusal(party.declare("inbox", [reference]));

    // fail the declare with the node's refusal instead of waiting
    expect(await declared).toEqual([
        "BAD_REQUEST",
        "FRAME_INVALID",
        'frame is invalid: ✖ Unrecognized keys: "scope", "id"\n  → at send.types[0]',
    ]);
});
