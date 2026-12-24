import { schema, toJsonShape } from "@destack/schema";
import { PackageId } from "@destack/package";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { broadcastChannel } from "@destack/db/channel";
import { TelemetryScope } from "@destack/telemetry";
import {
    CHANNEL_FORMAT,
    ChannelEnvelope,
    ChannelFrame,
    ObjectChannel,
    PartyFollows,
} from "./channel.ts";
import { Observable } from "../client/observable.ts";
import { ObjectSync } from "./remote.ts";
import { defineObject, field } from "../index.ts";
import { space } from "../test/space.ts";
import { argument, plural, t } from "@destack/locale";

/** A note in an inbox. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { title: field.string() },
        access: { permissions: ["write"] },
    },
    (method) => ({ update: method.update() }),
);

/** A person's cursor in an inbox. */
const cursor = defineObject(
    {
        name: "cursor",
        plural: "cursors",
        title: t`${plural(argument("count"), { one: "cursor", other: "cursors" })}`,
        scope: space,
        storage: "ephemeral",
        fields: { position: field.number() },
        access: { permissions: ["write"] },
    },
    (method) => ({ update: method.update() }),
);

/** A send a node hears from a party. */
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
        format: "destack.object.channel/18",
        oldest: 18,
        digest: "9cfb04a721208aaf230e96898210e872dbe9916670dd68b2b9a05e056e6185dd",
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
    for (const format of ["destack.object.channel/17", "destack.object.channel/19"]) {
        other.notify({ format, to: "tab", trace: {}, isTraced: false, frame: { kind: "probe" } });
    }

    // fail as outdated once, for the newer build alone
    const failure = [
        "CONFLICT",
        "BUILD_CONFLICT",
        "cannot read the channel: a later page runs format 'destack.object.channel/19'",
    ];
    expect({ described: await described, reported: reported.length }).toEqual({
        described: failure,
        reported: 1,
    });
});

test("resend reads and fail writes after a node change", async () => {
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

    // read and write, then change the node
    serve("node-1");
    const reading = new AbortController();
    const described = party.describe("inbox", reading.signal).catch(() => undefined);
    const reconnected = refusal(party.reconnect());
    for (let tick = 0; tick < 20 && heard.length < 2; tick += 1) {
        await environment.clock.sleep(0);
    }
    serve("node-2");

    // expect the write failed
    expect(await reconnected).toEqual([
        "SERVICE_UNAVAILABLE",
        "SERVER_UNAVAILABLE",
        "the channel's replica is unavailable: replaced",
    ]);

    // expect the read sent again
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

test("send a later party's mutation to a serving node once", async () => {
    // join a tab's party to the device channel
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const base = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        "tab",
        environment,
    );
    const other = broadcastChannel("destack:notes", environment);
    onTestFinished(() => other.close());
    const serve = () =>
        other.notify({
            format: CHANNEL_FORMAT.tag,
            to: "parties",
            trace: {},
            isTraced: false,
            frame: { kind: "serving", node: "node-1", sync: ObjectSync.connecting },
        });

    // record the verbs the node hears
    const heard: string[] = [];
    other.listen({
        receive: (message) => {
            const sent = SentFrame.safeParse(message);
            if (sent.success) {
                heard.push(sent.data.frame.send.verb);
            }
        },
    });

    // read once the node serves, then change a note as a later party
    const hear = async (count: number) => {
        for (let tick = 0; tick < 20 && heard.length < count; tick += 1) {
            await environment.clock.sleep(0);
        }
    };
    serve();
    const described = base.describe("inbox").catch(() => undefined);
    await hear(1);
    const party = base.at();
    party.mutate("inbox", note, "update", {}, "request-note");
    await hear(2);

    // tell the node's sync again, then read as the later party
    serve();
    const read = party.describe("inbox").catch(() => undefined);
    await hear(3);
    expect(heard).toEqual(["describe", "mutate", "describe"]);
    await party.close();
    await base.close();
    await Promise.all([described, read]);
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
        async () => await Promise.withResolvers<void>().promise,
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
    const declared = refusal(party.declare("inbox", [reference], []));

    // fail the declare with the node's refusal instead of waiting
    expect(await declared).toEqual([
        "BAD_REQUEST",
        "FRAME_INVALID",
        'frame is invalid: ✖ Unrecognized keys: "scope", "id"\n  → at send.types[0]',
    ]);
});

test("tell undo listeners of stored changes only", async () => {
    // open a party whose node never serves
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        "tab",
        environment,
    );
    onTestFinished(() => party.close());
    const told: string[] = [];
    party.undoStack("inbox").listen((mutation) => told.push(mutation));

    // change a note and a cursor
    party.mutate("inbox", note, "update", {}, "request-note");
    party.mutate("inbox", cursor, "update", {}, "request-cursor");
    expect(told).toEqual(["request-note"]);
});

test("send the changes of a commit together, and those of a follow in order", async () => {
    // follow two reads for a tab, recording the changes of each frame
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const frames: (readonly (readonly [number, unknown])[])[] = [];
    const channel = {
        notify: (frame: ChannelFrame) => {
            if (frame.kind === "advance") {
                frames.push(frame.changes.map(({ id, value }) => [id, value]));
            }
        },
    };
    const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const party = new PartyFollows(channel, "tab", environment, scope);
    const beats: number[] = [];
    const replica = {
        $beat: async ({ sequence }: { readonly sequence: number }) => {
            beats.push(sequence);
        },
    };
    party.add(1, { replica, isAwaited: true, attributes: {} });
    party.add(2, { replica, isAwaited: true, attributes: {} });
    const send = (id: number, sequence: number, value: string, isComplete = true) =>
        party.send({ id, position: { log: "log", epoch: "epoch", sequence }, value, isComplete });

    // send the first whole values at once, then a commit both change
    send(1, 1, "first");
    send(2, 1, "other first");
    send(1, 2, "second");
    send(2, 2, "other second");

    // send an incomplete value and a whole one while the other follow stays behind
    send(1, 3, "third", false);
    send(1, 4, "fourth");

    // send a change at once while a follow of another replica stays behind
    party.add(3, { replica: { $beat: async () => {} }, isAwaited: true, attributes: {} });
    send(3, 4, "elsewhere");
    send(3, 5, "elsewhere again");

    // send a change alone once the other follow took too long
    send(1, 5, "fifth");
    await simulation.sleep(33);

    // send a commit three follows change
    party.add(4, { replica, isAwaited: true, attributes: {} });
    send(4, 5, "third first");
    send(1, 6, "sixth");
    send(4, 6, "third sixth");
    send(2, 6, "other sixth");
    expect(frames).toEqual([
        [[1, "first"]],
        [[2, "other first"]],
        [
            [1, "second"],
            [2, "other second"],
        ],
        [
            [1, "third"],
            [1, "fourth"],
        ],
        [[3, "elsewhere"]],
        [[3, "elsewhere again"]],
        [[1, "fifth"]],
        [[4, "third first"]],
        [
            [1, "sixth"],
            [4, "third sixth"],
            [2, "other sixth"],
        ],
    ]);

    // expect one beat for each position a follow is late for
    expect(beats).toEqual([2, 3, 5, 6]);
});
