import { type JsonObject, schema, toJsonShape } from "@destack/schema";
import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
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

/** A send a node hears from a party. */
const SentFrame = schema
    .object({
        kind: schema.literal("send"),
        id: schema.number(),
        send: schema.object({ verb: schema.string() }).loose(),
    })
    .loose();

/** Read the sends of a message. */
function sends(received: unknown): schema.Infer<typeof SentFrame>[] {
    return ChannelEnvelope.parse(received).frames.flatMap(({ frame }) => {
        const sent = SentFrame.safeParse(frame);

        return sent.success ? [sent.data] : [];
    });
}

/** Write a message of one untraced frame. */
function message(
    to: string,
    frame: ChannelFrame,
    format: string = CHANNEL_FORMAT.tag,
): ChannelEnvelope {
    return { format, to, frames: [{ trace: {}, isTraced: false, frame }] };
}

test("digest the channel beside its format", async () => {
    // describe the envelope and every frame a tab and a device worker exchange
    const { crypto } = testSimulation().environment("test");
    const described = { envelope: toJsonShape(ChannelEnvelope), frame: toJsonShape(ChannelFrame) };

    // compare the digest beside the tag: a changed channel takes a raised number and a new digest
    expect(await CHANNEL_FORMAT.describe(described, crypto)).toEqual({
        format: "destack.object.channel/27",
        oldest: 27,
        digest: "b2910d991f82da08da77f6a1f0c0c42bf5199073c6a201f4bb609a9877172436",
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
        other.notify(message("tab", { kind: "probe" }, format));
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

test("fail a send the channel cannot clone alone", async () => {
    // join a tab's party to a node refusing each send by its verb
    const { party, other, notify, serve } = openParty();
    other.listen({
        receive: (received) => {
            for (const { id, send } of sends(received)) {
                const error = ObjectError.of(
                    "DATABASE_UNAVAILABLE",
                    `database 'notes' is unavailable: it heard '${send.verb}'`,
                );
                notify("tab", { kind: "fail", to: "tab", id, failure: Failure.of(error) });
            }
        },
    });
    serve("node-1");

    // change a note by a function between two reads
    const input: JsonObject = {};
    Reflect.set(input, "title", () => "Travel");
    const first = refusal(party.describe("inbox"));
    const written = refusal(
        Promise.resolve(party.mutate("inbox", note, "update", input, undefined)),
    );
    const second = refusal(party.describe("archive"));

    // expect both reads heard and the write failed
    const heard = [
        "SERVICE_UNAVAILABLE",
        "DATABASE_UNAVAILABLE",
        "database 'notes' is unavailable: it heard 'describe'",
    ];
    expect(await Promise.all([first, written, second])).toEqual([
        heard,
        ["INTERNAL_SERVER_ERROR", "INTERNAL_SERVER_ERROR", "The object can not be cloned."],
        heard,
    ]);
});

test("send frames to two addresses in their order", async () => {
    // speak for a node through a channel
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const node = ObjectChannel.propagate(
        broadcastChannel("destack:notes", environment),
        (to) => to === "node",
        (error) => globalThis.reportError(error),
        TelemetryScope.of(import.meta.destack.package, environment.telemetry),
        environment.telemetry,
    );
    const other = broadcastChannel("destack:notes", environment);
    onTestFinished(async () => {
        await Promise.all([node.close(), other.close()]);
    });
    const heard: [string, string[]][] = [];
    other.listen({
        receive: (received) => {
            const { to, frames } = ChannelEnvelope.parse(received);
            heard.push([to, frames.map(({ frame }) => ChannelFrame.parse(frame).kind)]);
        },
    });

    // answer a tab twice, tell every party the sync, then answer again
    node.notify({ kind: "value", to: "tab", id: 0, value: 1 });
    node.notify({ kind: "answer", to: "tab", id: 0, value: null });
    node.notify({ kind: "serving", node: "node-1", sync: ObjectSync.connecting });
    node.notify({ kind: "value", to: "tab", id: 1, value: 2 });
    for (let tick = 0; tick < 20 && heard.length < 3; tick += 1) {
        await environment.clock.sleep(0);
    }
    expect(heard).toEqual([
        ["tab", ["value", "answer"]],
        ["parties", ["serving"]],
        ["tab", ["value"]],
    ]);
});

test("send a microtask's frames in one message", async () => {
    // join a tab's party to a serving node, recording the sends of each message
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        "tab",
        environment,
    );
    const other = broadcastChannel("destack:notes", environment);
    onTestFinished(() => other.close());
    const heard: string[][] = [];
    other.listen({
        receive: (received) => {
            const verbs = sends(received).map(({ send }) => send.verb);
            if (verbs.length > 0) {
                heard.push(verbs);
            }
        },
    });
    other.notify(
        message("parties", { kind: "serving", node: "node-1", sync: ObjectSync.connecting }),
    );
    await environment.clock.sleep(0);

    // describe three scopes at once
    const scopes = ["inbox", "archive", "trash"];
    const described = scopes.map((scope) => party.describe(scope).catch(() => undefined));
    for (let tick = 0; tick < 20 && heard.flat().length < 3; tick += 1) {
        await environment.clock.sleep(0);
    }
    expect(heard).toEqual([["describe", "describe", "describe"]]);
    await party.close();
    await Promise.all(described);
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
        other.notify(message("parties", { kind: "serving", node, sync: ObjectSync.connecting }));

    // record the verbs the nodes hear, by send number
    const heard: (readonly [string, number])[] = [];
    other.listen({
        receive: (received) => {
            heard.push(...sends(received).map(({ id, send }) => [send.verb, id] as const));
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
        other.notify(
            message("parties", { kind: "serving", node: "node-1", sync: ObjectSync.connecting }),
        );

    // record the verbs the node hears
    const heard: string[] = [];
    other.listen({
        receive: (received) => {
            heard.push(...sends(received).map(({ send }) => send.verb));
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
        receive: (received) => {
            heard.push(...sends(received).map(({ send }) => send.verb));
        },
    });
    const notify = (to: string, frame: ChannelFrame) => other.notify(message(to, frame));
    const serve = (
        node: string,
        connection: ObjectConnectionState = ObjectConnectionState.connecting,
    ) =>
        notify("parties", {
            kind: "serving",
            node,
            sync: { ...ObjectSync.connecting, connection },
        });

    return { party, other, heard, notify, serve };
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
    // follow two checks, giving one a value before every home answered
    const { party, heard, notify, serve } = openParty();
    serve("node-1");
    const reads = party.reads("inbox", new AbortController().signal);
    const follows = ["note-1", "note-2"].map((id) =>
        reads.check(note, { ...note.policy.reference("inbox", id), permission: "write" }),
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
    const change = { id: 0, position, value: true, isComplete: false };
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
        values: [true, undefined],
        later: expected,
    });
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

test("fail a send the node refuses", async () => {
    // serve a node to a tab's party, never reaching its replicas
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const server = new ObjectChannelServer(
        broadcastChannel("destack:notes", environment),
        {
            node: { $sync: new Observable(ObjectSync.connecting), $export: async () => {} },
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
