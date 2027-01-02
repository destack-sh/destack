import { abortable } from "@destack/environment";
import { schema, toJsonShape } from "@destack/schema";
import { PackageId } from "@destack/package";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { broadcastChannel } from "@destack/db/channel";
import { CHANNEL_FORMAT, ChannelEnvelope, ChannelFrame, ObjectChannel } from "./channel.ts";
import { ObjectChannelServer } from "./server.ts";
import { Observable } from "../client/observable.ts";
import { ObjectConnectionState, ObjectSync } from "./remote.ts";
import { ObjectError } from "../error/error.ts";
import { defineObject, field, ObjectType } from "../index.ts";
import { labelledLane, titledLane } from "../test/lane.ts";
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
        format: "destack.object.channel/34",
        oldest: 34,
        digest: "ee60335b39d44b69f2f0e30d87f7b9342a198f2072dfa240f614af8d9aa92fae",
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
    const older = `destack.object.channel/${CHANNEL_FORMAT.oldest - 1}`;
    const newer = `destack.object.channel/${CHANNEL_FORMAT.current + 1}`;
    for (const format of [older, newer]) {
        other.notify({ format, to: "tab", trace: {}, isTraced: false, frame: { kind: "probe" } });
    }

    // fail as outdated once, for the newer build alone
    const failure = [
        "CONFLICT",
        "BUILD_CONFLICT",
        `cannot read the channel: a later page runs format '${newer}'`,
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
            frame: { kind: "serving", node, sync: ObjectSync.connecting, packages: [] },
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

test("describe later types to the next node", async () => {
    // join the party of a tab with the later lanes to the device channel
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
    const serve = (node: string, lane: ObjectType) =>
        other.notify({
            format: CHANNEL_FORMAT.tag,
            to: "parties",
            trace: {},
            isTraced: false,
            frame: {
                kind: "serving",
                node,
                sync: ObjectSync.connecting,
                packages: ObjectType.packages([lane]),
            },
        });

    // record the types each node hears
    const heard: string[][] = [];
    other.listen({
        receive: (message) => {
            const { data } = ChannelFrame.safeParse(SentFrame.safeParse(message).data?.frame);
            if (data?.kind === "send" && data.send.verb === "ready") {
                heard.push(data.send.types.map(({ name }) => name));
            }
        },
    });
    const wait = async (count: number) => {
        for (let tick = 0; tick < 20 && heard.length < count; tick += 1) {
            await environment.clock.sleep(0);
        }
    };

    // join a node with the later lanes, then one with the earlier ones
    party.ready("inbox", [labelledLane], labelledLane.package.id).catch(() => undefined);
    serve("node-1", labelledLane);
    await wait(1);
    serve("node-2", titledLane);
    await wait(2);

    expect(heard).toEqual([[], ["lane", "space"]]);
});

test("send a mutation to a serving node once", async () => {
    // join a tab's party to the device channel
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const party = new ObjectChannel(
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
            frame: { kind: "serving", node: "node-1", sync: ObjectSync.connecting, packages: [] },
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

    // read once the node serves, then change a note
    const hear = async (count: number) => {
        for (let tick = 0; tick < 20 && heard.length < count; tick += 1) {
            await environment.clock.sleep(0);
        }
    };
    serve();
    const described = party.describe("inbox").catch(() => undefined);
    await hear(1);
    party.mutate("inbox", note, "update", {}, undefined, "request-note");
    await hear(2);

    // tell the node's sync again, then read
    serve();
    const read = party.describe("inbox").catch(() => undefined);
    await hear(3);
    expect(heard).toEqual(["describe", "mutate", "describe"]);
    await party.close();
    await Promise.all([described, read]);
});

/** Join a tab's party to the device channel, beside a node the test speaks for. */
function openParty() {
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
    const notify = (to: string, frame: ChannelFrame) =>
        other.notify({ format: CHANNEL_FORMAT.tag, to, trace: {}, isTraced: false, frame });
    const serve = (
        node: string,
        connection: ObjectConnectionState = ObjectConnectionState.connecting,
    ) =>
        notify("parties", {
            kind: "serving",
            node,
            sync: { ...ObjectSync.connecting, connection },
            packages: [],
        });

    return { party, heard, notify, serve };
}

test("serve sends again once another node serves after a failure", async () => {
    // fail the party while its node serves
    const { party, heard, notify, serve } = openParty();
    serve("node-1");
    const described = refusal(party.describe("inbox"));
    await expect.poll(() => heard).toEqual(["describe"]);
    const broken = ObjectError.of(
        "DATABASE_UNAVAILABLE",
        "database 'notes' is unavailable: its worker broke",
    );
    party.fail(broken);
    const later = refusal(party.reconnect());
    const failed = [
        "SERVICE_UNAVAILABLE",
        "DATABASE_UNAVAILABLE",
        "database 'notes' is unavailable: its worker broke",
    ];
    expect([await described, await later]).toEqual([failed, failed]);

    // reconnect at the next node
    serve("node-2", ObjectConnectionState.online);
    await expect.poll(() => party.connection.value.status).toBe("online");
    const reconnected = party.reconnect();
    await expect.poll(() => heard).toEqual(["describe", "reconnect"]);
    notify("tab", { kind: "answer", to: "tab", id: 1, value: null });
    await expect(reconnected).resolves.toBeUndefined();
});

test("fail the readiness of a refused follow beside its value", async () => {
    // follow the permissions of two notes, giving one a value before every home answered
    const { party, heard, notify, serve } = openParty();
    serve("node-1");
    const reads = party.reads("inbox", new AbortController().signal);
    const follows = ["note-1", "note-2"].map((id) =>
        reads.permissions(note, note.policy.reference("inbox", id)),
    );
    const failures: unknown[][] = follows.map(() => []);
    follows.forEach((follow, index) =>
        follow.listen({
            next: () => undefined,
            error: (error) => failures[index]?.push(error),
            complete: () => undefined,
        }),
    );
    await expect.poll(() => heard.length).toBe(2);
    const position = { log: "device", epoch: "first", sequence: 0 };
    const decision = { permissions: ["write"], phase: "live" as const, manager: null };
    const change = { id: 0, position, value: decision, isComplete: false };
    notify("tab", { kind: "advance", to: "tab", changes: [change] });
    await expect.poll(() => follows[0]?.latest()).toBeDefined();

    // refuse the party, then serve it again
    const refused = ObjectError.of(
        "BUILD_CONFLICT",
        "cannot lead device 'notes': a later page runs build 'build-2'",
    );
    party.refuse(refused);
    serve("node-2");

    // expect both unready, the first with its value, and later sends refused
    const expected = [
        "CONFLICT",
        "BUILD_CONFLICT",
        "cannot lead device 'notes': a later page runs build 'build-2'",
    ];
    expect({
        ready: await Promise.all(follows.map((follow) => refusal(follow.ready))),
        failures,
        values: follows.map((follow) => follow.latest()?.value),
        later: await refusal(party.reconnect()),
    }).toEqual({
        ready: [expected, expected],
        failures: [[], [refused]],
        values: [decision, undefined],
        later: expected,
    });
});

test("resume a follow after a failure", async () => {
    // follow the permissions of two notes, one with a value
    const { party, heard, notify, serve } = openParty();
    serve("node-1", ObjectConnectionState.online);
    const reads = party.reads("inbox", new AbortController().signal);
    const [shown, waiting] = ["note-1", "note-2"].map((id) =>
        reads.permissions(note, note.policy.reference("inbox", id)),
    );
    const failures: unknown[] = [];
    for (const follow of [shown, waiting]) {
        follow?.listen({
            next: () => undefined,
            error: (error) => failures.push(error),
            complete: () => undefined,
        });
        follow?.ready.catch(() => undefined);
    }
    await expect.poll(() => heard.length).toBe(2);
    const advance = (permissions: string[], sequence: number) => {
        const position = { log: "device", epoch: "first", sequence };
        const value = { permissions, phase: "live" as const, manager: null };
        const change = { id: 0, position, value, isComplete: true };
        notify("tab", { kind: "advance", to: "tab", changes: [change] });
    };
    advance(["write"], 0);
    await expect.poll(() => shown?.latest()).toBeDefined();

    // fail the party: the value stays, and only the follow without one fails
    const broken = ObjectError.of(
        "DATABASE_UNAVAILABLE",
        "database 'notes' is unavailable: its worker broke",
    );
    party.fail(broken);
    await expect.poll(() => failures).toEqual([broken]);
    expect([shown?.latest()?.value, party.connection.value.status]).toEqual([
        { permissions: ["write"], phase: "live" as const, manager: null },
        "offline",
    ]);

    // send the follow to the next node, and take its value
    serve("node-2", ObjectConnectionState.online);
    await expect.poll(() => heard).toEqual(["permissions", "permissions", "permissions"]);
    advance(["read"], 1);
    await expect
        .poll(() => shown?.latest()?.value)
        .toEqual({ permissions: ["read"], phase: "live" as const, manager: null });
});

test("end the undo history once a later build serves", async () => {
    // follow the undo history of a scope to its first value
    const { party, heard, notify, serve } = openParty();
    serve("node-1");
    const { signal } = new AbortController();
    const histories = party.undoStack("inbox").watch(signal);
    const first = histories.next();
    await expect.poll(() => heard).toEqual(["history"]);
    const history = { canUndo: true, canRedo: false, groups: ["group-1"] };
    notify("tab", { kind: "value", to: "tab", id: 0, value: history });
    await expect(first).resolves.toEqual({ done: false, value: history });

    // refuse the party, then follow it again
    const next = histories.next();
    const refused = ObjectError.of(
        "BUILD_CONFLICT",
        "cannot lead device 'notes': a later page runs build 'build-2'",
    );
    party.refuse(refused);
    const later = party.undoStack("inbox").watch(signal).next();

    // expect the end of both without the refusal
    const end = { done: true, value: undefined };
    expect(await Promise.all([next, later])).toEqual([end, end]);
});

test("forget a failed upgrade with its party", async () => {
    // serve a node whose replicas do not open
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const watched: string[] = [];
    const server = new ObjectChannelServer(
        broadcastChannel("destack:notes", environment),
        {
            node: {
                $sync: new Observable(ObjectSync.connecting),
                $export: async () => {},
                $packages: [],
            },
            remote: new ObjectChannel(
                broadcastChannel("destack:remote", environment),
                "node",
                environment,
            ),
            replicas: async () => await Promise.reject(new Error("the node reads no replica")),
            ended: async (party, signal) => {
                watched.push(party);
                await abortable(Promise.withResolvers<void>().promise, signal);
            },
        },
        environment,
    );
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        "tab",
        environment,
    );
    onTestFinished(async () => {
        await party.close();
        await server.close();
    });

    // fail two scopes of one party
    await refusal(party.ready("inbox", [note], note.package.id));
    await refusal(party.ready("archive", [note], note.package.id));

    expect(watched).toEqual(["tab"]);
});

test("fail a send the node refuses", async () => {
    // serve a node to a tab's party, never reaching its replicas
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const server = new ObjectChannelServer(
        broadcastChannel("destack:notes", environment),
        {
            node: {
                $sync: new Observable(ObjectSync.connecting),
                $export: async () => {},
                $packages: [],
            },
            remote: new ObjectChannel(
                broadcastChannel("destack:remote", environment),
                "node",
                environment,
            ),
            replicas: async () => await Promise.reject(new Error("the node reads no replica")),
            ended: async () => await Promise.withResolvers<void>().promise,
        },
        environment,
    );
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        "tab",
        environment,
    );
    onTestFinished(async () => {
        await party.close();
        await server.close();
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

test("send queued declare once when a node starts serving", async () => {
    // queue a declare before any node serves
    const { party, heard, notify, serve } = openParty();
    const packageId = PackageId.parse("package-01996ab0-0000-7000-8000-00000000c0de");
    const declaring = party.declare("inbox", [{ packageId, type: "note" }], []);

    // start serving and answer the single declare
    serve("node-1");
    await expect.poll(() => heard).toEqual(["declare"]);
    notify("tab", { kind: "answer", to: "tab", id: 0, value: [] });
    await expect(declaring).resolves.toEqual([]);
    expect(heard).toEqual(["declare"]);
});
