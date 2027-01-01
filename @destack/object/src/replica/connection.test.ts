import { Caller, principal } from "@destack/access";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import {
    type ClientSocket,
    MemoryWebSocket,
    NetworkError,
    OUTAGE_RETRY,
    OUTAGE_WAIT,
    REFUSAL_PROTOCOL,
    TaskGroup,
    WebSocketClosure,
} from "@destack/environment";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import {
    type Mutation,
    type MutationOutcome,
    type Page,
    RequestId,
    type Subscription,
} from "@destack/sync";
import { type JsonValue, present, schema, type UuidEnvironment } from "@destack/schema";
import { Failure } from "@destack/error";
import { TestDatabase } from "@destack/db/test";
import { DeviceReplica } from "../device/index.ts";
import { expect, onTestFinished, refusal, type Refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import {
    CONNECTION_SCOPE_PARAMETER,
    ObjectConnection,
    ObjectStoreDescription,
} from "../client/index.ts";
import { ObjectDescription } from "../object/description.ts";
import { objectStoreProcedures, ObjectTypeEntry } from "./replica.ts";
import { STORE_FORMAT, CONNECTION_PING, CONNECTION_PONG } from "./connection.ts";
import { ObjectConnectionState, type Signer } from "./remote.ts";
import { describeProcedures } from "../inspect/procedure.ts";
import { CallError } from "../error/call.ts";
import { ObjectError } from "../error/error.ts";
import { STARTING_RETRY_MILLISECONDS } from "../server/health.ts";
import { SocketHost } from "../workload/socket.ts";
import { TEST_CONNECTION_URL } from "../test/caller.ts";
import { note, notebook, reader } from "../test/note.ts";
import { serveNotes, spaceId } from "../../tests/fixture/device.ts";
import { worldTelemetry } from "../test/world.ts";
import { tapSocket } from "../../tests/fixture/socket.ts";
import { users } from "../../tests/fixture/user.ts";

/** A space outside the notes' space, which a socket confined to the notes' space refuses. */
const OTHER_SPACE_ID = schema
    .identifier("space")
    .parse("space-01996ab0-0000-7000-8000-00000000b00f");

/** A person scope outside the notes' chain. */
const PERSON_ID = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-00000000a11c");

/** More follows than a browser opens HTTP/1.1 connections to one origin, which is six. */
const FOLLOWS = 8;

/** Connect alice to the served notes, recording each socket the connection opens. */
async function connect() {
    const served = await serveNotes({ node: "device" });
    const opened: ClientSocket[] = [];
    const sockets: MemoryWebSocket[] = [];
    const network = served.network(users.alice);
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: served.authorize(users.alice),
        network: {
            ...network,
            websocket: (url, protocols) => {
                const opening = network.websocket(url, protocols);
                const socket = tapSocket(opening, (frame) => frame);
                sockets.push(opening);
                opened.push(socket);

                return socket;
            },
        },
        environment: served.environment,
    });

    // close a socket from the server's end, as the host's server end does
    const close = (index: number, code: number, reason: string) =>
        present(sockets[index], "an opened socket").closed(code, reason);

    // stop reading a socket, as over a network that passes nothing on, not even a close
    const stall = (index: number) => present(sockets[index], "an opened socket").pause();

    return { served, connection, opened, close, stall };
}

/** Wait until a connection has a status. */
function untilStatus(connection: ObjectConnection, status: ObjectConnectionState["status"]) {
    return connection.connection.until(
        (state) => state.status === status,
        new AbortController().signal,
    );
}

/** Connect alice where the first opening is silent at a step, for good or for a time. */
async function openSilent(step: "address" | "credential" | "socket", milliseconds?: number) {
    // leave the first opening without an answer at the step
    const served = await serveNotes({ node: "device" });
    const { simulation, clock, environment } = served;
    let isSilent = true;
    const answer = async (at: typeof step) => {
        if (at === step && isSilent) {
            isSilent = false;
            await (milliseconds === undefined
                ? new Promise<void>(() => {})
                : clock.sleep(milliseconds));
        }
    };

    // connect through the three steps, counting the sockets
    const network = served.network(users.alice);
    const authorize = served.authorize(users.alice);
    const opened: ClientSocket[] = [];
    const connection = ObjectConnection.open({
        scope: spaceId,
        locate: async () => {
            await answer("address");

            return TEST_CONNECTION_URL;
        },
        authorize: async (request) => {
            await answer("credential");

            return await authorize(request);
        },
        network: {
            ...network,
            websocket: (url, protocols) => {
                const isUnanswered = step === "socket" && opened.length === 0;
                const socket = isUnanswered
                    ? new MemoryWebSocket(
                          url,
                          () => {},
                          () => {},
                      )
                    : network.websocket(url, protocols);
                opened.push(socket);

                return socket;
            },
        },
        environment,
    });

    // record each status with its time
    const openedAt = clock.now();
    const states: (readonly [string, number])[] = [];
    connection.connection.listen(({ status }) => states.push([status, clock.now() - openedAt]));

    return { connection, simulation, clock, opened, states };
}

/** Follow alice's access rows of the space under a name, from a snapshot. */
function access(name: string): Subscription {
    return {
        name,
        publication: "access",
        scope: spaceId,
        target: spaceId,
        parameters: {},
        revision: FOLLOWER_REVISION,
    };
}

/** Read a follow's pages up to its first complete one. */
async function complete(pages: AsyncIterable<Page>): Promise<Page> {
    for await (const page of pages) {
        if (page.complete) {
            return page;
        }
    }
    throw new TypeError("the follow ended before a complete page");
}

/** Close a follow's socket with a code, reading the failure the follow ends with. */
async function lose(
    code: number,
    reason: string,
): Promise<readonly [string, number | undefined, string]> {
    // follow, then close the socket under the follow
    const { connection, close } = await connect();
    const stopping = new AbortController();
    const stream = connection.stream(access("lost"), stopping.signal);
    const pages = stream[Symbol.asyncIterator]();
    await pages.next();
    close(0, code, reason);

    // read the follow's failure, then stop
    const lost = await complete({ [Symbol.asyncIterator]: () => pages }).then(
        () => {
            throw new Error("the follow ended without its loss");
        },
        (error: unknown) => Failure.of(error),
    );
    stopping.abort();

    return [lost.code, lost.retryAfter, lost.message] as const;
}

test("multiplex follows over one socket", async () => {
    const { connection, opened } = await connect();
    const stopping = new AbortController();

    // follow eight subscriptions at once while calling the store
    const follows = Array.from({ length: FOLLOWS }, (_, index) =>
        complete(connection.stream(access(`access-${index}`), stopping.signal)),
    );
    const watermark = await connection.store.watermark({ scope: spaceId, homes: [] });
    const pages = await Promise.all(follows);
    stopping.abort();

    // expect a snapshot for each follow and the space's watermark, all over the one socket
    expect({
        sockets: opened.length,
        snapshots: pages.map((page) => page.reset),
        log: watermark.log,
    }).toEqual({
        sockets: 1,
        snapshots: Array(FOLLOWS).fill(true),
        log: pages[0]?.position.log,
    });
});

test("answer a call below its client span", async () => {
    // call the store's watermark over the socket
    const { served, connection } = await connect();
    await connection.store.watermark({ scope: spaceId, homes: [] });

    // read the call's spans, each below its parent
    const { spans } = served.simulation.telemetry;
    const calls = spans.filter((span) => span.name === "store/watermark");
    const names = new Map(calls.map((span) => [span.spanContext().spanId, span.name]));
    const tree = calls
        .map((span) => `${names.get(span.parentSpanContext?.spanId ?? "") ?? ""} > ${span.name}`)
        .toSorted();

    // expect the client's span, and the server's answer below it
    expect(tree).toEqual([" > store/watermark", "store/watermark > store/watermark"]);
});

test("stop one follow", async () => {
    const { connection, opened } = await connect();
    const stopped = new AbortController();
    const running = new AbortController();

    // follow two subscriptions, then stop the first
    await complete(connection.stream(access("stopped"), stopped.signal));
    const kept = connection.stream(access("running"), running.signal);
    stopped.abort();

    // read the other one and call the store afterwards
    const page = await complete(kept);
    const watermark = await connection.store.watermark({ scope: spaceId, homes: [] });
    running.abort();

    expect({ sockets: opened.length, reset: page.reset, log: watermark.log }).toEqual({
        sockets: 1,
        reset: true,
        log: page.position.log,
    });
});

test("fail follows of a dropped socket", async () => {
    const { served, connection, opened, close } = await connect();
    const stopping = new AbortController();

    // follow, then drop the socket under the follow from the server's end
    const pages = connection.stream(access("dropped"), stopping.signal)[Symbol.asyncIterator]();
    const first = await pages.next();
    close(0, WebSocketClosure.internalError, "upstream lost");
    const dropped = await refusal(complete({ [Symbol.asyncIterator]: () => pages }));

    // call again over a new socket once the wait ran
    await served.simulation.sleep(OUTAGE_RETRY.maximumInterval);
    const watermark = await connection.store.watermark({ scope: spaceId, homes: [] });
    stopping.abort();

    expect({ dropped, sockets: opened.length, log: watermark.log }).toEqual({
        dropped: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            `connection is unavailable: the socket to '${TEST_CONNECTION_URL}' closed with '1011': 'upstream lost'`,
        ],
        sockets: 2,
        log: first.done === true ? undefined : first.value.position.log,
    });
});

test("lose a socket at an unanswered probe", async () => {
    // follow over a socket
    const { served, connection, stall } = await connect();
    const stopping = new AbortController();
    const pages = connection.stream(access("stalled"), stopping.signal)[Symbol.asyncIterator]();
    await pages.next();

    // stall the network for two probes
    stall(0);
    const lost = refusal(complete({ [Symbol.asyncIterator]: () => pages }));
    await served.simulation.sleep(20_000);
    const state = connection.connection.value.status;
    stopping.abort();

    expect({ lost: await lost, state }).toEqual({
        lost: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            `connection is unavailable: the socket to '${TEST_CONNECTION_URL}' closed with '1006': 'liveness probe unanswered'`,
        ],
        state: "connecting",
    });
});

test("go offline as the network goes down", async () => {
    // disconnect a device from the network, then connect it again
    const { served, connection, opened } = await connect();
    const { network } = served.simulation;
    await connection.store.watermark({ scope: spaceId, homes: [] });
    network.isolate("device");
    await served.simulation.wait(untilStatus(connection, "offline"));
    const failed = await refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    network.rejoin("device");
    await served.simulation.sleep(1);
    await connection.store.watermark({ scope: spaceId, homes: [] });

    expect({ failed, state: connection.connection.value.status, sockets: opened.length }).toEqual({
        failed: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            `connection is unavailable: the socket to '${TEST_CONNECTION_URL}' closed with '1006': 'the network is down'`,
        ],
        state: "online",
        sockets: 2,
    });
});

test("push once after a sleep", async () => {
    // stall a socket, then sleep an hour
    const { served, connection, opened, stall } = await connect();
    const { simulation, clock } = served;
    await connection.store.watermark({ scope: spaceId, homes: [] });
    stall(0);
    await simulation.jump(clock.now() + 3_600_000);

    // push at once, over the socket that replaces the dead one
    const wokenAt = clock.now();
    const mutation = longMutation(spaceId, "woken", 1, served.environment);
    const pushed = await simulation.wait(
        connection.store.push({ scope: spaceId, mutations: [mutation], isQueued: false }),
    );
    const waited = clock.now() - wokenAt;
    const rows = await served.database.select({ title: note.table.title }).from(note.table);

    expect({
        waited,
        pushed: pushed.outcomes.map(({ id }) => id),
        rows,
        sockets: opened.length,
    }).toEqual({
        waited: 3000,
        pushed: [mutation.id],
        rows: [{ title: "woken" }],
        sockets: 2,
    });
});

test.each(["address", "credential", "socket"] as const)("give up a silent %s", async (step) => {
    // call through a silent opening, then again after its wait
    const { connection, simulation, clock, opened, states } = await openSilent(step);
    const calledAt = clock.now();
    const failed = await simulation.wait(
        refusal(connection.store.watermark({ scope: spaceId, homes: [] })),
    );
    const waited = clock.now() - calledAt;
    await simulation.sleep(OUTAGE_RETRY.maximumInterval);
    await connection.store.watermark({ scope: spaceId, homes: [] });

    // expect offline after ten seconds, and the attempt over after a minute
    expect({
        failed,
        waited,
        states,
        sockets: opened.length,
    }).toEqual({
        failed: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            "connection is unavailable: the store does not answer",
        ],
        waited: 60_000,
        states: [
            ["offline", 10_000],
            ["online", 60_000 + OUTAGE_RETRY.maximumInterval],
        ],
        sockets: step === "socket" ? 2 : 1,
    });
});

test("open after fifteen seconds", async () => {
    // answer the first credential exchange late
    const { connection, simulation, opened, states } = await openSilent("credential", 15_000);
    await simulation.wait(connection.store.watermark({ scope: spaceId, homes: [] }));

    expect({ states, sockets: opened.length }).toEqual({
        states: [
            ["offline", 10_000],
            ["online", 15_000],
        ],
        sockets: 1,
    });
});

test("go offline during an opening", async () => {
    // disconnect the network during a silent opening
    const { connection, simulation, states } = await openSilent("socket");
    const called = refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    await simulation.sleep(1000);
    simulation.network.isolate("device");
    const failed = await simulation.wait(called);

    expect({ failed, states }).toEqual({
        failed: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            "connection is unavailable: the network is down",
        ],
        states: [["offline", 1000]],
    });
});

test("open anew as the network returns", async () => {
    // begin a silent opening without a network, which returns five seconds later
    const { connection, simulation, opened, states } = await openSilent("socket");
    simulation.network.isolate("device");
    const called = refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    await simulation.sleep(5000);
    simulation.network.rejoin("device");
    const failed = await simulation.wait(called);

    // call again at once
    await simulation.wait(connection.store.watermark({ scope: spaceId, homes: [] }));
    expect({ failed, states, sockets: opened.length }).toEqual({
        failed: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            "connection is unavailable: closed as 'the network returned'",
        ],
        states: [["online", 5000]],
        sockets: 2,
    });
});

test("fail a call at each step of its close", async () => {
    // close each socket a step later under its call, until the answer comes first
    const { served, connection, close } = await connect();
    const watermark = () => connection.store.watermark({ scope: spaceId, homes: [] });
    const failures: Refusal[] = [];
    while (failures.at(-1) !== "done") {
        // let the socket stay open, as an earlier loss else delays the next
        await watermark();
        await served.simulation.sleep(OUTAGE_RETRY.maximumInterval);

        // close it during a call
        const failed = refusal(watermark());
        for (let step = 0; step < failures.length; step++) {
            await Promise.resolve();
        }
        close(failures.length, WebSocketClosure.goingAway, "the server stopped");
        failures.push(await failed);
    }

    const lost = [
        "SERVICE_UNAVAILABLE",
        "CONNECTION_UNAVAILABLE",
        `connection is unavailable: the socket to '${TEST_CONNECTION_URL}' closed with '1001': 'the server stopped'`,
    ];
    const steps = failures.slice(0, -1);
    expect(steps).toEqual(steps.map(() => lost));
});

test("resume follows at once after a planned close", async () => {
    // state no wait for each planned close
    expect([
        await lose(WebSocketClosure.normal, "the space stopped"),
        await lose(WebSocketClosure.goingAway, "the server stopped"),
        await lose(WebSocketClosure.restart, "the instance stopped: open anew"),
    ]).toEqual([
        [
            "SERVICE_UNAVAILABLE",
            0,
            `connection is unavailable: the socket to '${TEST_CONNECTION_URL}' closed with '1000': 'the space stopped'`,
        ],
        [
            "SERVICE_UNAVAILABLE",
            0,
            `connection is unavailable: the socket to '${TEST_CONNECTION_URL}' closed with '1001': 'the server stopped'`,
        ],
        [
            "SERVICE_UNAVAILABLE",
            0,
            `connection is unavailable: the socket to '${TEST_CONNECTION_URL}' closed with '1012': 'the instance stopped: open anew'`,
        ],
    ]);
});

test("drop an opening on reconnect", async () => {
    // pause the first credential exchange
    const served = await serveNotes();
    const authorize = served.authorize(users.alice);
    const exchange = Promise.withResolvers<void>();
    const states: string[] = [];
    let exchanges = 0;
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: async (request) => {
            exchanges += 1;
            if (exchanges === 1) {
                await exchange.promise;
            }

            return await authorize(request);
        },
        network: served.network(users.alice),
        environment: served.environment,
    });
    connection.connection.listen(({ status }) => states.push(status));

    // reconnect, then fail the first exchange
    const dropped = refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    await served.simulation.until(() => exchanges === 1);
    await connection.reconnect();
    exchange.reject(new TypeError("network connection lost"));
    await dropped;

    // expect the next call to open without a wait
    const calledAt = served.clock.now();
    await connection.store.watermark({ scope: spaceId, homes: [] });
    const waited = served.clock.now() - calledAt;
    connection.close("the test finished");
    expect({ waited, states }).toEqual({ waited: 0, states: ["online"] });
});

test("reopen after a failed open", async () => {
    // connect alice through a credential exchange that loses its connection once, as a restarting issuer does
    const served = await serveNotes();
    const authorize = served.authorize(users.alice);
    const network = served.network(users.alice);
    const opened: ClientSocket[] = [];
    let isLost = true;
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: async (request) => {
            if (isLost) {
                isLost = false;
                throw new TypeError("network connection lost");
            }

            return await authorize(request);
        },
        network: {
            ...network,
            websocket: (url, protocols) => {
                const socket = network.websocket(url, protocols);
                opened.push(socket);

                return socket;
            },
        },
        environment: served.environment,
    });

    // fail the first call as a lost connection before any socket, then answer the next over the one socket it opens
    const lost = await refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    await served.simulation.sleep(OUTAGE_RETRY.maximumInterval);
    await connection.store.watermark({ scope: spaceId, homes: [] });
    connection.close("the test finished");

    expect({ lost, sockets: opened.length }).toEqual({
        lost: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            `connection is unavailable: the credential for '${TEST_CONNECTION_URL}' did not arrive: network connection lost`,
        ],
        sockets: 1,
    });
});

test("refuse a socket once closed, even mid-opening", async () => {
    // hold the credential exchange until released
    const served = await serveNotes();
    const authorize = served.authorize(users.alice);
    const network = served.network(users.alice);
    const opened: ClientSocket[] = [];
    const released = Promise.withResolvers<void>();
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: async (request) => {
            await released.promise;

            return await authorize(request);
        },
        network: {
            ...network,
            websocket: (url, protocols) => {
                const socket = network.websocket(url, protocols);
                opened.push(socket);

                return socket;
            },
        },
        environment: served.environment,
    });

    // call, close while the exchange waits, then release it and call again
    const during = refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    connection.close("the test finished");
    released.resolve();
    const after = await refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    const closed = [
        "SERVICE_UNAVAILABLE",
        "CONNECTION_UNAVAILABLE",
        "connection is unavailable: closed as 'the test finished'",
    ];

    expect({ during: await during, after, sockets: opened.length }).toEqual({
        during: closed,
        after: closed,
        sockets: 0,
    });
});

test("keep the wait a failed credential exchange states", async () => {
    // connect alice through a credential exchange that answers a starting server once
    const served = await serveNotes();
    const authorize = served.authorize(users.alice);
    let isStarting = true;
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: async (request) => {
            if (isStarting) {
                isStarting = false;
                throw ObjectError.of(
                    "SERVER_UNAVAILABLE",
                    "server is unavailable: it is starting",
                    {
                        retryAfter: STARTING_RETRY_MILLISECONDS,
                    },
                );
            }

            return await authorize(request);
        },
        network: served.network(users.alice),
        environment: served.environment,
    });

    // fail the first call with the exchange's wait, then answer the next
    const failed = await connection.store.watermark({ scope: spaceId, homes: [] }).then(
        () => undefined,
        (error: unknown) => Failure.of(error),
    );
    await served.simulation.sleep(OUTAGE_RETRY.maximumInterval);
    await connection.store.watermark({ scope: spaceId, homes: [] });
    connection.close("the test finished");

    // expect the connection's failure to state the server's wait, which logs it as a change
    expect({
        reason: failed?.reason,
        retryAfter: failed === undefined ? undefined : failed.retryAfter,
    }).toEqual({ reason: "CONNECTION_UNAVAILABLE", retryAfter: STARTING_RETRY_MILLISECONDS });
});

test("refuse the connection after a revoked session", async () => {
    // connect alice with an revocable credential
    const served = await serveNotes();
    const authorize = served.authorize(users.alice);
    const revoked = new CallError("UNAUTHORIZED", {
        reason: "SESSION_UNAUTHENTICATED",
        domain: "@destack/account",
        message: "authentication required: the person's session revoked",
    });
    let isSignedIn = true;
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: async (request) => {
            if (!isSignedIn) {
                throw revoked;
            }

            return await authorize(request);
        },
        network: served.network(users.alice),
        environment: served.environment,
    });

    // call before and after the revocation
    const stopping = new AbortController();
    const pages = connection.stream(access("revoked"), stopping.signal)[Symbol.asyncIterator]();
    await pages.next();
    await connection.store.watermark({ scope: spaceId, homes: [] });
    isSignedIn = false;
    const failed = await refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    const followed = await refusal(complete({ [Symbol.asyncIterator]: () => pages }));
    const state = connection.connection.value;
    stopping.abort();
    connection.close("the test finished");

    // expect the refusal in both
    expect({
        failed,
        followed,
        state: state.status,
        refusal: Failure.of(ObjectConnectionState.refusal(state)).reason,
    }).toEqual({
        failed: ["UNAUTHORIZED", "SESSION_UNAUTHENTICATED", revoked.message],
        followed: ["UNAUTHORIZED", "SESSION_UNAUTHENTICATED", revoked.message],
        state: "offline",
        refusal: "SESSION_UNAUTHENTICATED",
    });
});

test("report a lasting loss once", async () => {
    // connect alice through a credential exchange that never answers
    const served = await serveNotes();
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: async () => {
            throw ObjectError.of("SERVER_UNAVAILABLE", "server is unavailable: it is starting");
        },
        network: served.network(users.alice),
        environment: served.environment,
    });

    // call every 10 s for two minutes, taking the reports after each call
    const telemetry = worldTelemetry(served.environment);
    const reports: number[] = [];
    for (let call = 0; call < 12; call += 1) {
        await connection.store.watermark({ scope: spaceId, homes: [] }).catch(() => undefined);
        reports.push(telemetry.take().length);
        await served.simulation.jump(served.clock.now() + 10_000);
    }
    connection.close("the test finished");

    // expect one report once a minute passed
    expect(reports).toEqual([0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]);
});

test("skip losses while offline", async () => {
    // connect alice through a credential exchange that never answers
    const served = await serveNotes({ node: "device" });
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: async () => {
            throw ObjectError.of("SERVER_UNAVAILABLE", "server is unavailable: it is starting");
        },
        network: served.network(users.alice),
        environment: served.environment,
    });

    // take the device offline, then call every 10 s for two minutes
    served.simulation.network.isolate("device");
    const telemetry = worldTelemetry(served.environment);
    const reports: number[] = [];
    for (let call = 0; call < 12; call += 1) {
        await connection.store.watermark({ scope: spaceId, homes: [] }).catch(() => undefined);
        reports.push(telemetry.take().length);
        await served.simulation.jump(served.clock.now() + 10_000);
    }
    connection.close("the test finished");

    // expect no report
    expect(reports).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test("connect again until the losses last", async () => {
    // connect alice through a credential exchange that answers for the first call and the last
    const served = await serveNotes({ node: "device" });
    const authorize = served.authorize(users.alice);
    let isServing = true;
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: async (request) => {
            if (!isServing) {
                throw ObjectError.of("SERVER_UNAVAILABLE", "server is unavailable: it is starting");
            }

            return await authorize(request);
        },
        network: served.network(users.alice),
        environment: served.environment,
    });
    const call = async () => {
        await connection.store.watermark({ scope: spaceId, homes: [] }).catch(() => undefined);

        return connection.connection.value.status;
    };

    // lose the server, then call every 5 s until it answers again
    const states = [await call()];
    isServing = false;
    await connection.reconnect();
    for (let count = 0; count < 4; count += 1) {
        states.push(await call());
        await served.simulation.jump(served.clock.now() + OUTAGE_RETRY.maximumInterval);
    }
    isServing = true;
    states.push(await call());

    // lose it anew after it stayed, then the link
    await served.simulation.sleep(OUTAGE_RETRY.maximumInterval);
    isServing = false;
    await connection.reconnect();
    states.push(await call());
    served.simulation.network.isolate("device");
    await served.simulation.sleep(OUTAGE_RETRY.maximumInterval);
    states.push(await call());
    connection.close("the test finished");

    // expect offline after 10 s of losses, and at once without a link
    expect(states).toEqual([
        "online",
        "connecting",
        "connecting",
        "offline",
        "offline",
        "online",
        "connecting",
        "offline",
    ]);
});

test("digest the store's connection beside its format", async () => {
    // describe each procedure apart from its package's version
    const { crypto } = testSimulation().environment("test");
    const procedures = describeProcedures(objectStoreProcedures).map((each) => ({
        ...each,
        metadata: { ...each.metadata, package: import.meta.destack.package.name },
    }));

    // describe the refusal subprotocol, the liveness frames and the procedures
    const described = {
        refusal: REFUSAL_PROTOCOL,
        liveness: [CONNECTION_PING, CONNECTION_PONG],
        scope: CONNECTION_SCOPE_PARAMETER,
        procedures,
    };

    // compare the digest beside the tag: a changed connection takes a raised number and a new digest
    expect(await STORE_FORMAT.describe(described, crypto)).toEqual({
        format: "destack.object.store/32",
        oldest: 31,
        digest: "3a6197b918e28fe37dff46aa422c03db7fac0682305605d60f08fba44b1869fc",
    });
});

test("outlive a lapsed credential", async () => {
    const { served, connection, opened } = await connect();
    const stopping = new AbortController();

    // follow, then let the credential the socket opened with lapse
    const pages = connection.stream(access("lapsed"), stopping.signal)[Symbol.asyncIterator]();
    const first = await pages.next();
    await served.simulation.sleep(TOKEN_LIFETIME_MILLISECONDS + 1);

    // call the store afterwards on the same socket
    const watermark = await connection.store.watermark({ scope: spaceId, homes: [] });
    stopping.abort();

    expect({ sockets: opened.length, state: opened[0]?.readyState, log: watermark.log }).toEqual({
        sockets: 1,
        state: 1,
        log: first.done === true ? undefined : first.value.position.log,
    });
});

test("go offline at once at an answer without a wait", async () => {
    // connect alice to a gateway whose machine is off
    const served = await serveNotes();
    const off = new CallError("SERVICE_UNAVAILABLE", {
        reason: "MACHINE_UNAVAILABLE",
        domain: "@destack/account",
        message: "machine 'laptop' is unavailable: it is off or offline",
    });
    const host = new SocketHost(
        async () => new Response(null, { status: 204 }),
        served.environment.telemetry,
    );
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        network: host.network(async () => Response.json(off.toJSON(), { status: off.status })),
        environment: served.environment,
    });

    // call once, then read the state
    await connection.store.watermark({ scope: spaceId, homes: [] }).catch(() => undefined);
    const state = connection.connection.value;
    connection.close("the test finished");

    // expect the answer as the state's failure
    expect(state).toEqual(ObjectConnectionState.offline(off));
});

/** Connect alice to a store that starts for some time, counting its sockets and states. */
async function openStarting(milliseconds: number) {
    // refuse each socket with a second's wait until the store serves
    const served = await serveNotes();
    const { clock } = served.environment;
    const openedAt = clock.now();
    const starting = new CallError("SERVICE_UNAVAILABLE", {
        reason: "SPACE_UNAVAILABLE",
        domain: "@destack/machine",
        message: "space is unavailable: starting",
        retryAfter: STARTING_RETRY_MILLISECONDS,
    });
    const host = new SocketHost(
        async () => new Response(null, { status: 204 }),
        served.environment.telemetry,
    );
    const refusing = host.network(async () =>
        Response.json(starting.toJSON(), { status: starting.status }),
    );
    const serving = served.network(users.alice);
    const opened: number[] = [];
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: served.authorize(users.alice),
        network: {
            ...serving,
            websocket: (url, protocols) => {
                const elapsed = clock.now() - openedAt;
                opened.push(elapsed);

                return (elapsed < milliseconds ? refusing : serving).websocket(url, protocols);
            },
        },
        environment: served.environment,
    });

    // record each state with its time and the answer's wait
    const states: (readonly [string, number, number?])[] = [];
    connection.connection.listen((state) => {
        const elapsed = clock.now() - openedAt;
        const wait = state.status === "offline" ? state.failure.retryAfter : undefined;
        states.push(wait === undefined ? [state.status, elapsed] : [state.status, elapsed, wait]);
    });

    return { ...served, connection, clock, openedAt, opened, states };
}

test("wait for a starting store", async () => {
    // make ten calls at once during a start of twelve seconds
    const { connection, simulation, opened, states } = await openStarting(12_000);
    const calls = Array.from({ length: 10 }, () => connection.types(spaceId));
    await simulation.wait(Promise.all(calls));
    connection.close("the test finished");

    // expect one socket a second for all calls, and the starting state after ten seconds
    expect({ opened, states }).toEqual({
        opened: Array.from({ length: 13 }, (_, index) => index * STARTING_RETRY_MILLISECONDS),
        states: [
            ["offline", OUTAGE_WAIT, STARTING_RETRY_MILLISECONDS],
            ["online", 12_000],
        ],
    });
});

test("fail a call after a minute of starting", async () => {
    // call a store that goes on starting
    const { connection, simulation, environment, clock, openedAt } = await openStarting(Infinity);
    const failed = await simulation.wait(refusal(connection.types(spaceId)));
    const waited = clock.now() - openedAt;
    connection.close("the test finished");

    // expect the store's own answer, and one report of the outage
    const reports = worldTelemetry(environment)
        .take()
        .map(({ message }) => message);
    expect({ failed, waited, reports }).toEqual({
        failed: ["SERVICE_UNAVAILABLE", "SPACE_UNAVAILABLE", "space is unavailable: starting"],
        waited: 60_000,
        reports: ["space is unavailable: starting"],
    });
});

test("fail an opening at a draining store", async () => {
    // refuse each socket as a draining server does, which states no wait
    const served = await serveNotes();
    const draining = new CallError("SERVICE_UNAVAILABLE", {
        reason: "SERVER_UNAVAILABLE",
        domain: "@destack/object",
        message: "server 'notes' is unavailable: draining",
        retryAfter: 0,
    });
    const host = new SocketHost(
        async () => new Response(null, { status: 204 }),
        served.environment.telemetry,
    );
    const refusing = host.network(async () =>
        Response.json(draining.toJSON(), { status: draining.status }),
    );
    const opened: string[] = [];
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: served.authorize(users.alice),
        network: {
            ...served.network(users.alice),
            websocket: (url, protocols) => {
                opened.push(url);

                return refusing.websocket(url, protocols);
            },
        },
        environment: served.environment,
    });

    // fail the call with the server's answer after one socket
    const calling = refusal(connection.types(spaceId));
    const failed = await served.simulation.wait(calling);
    connection.close("the test finished");

    expect({ failed, sockets: opened.length }).toEqual({
        failed: [
            "SERVICE_UNAVAILABLE",
            "SERVER_UNAVAILABLE",
            "server 'notes' is unavailable: draining",
        ],
        sockets: 1,
    });
});

test("connect again after a lost question for the address", async () => {
    // lose the question for the store's address on the network
    const served = await serveNotes();
    const connection = ObjectConnection.open({
        scope: spaceId,
        locate: async () => {
            throw NetworkError.of("FETCH_UNAVAILABLE", "fetch is unavailable: the network is lost");
        },
        network: served.network(users.alice),
        environment: served.environment,
    });

    // call once, then read the state
    const failed = await refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    const state = connection.connection.value;
    connection.close("the test finished");

    // expect a lost connection, not an answer
    expect({ failed, state }).toEqual({
        failed: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            "connection is unavailable: the store's address did not arrive",
        ],
        state: ObjectConnectionState.connecting,
    });
});

test("fail calls of a refused socket", async () => {
    const served = await serveNotes();
    const opened: ClientSocket[] = [];

    // refuse every upgrade with a declared failure, as a gateway answers
    const refused = new CallError("FORBIDDEN", {
        reason: "GRANT_INVALID",
        domain: "@destack/machine",
        message: "authentication required: grant 'grant-1' is revoked",
    });
    const host = new SocketHost(
        async () => new Response(null, { status: 204 }),
        served.environment.telemetry,
    );
    const network = host.network(async () =>
        Response.json(refused.toJSON(), { status: refused.status }),
    );
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        network: {
            ...network,
            websocket: (url, protocols) => {
                const socket = network.websocket(url, protocols);
                opened.push(socket);

                return socket;
            },
        },
        environment: served.environment,
    });

    // call twice, each over a socket of its own
    const first = await refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    const second = await refusal(connection.store.watermark({ scope: spaceId, homes: [] }));

    // expect each call to fail with the refusal, not as an unavailable connection
    const expected = [
        "FORBIDDEN",
        "GRANT_INVALID",
        "authentication required: grant 'grant-1' is revoked",
    ];
    expect({ first, second, sockets: opened.length }).toEqual({
        first: expected,
        second: expected,
        sockets: 2,
    });
});

test("refuse an older store format", async () => {
    // connect alice offering the format before the current one, as an older app does
    const served = await serveNotes();
    const network = served.network(users.alice);
    const oldest = `${STORE_FORMAT.stem}.${String(STORE_FORMAT.oldest)}`;
    const older = `${STORE_FORMAT.stem}.${String(STORE_FORMAT.oldest - 1)}`;
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: served.authorize(users.alice),
        network: {
            ...network,
            websocket: (url, protocols = []) =>
                network.websocket(url, [
                    older,
                    ...[protocols].flat().filter((each) => !each.startsWith(STORE_FORMAT.stem)),
                ]),
        },
        environment: served.environment,
    });

    // fail the call with a lasting refusal, not as an unavailable connection
    const refused = await refusal(connection.store.watermark({ scope: spaceId, homes: [] }));
    connection.close("the test finished");
    expect(refused).toEqual([
        "NOT_IMPLEMENTED",
        "STORE_FORMAT_UNSUPPORTED",
        `format '${older}' is not supported: this reads '${oldest}' to '${STORE_FORMAT.protocol}'`,
    ]);
});

test("describe types across store formats", async () => {
    // describe a store as each format in the range
    const served = await serveNotes();
    const network = served.network(users.alice);
    const names: ReadonlySet<string> = new Set([notebook.name, reader.name]);
    const listed: ObjectTypeEntry[][] = [];
    for (const format of STORE_FORMAT.protocols) {
        const connection = ObjectConnection.open({
            scope: spaceId,
            url: TEST_CONNECTION_URL,
            authorize: served.authorize(users.alice),
            network: {
                ...network,
                websocket: (url, protocols = []) =>
                    network.websocket(url, [
                        format,
                        ...[protocols].flat().filter((each) => !each.startsWith(STORE_FORMAT.stem)),
                    ]),
            },
            environment: served.environment,
        });
        const { packages } = await connection.describe(spaceId);
        connection.close("the test finished");
        const types = packages.flatMap((each) => each.types);
        listed.push(types.filter(({ type }) => names.has(type)));
    }
    const entries = [notebook, reader].map((each) => ObjectTypeEntry.of(each));

    // give a type with an address in both
    expect(entries.map(({ isAddressable }) => isAddressable)).toEqual([undefined, true]);
    expect(listed).toEqual(STORE_FORMAT.protocols.map(() => entries));
});

test("refuse pushes outside the scope", async () => {
    // connect alice through an address confined to the notes' space, as a page's primary connects
    const served = await serveNotes();
    const confined = new URL(TEST_CONNECTION_URL);
    confined.searchParams.set(CONNECTION_SCOPE_PARAMETER, spaceId);
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: confined.href,
        authorize: served.authorize(users.alice),
        network: served.network(users.alice),
        environment: served.environment,
    });

    // expect a push to another space refused as outside the socket's scope
    const pushed = connection.store.push({
        scope: OTHER_SPACE_ID,
        isQueued: true,
        mutations: [
            {
                id: RequestId.create(served.environment),
                calls: [
                    {
                        type: notebook.typeReference,
                        method: "create",
                        release: notebook.package.version,
                        edition: 1,
                        input: { spaceId: OTHER_SPACE_ID, name: "elsewhere" },
                    },
                ],
            },
        ],
    });
    expect(await refusal(pushed)).toEqual([
        "NOT_FOUND",
        "SCOPE_OUTSIDE_REQUEST_NOT_FOUND",
        `scope '${OTHER_SPACE_ID}' in the request's scope not found`,
    ]);
});

/** Build a mutation creating notes of a title with the longest text a note takes. */
function longMutation(
    scope: string,
    title: string,
    count: number,
    world: UuidEnvironment,
): Mutation {
    return {
        id: RequestId.create(world),
        calls: Array.from({ length: count }, () => ({
            type: note.typeReference,
            method: "create",
            release: note.package.version,
            edition: 1,
            input: { spaceId: scope, title, text: "a".repeat(100_000) },
        })),
    };
}

/** Read the value a mutation answered, absent for a refused one. */
function valueOf({ outcome }: MutationOutcome): JsonValue | undefined {
    return "value" in outcome ? outcome.value : undefined;
}

test("push more than a message over HTTP", async () => {
    // connect alice through an address confined to the notes' space, recording each request
    const served = await serveNotes();
    const network = served.network(users.alice);
    const confined = new URL(TEST_CONNECTION_URL);
    confined.searchParams.set(CONNECTION_SCOPE_PARAMETER, spaceId);
    const requests: string[] = [];
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: confined.href,
        authorize: served.authorize(users.alice),
        network: {
            ...network,
            fetch: (request) => {
                requests.push(`${request.method} ${new URL(request.url).pathname}`);

                return network.fetch(request);
            },
        },
        environment: served.environment,
    });
    const push = (scope: string, mutation: Mutation) =>
        connection.store.push({ scope, mutations: [mutation], isQueued: true });

    // push a short mutation, a long one twice, one to another space and one over the limit
    const world = served.environment;
    const long = longMutation(spaceId, "long", 9, world);
    const short = { ...long, id: RequestId.create(world), calls: long.calls.slice(0, 1) };
    const first = await push(spaceId, short);
    const second = await push(spaceId, long);
    const again = await push(spaceId, long);
    const outside = await refusal(
        push(OTHER_SPACE_ID, longMutation(OTHER_SPACE_ID, "outside", 9, world)),
    );
    const over = await refusal(push(spaceId, longMutation(spaceId, "over", 90, world)));

    // send all but the short one over HTTP, writing the long one once
    const rows = await served.database.select({ text: note.table.text }).from(note.table);
    expect({
        outcomes: [first, second].map(({ outcomes }) => outcomes.map(({ id }) => id)),
        again: again.outcomes.map(valueOf),
        outside,
        over,
        requests,
        rows: rows.map(({ text }) => text.length),
    }).toEqual({
        outcomes: [[short.id], [long.id]],
        again: second.outcomes.map(valueOf),
        outside: [
            "NOT_FOUND",
            "SCOPE_OUTSIDE_REQUEST_NOT_FOUND",
            `scope '${OTHER_SPACE_ID}' in the request's scope not found`,
        ],
        over: ["BAD_REQUEST", "BODY_SIZE_INVALID", "'a push' is invalid: exceeds 8388608 bytes"],
        requests: Array.from({ length: 4 }, () => "POST /store/push"),
        rows: Array.from({ length: 10 }, () => 100_000),
    });
});

test("refuse a push without a caller before its body", async () => {
    // send a push without a credential, its body not JSON
    const served = await serveNotes();
    const answered = await served.server.fetch(
        new Request("https://objects.test/store/push", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{",
        }),
    );
    const { reason } = schema.looseObject({ reason: schema.string() }).parse(await answered.json());

    // expect the missing credential, not the invalid body
    expect([answered.status, reason]).toEqual([401, "CREDENTIAL_UNAUTHENTICATED"]);
});

test("connect a limited signer apart", async () => {
    // connect to the notes' space, noting each signer a connection opens for
    const served = await serveNotes();
    const signers: Signer[] = [];
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: served.authorize(users.alice),
        signing: (signer) => {
            signers.push(signer);

            return served.authorize(users.alice);
        },
        network: served.network(users.alice),
        environment: served.environment,
    });

    // list notebooks as alice, limited to reading them, and as each again
    const alice = Caller.of(principal.user.reference("universe", users.alice));
    const limited = { ...alice, permissions: [{ permission: notebook.permission("read") }] };
    const list = notebook.call("list", { spaceId });
    for (const signer of [alice, limited, alice, limited]) {
        await connection.call(spaceId, list, signer);
    }

    expect(signers).toEqual([alice, limited]);
});

test("answer the watermark of a home outside the chain", async () => {
    // connect as alice's person scope, with the space as a home
    const served = await serveNotes();
    const options = {
        url: TEST_CONNECTION_URL,
        authorize: served.authorize(users.alice),
        network: served.network(users.alice),
        environment: served.environment,
    };
    const home = ObjectConnection.open({ ...options, scope: spaceId });
    const connection = ObjectConnection.open({ ...options, scope: PERSON_ID, homes: () => home });

    // push a notebook to the space
    const pushed = await connection.push(spaceId, {
        mutations: [
            {
                id: RequestId.create(served.environment),
                calls: [
                    {
                        type: notebook.typeReference,
                        method: "create",
                        release: notebook.package.version,
                        edition: 1,
                        input: { spaceId, name: "Journal" },
                    },
                ],
            },
        ],
        chain: [PERSON_ID, "universe"],
        isQueued: true,
    });

    // expect the space's watermark
    const watermark = await home.store.watermark({ scope: spaceId, homes: [] });
    expect({
        executed: pushed.outcomes.map((entry) => "value" in entry.outcome),
        watermark: pushed.watermark,
    }).toEqual({ executed: [true], watermark });
});

test("list and describe types lazily", async () => {
    // list the served notes without knowing their types, counting the types and builds described
    const { connection } = await connect();
    const asked: number[] = [];
    const builds: { build: string; kind: string; returned: string[] }[] = [];
    const listed = await ObjectStoreDescription.read(
        {
            describe: (scope, signal) => connection.describe(scope, signal),
            types: (scope, request, signal) => {
                asked.push(request?.types?.length ?? -1);

                return connection.types(scope, request, signal);
            },
            declarations: async (scope, build, kind, signal) => {
                const declarations = await connection.declarations(scope, build, kind, signal);
                builds.push({
                    build,
                    kind: kind.kind,
                    returned: [...new Set(declarations.map((each) => each.kind))],
                });

                return declarations;
            },
        },
        spaceId,
    );
    const entry = present(
        listed.packages.flatMap((each) => each.types).find((each) => each.type === notebook.name),
        "the notebook's entry",
    );

    // declare the notebook twice from one description, and read its package's actions twice
    const first = await listed.type(entry);
    const again = await listed.type(entry);
    await listed.actions(first);
    await listed.actions(first);
    expect({
        entry,
        asked,
        builds,
        isSame: first === again,
        described: ObjectDescription.of(first),
    }).toEqual({
        entry: ObjectTypeEntry.of(notebook),
        // describe the one type once, and skip reading builds that declare no actions on it
        asked: [1],
        builds: [],
        isSame: true,
        described: ObjectDescription.of(notebook),
    });
});

/** Follow notes from a server that a test can stop. */
async function followStoppable(until: "opened" | "answered") {
    // connect a device and count its openings
    const served = await serveNotes({ node: "device" });
    await served.connect(users.alice).notebook.create({ spaceId, name: "Research" });
    const { environment, simulation } = served;
    const network = served.network(users.alice);
    const openings: number[] = [];
    let isStopping = false;
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: served.authorize(users.alice),
        network: {
            ...network,
            websocket: (url, protocols) => {
                // close each socket of a stopped server
                openings.push(environment.clock.now());
                const socket = network.websocket(url, protocols);
                if (isStopping) {
                    const stop = () =>
                        queueMicrotask(() =>
                            socket.closed(WebSocketClosure.goingAway, "the server stopped"),
                        );
                    if (until === "opened") {
                        socket.addEventListener("open", stop, { once: true });
                    } else {
                        socket.addEventListener("message", stop, { once: true });
                    }
                }

                return socket;
            },
        },
        environment,
    });

    // follow from a device until it has the notebook
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const device = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection,
    });
    onTestFinished(() => device.$close());
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => device.$follow(signal));
    await expect.poll(async () => (await device.notebook.findMany()).length).toEqual(1);
    await simulation.sleep(OUTAGE_RETRY.maximumInterval);

    // stop the server, closing the socket open now
    const stop = async () => {
        openings.length = 0;
        isStopping = true;
        await connection.reconnect();
    };
    const start = () => {
        isStopping = false;
    };

    return { connection, simulation, environment, openings, stop, start };
}

test.each(["opened", "answered"] as const)("back off closed sockets: %s", async (until) => {
    // follow a stopped server for a minute
    const { connection, simulation, openings, stop } = await followStoppable(until);
    const states = new Set<string>();
    connection.connection.listen(({ status }) => states.add(status));
    await stop();
    await simulation.sleep(60_000);

    // expect one opening per 1 to 5 s
    expect({
        isRetried: openings.length >= 60_000 / OUTAGE_RETRY.maximumInterval,
        isPaced: openings.length <= 60_000 / OUTAGE_RETRY.initialInterval,
        states: [...states],
    }).toEqual({
        isRetried: true,
        isPaced: true,
        states: {
            opened: ["connecting", "offline"],
            answered: ["connecting", "online", "offline"],
        }[until],
    });
});

test("reconnect with the network", async () => {
    // stop the server and the network
    const { connection, simulation, environment, openings, stop, start } =
        await followStoppable("opened");
    await stop();
    await simulation.sleep(30_000);
    simulation.network.isolate("device");
    await simulation.sleep(30_000);

    // start both again
    start();
    openings.length = 0;
    const joinedAt = environment.clock.now();
    simulation.network.rejoin("device");
    await simulation.wait(
        connection.connection.until(
            (state) => state.status === "online",
            new AbortController().signal,
        ),
    );

    expect(openings).toEqual([joinedAt]);
});

test("fail calls during an outage", async () => {
    // stop the server until the connection is offline
    const { connection, simulation, environment, stop } = await followStoppable("opened");
    await stop();
    await simulation.sleep(OUTAGE_WAIT + OUTAGE_RETRY.maximumInterval);

    // call during the wait
    const calledAt = environment.clock.now();
    const failed = await simulation.wait(refusal(connection.describe(spaceId)));
    const waited = environment.clock.now() - calledAt;

    expect({
        failed,
        state: connection.connection.value.status,
        isBounded: waited <= OUTAGE_RETRY.maximumInterval,
    }).toEqual({
        failed: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            `connection is unavailable: the socket to '${TEST_CONNECTION_URL}' closed with '1001': 'the server stopped'`,
        ],
        state: "offline",
        isBounded: true,
    });
});
