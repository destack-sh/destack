import { schema, toJsonShape } from "@destack/schema";
import { PackageId } from "@destack/package";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { broadcastChannel } from "@destack/db/browser";
import { CHANNEL_FORMAT, ChannelEnvelope, ChannelFrame, ObjectChannel } from "./channel.ts";
import { Observable } from "../client/observable.ts";
import { ObjectSync } from "./remote.ts";

/** A send a node hears from a party, as the channel wraps it. */
const SentFrame = schema
    .object({
        frame: schema
            .object({
                kind: schema.literal("send"),
                id: schema.number(),
                send: schema.object({ verb: schema.string() }).loose(),
            })
            .loose(),
    })
    .loose();

test("digest the channel beside its format", async () => {
    // describe the envelope and every frame a tab and a device worker exchange
    const { crypto } = testSimulation().environment("test");
    const described = { envelope: toJsonShape(ChannelEnvelope), frame: toJsonShape(ChannelFrame) };

    // compare the digest beside the tag: a changed channel takes a raised number and a new digest
    expect(await CHANNEL_FORMAT.describe(described, crypto)).toEqual({
        format: "destack.object.channel/8",
        oldest: 8,
        digest: "547a9ee0c00fa95f1783da436c0fa434eea3aebcf5363419dcaedb5178c0fe18",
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
    for (const format of ["destack.object.channel/7", "destack.object.channel/9"]) {
        other.notify({ format, to: "tab", trace: {}, isTraced: false, frame: { kind: "probe" } });
    }

    // fail as outdated once, for the newer build alone
    const failure = [
        "CONFLICT",
        "BUILD_CONFLICT",
        "cannot read the channel: a later page runs format 'destack.object.channel/9'",
    ];
    expect({ described: await described, reported: reported.length }).toEqual({
        described: failure,
        reported: 1,
    });
});

test("send a replaced node's reads to the next node, and fail its writes", async () => {
    // join a tab's party to the device channel
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        "tab",
        environment,
    );
    const other = broadcastChannel("destack:notes", environment);
    onTestFinished(async () => {
        await other.close();
        await party.close();
    });
    const serve = (node: string) =>
        other.notify({
            format: CHANNEL_FORMAT.tag,
            to: "parties",
            trace: {},
            isTraced: false,
            frame: { kind: "serving", node, sync: ObjectSync.connecting },
        });

    // record the verbs the nodes hear, by send number
    const heard: (readonly [string, number])[] = [];
    other.listen({
        receive: (message) => {
            // record a send
            const sent = SentFrame.safeParse(message);
            if (sent.success) {
                heard.push([sent.data.frame.send.verb, sent.data.frame.id]);
            }
        },
    });

    // read and write at a node that never answers, then hear another node serve
    serve("node-1");
    const reading = new AbortController();
    const described = party.describe("inbox", reading.signal).catch(() => undefined);
    const reconnected = refusal(party.reconnect());
    for (let tick = 0; tick < 20 && heard.length < 2; tick += 1) {
        await environment.clock.sleep(0);
    }
    serve("node-2");

    // fail the write, which the next node must not run twice
    expect(await reconnected).toEqual([
        "SERVICE_UNAVAILABLE",
        "SERVER_UNAVAILABLE",
        "the channel's replica is unavailable: replaced",
    ]);

    // send the read again under its number
    for (let tick = 0; tick < 20 && heard.length < 3; tick += 1) {
        await environment.clock.sleep(0);
    }
    expect(heard).toEqual([
        ["reconnect", 0],
        ["describe", 1],
        ["describe", 1],
    ]);
    reading.abort();
    await described;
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
