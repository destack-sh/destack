import { WebSocketClosure, WebSocketUpgrade } from "@destack/environment";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { type CapturedRecord, TestTelemetry } from "@destack/telemetry/test";
import { CallError } from "../error/call.ts";
import {
    Sockets,
    SocketHost,
    SOCKET_HEADER,
    SOCKET_INSTANCE_HEADER,
    SocketMessage,
} from "./socket.ts";
import { testSimulation } from "@destack/test/world";
import { authenticateUser } from "../test/fixture.ts";

/** The instance of the test's socket. */
const INSTANCE = "instance-test";

/** List the descriptions of the test instance's host sockets. */
async function listedSockets(host: SocketHost): Promise<unknown[]> {
    const listed = await host.answer(
        INSTANCE,
        new Request("http://host.test/.destack/workload/socket"),
    );

    return schema.array(schema.unknown()).parse(await listed.json());
}

test("send a refused upgrade", async () => {
    // refuse every upgrade as a starting server does, stating its wait
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const refused = new CallError("SERVICE_UNAVAILABLE", {
        reason: "SERVER_UNAVAILABLE",
        domain: "@destack/object",
        message: "server 'host' is unavailable: starting: it has not read its enrollment yet",
        retryAfter: 1000,
    });
    const host = new SocketHost(
        async () => new Response(null, { status: 204 }),
        simulation.environment("host").telemetry,
    );
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        ...host.listen(async () => Response.json(refused.toJSON(), { status: refused.status })),
    });

    // open a socket offering the store's and the refusal's subprotocols, recording its frames and its close
    const offered = ["destack.object.store.1", "destack.refusal"];
    const socket = simulation.network.of("client").websocket("ws://host.test/", offered);
    const frames: unknown[] = [];
    socket.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data))));
    const closed = new Promise<CloseEvent>((resolve) => {
        socket.addEventListener("close", resolve, { once: true });
    });
    const { code, reason } = await simulation.wait(closed);

    // expect the refusal's subprotocol, its whole body once with its wait, and a policy close with its reason
    expect({ protocol: socket.protocol, frames, code, reason }).toEqual({
        protocol: "destack.refusal",
        frames: [refused.toJSON()],
        code: 1008,
        reason: "upgrade refused: SERVER_UNAVAILABLE",
    });
});

test("send the failure of an upgrade whose answer throws", async () => {
    // open a socket in this process through a fetch that throws as a space failing to start does
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const unavailable = new CallError("SERVICE_UNAVAILABLE", {
        reason: "SERVER_UNAVAILABLE",
        domain: "@destack/object",
        message: "space 'space-1' is unavailable: cannot start",
    });
    const host = new SocketHost(
        async () => new Response(null, { status: 204 }),
        simulation.environment("host").telemetry,
    );
    const offered = ["destack.object.store.1", "destack.refusal"];
    const socket = host.open(
        async () => {
            throw unavailable;
        },
        WebSocketUpgrade.to("ws://host.test/", offered),
    );

    // record its frames and its close
    const frames: unknown[] = [];
    socket.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data))));
    const closed = new Promise<CloseEvent>((resolve) => {
        socket.addEventListener("close", resolve, { once: true });
    });
    const { code, reason } = await simulation.wait(closed);

    // expect the thrown failure stated as a refusal, as a failed answer states it
    expect({ protocol: socket.protocol, frames, code, reason }).toEqual({
        protocol: "destack.refusal",
        frames: [unavailable.toJSON()],
        code: 1008,
        reason: "upgrade refused: SERVER_UNAVAILABLE",
    });
});

test("send the failure of a listened upgrade whose answer throws", async () => {
    // listen through a fetch that throws as a space failing to start does
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const unavailable = new CallError("SERVICE_UNAVAILABLE", {
        reason: "SERVER_UNAVAILABLE",
        domain: "@destack/object",
        message: "space 'space-1' is unavailable: cannot start",
    });
    const host = new SocketHost(
        async () => new Response(null, { status: 204 }),
        simulation.environment("host").telemetry,
    );
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        ...host.listen(async () => {
            throw unavailable;
        }),
    });

    // open a socket offering the store's and the refusal's subprotocols, recording its frames and its close
    const offered = ["destack.object.store.1", "destack.refusal"];
    const socket = simulation.network.of("client").websocket("ws://host.test/", offered);
    const frames: unknown[] = [];
    socket.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data))));
    const closed = new Promise<CloseEvent>((resolve) => {
        socket.addEventListener("close", resolve, { once: true });
    });
    const { code, reason } = await simulation.wait(closed);

    // expect the thrown failure stated as a refusal, as a failed answer states it
    expect({ protocol: socket.protocol, frames, code, reason }).toEqual({
        protocol: "destack.refusal",
        frames: [unavailable.toJSON()],
        code: 1008,
        reason: "upgrade refused: SERVER_UNAVAILABLE",
    });
});

test("report refused closes", async () => {
    // refuse every close, as an instance whose replicas are stale answers 503
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    using telemetry = TestTelemetry.of(simulation.telemetry);
    const delivered: string[] = [];
    const host = new SocketHost(async (_instanceId, path, request) => {
        delivered.push(`${request.method} ${path}`);

        return new Response(null, { status: request.method === "DELETE" ? 503 : 204 });
    }, simulation.environment("host").telemetry);

    // keep a socket the instance accepts under one identifier
    const accepted = new Response(null, {
        headers: {
            [SOCKET_HEADER]: JSON.stringify({ id: "socket-1", attachment: null }),
            [SOCKET_INSTANCE_HEADER]: INSTANCE,
        },
    });
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: () => host.accept(accepted),
        websocket: host.websocket,
    });

    // open and close the socket from the client
    const socket = simulation.network.of("client").websocket("ws://host.test/");
    await simulation.until(() => socket.readyState === WebSocket.OPEN);
    socket.close();
    await simulation.until(() => refusals(telemetry).length === 1);

    // deliver the opening, then the close once, and log its refusal once
    expect([delivered, refusals(telemetry)]).toEqual([
        ["PUT /.destack/workload/socket/socket-1", "DELETE /.destack/workload/socket/socket-1"],
        [
            {
                scope: "@destack/object",
                event: "destack.socket.refused",
                severity: "WARN",
                attributes: {
                    "destack.socket.instance": INSTANCE,
                    "destack.socket.id": "socket-1",
                    "http.request.method": "DELETE",
                    "http.response.status_code": 503,
                    "error.type": "503",
                },
            },
        ],
    ]);
});

test("close refused openings", async () => {
    // refuse every event
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    using telemetry = TestTelemetry.of(simulation.telemetry);
    const refused = new CallError("SERVICE_UNAVAILABLE", {
        reason: "SERVER_UNAVAILABLE",
        domain: "@destack/object",
        message: "server is unavailable: starting",
    });
    const host = new SocketHost(
        async () => Response.json(refused.toJSON(), { status: refused.status }),
        simulation.environment("host").telemetry,
    );

    // keep a socket the instance accepts under one identifier
    const accepted = new Response(null, {
        headers: {
            [SOCKET_HEADER]: JSON.stringify({ id: "socket-1", attachment: null }),
            [SOCKET_INSTANCE_HEADER]: INSTANCE,
        },
    });
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: () => host.accept(accepted),
        websocket: host.websocket,
    });

    // open a socket
    const socket = simulation.network.of("client").websocket("ws://host.test/");
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        socket.addEventListener("close", ({ code, reason }) => resolve({ code, reason }));
    });
    await simulation.until(() => refusals(telemetry).length === 2);

    // expect its close and both refusals
    expect([await closed, refusals(telemetry)]).toEqual([
        { code: WebSocketClosure.internalError, reason: "event refused: SERVER_UNAVAILABLE" },
        [
            {
                scope: "@destack/object",
                event: "destack.socket.refused",
                severity: "WARN",
                attributes: {
                    "destack.socket.instance": INSTANCE,
                    "destack.socket.id": "socket-1",
                    "http.request.method": "PUT",
                    "http.response.status_code": 503,
                    "error.type": "SERVER_UNAVAILABLE",
                    "error.message": "server is unavailable: starting",
                },
            },
            {
                scope: "@destack/object",
                event: "destack.socket.refused",
                severity: "WARN",
                attributes: {
                    "destack.socket.instance": INSTANCE,
                    "destack.socket.id": "socket-1",
                    "http.request.method": "DELETE",
                    "http.response.status_code": 503,
                    "error.type": "SERVER_UNAVAILABLE",
                    "error.message": "server is unavailable: starting",
                },
            },
        ],
    ]);
});

test("drop sends after close", async () => {
    // keep a socket the instance accepts, then close it from the client
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const host = new SocketHost(
        async () => new Response(null, { status: 204 }),
        simulation.environment("host").telemetry,
    );
    const accepted = new Response(null, {
        headers: {
            [SOCKET_HEADER]: JSON.stringify({ id: "socket-1", attachment: null }),
            [SOCKET_INSTANCE_HEADER]: INSTANCE,
        },
    });
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: () => host.accept(accepted),
        websocket: host.websocket,
    });
    const socket = simulation.network.of("client").websocket("ws://host.test/");
    await simulation.until(() => socket.readyState === WebSocket.OPEN);
    socket.close();
    await simulation.until(async () => (await listedSockets(host)).length === 0);

    // answer each call to the closed socket as done, leaving no socket behind
    const url = "http://host.test/.destack/workload/socket/socket-1";
    const answers = [
        await host.answer(INSTANCE, new Request(url, { method: "POST", body: "late" })),
        await host.answer(INSTANCE, new Request(url, { method: "PUT", body: "{}" })),
        await host.answer(INSTANCE, new Request(url, { method: "DELETE" })),
    ];
    expect([answers.map((answer) => answer.status), await listedSockets(host)]).toEqual([
        [204, 204, 204],
        [],
    ]);
});

test("answer a ping before the instance opens", async () => {
    // accept a socket of a silent instance
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const opening = Promise.withResolvers<Response>();
    const host = new SocketHost(() => opening.promise, simulation.environment("host").telemetry);
    const respond = { request: "ping", response: "pong" };
    const accepted = new Response(null, {
        headers: {
            [SOCKET_HEADER]: JSON.stringify({ id: "socket-1", attachment: null, respond }),
            [SOCKET_INSTANCE_HEADER]: INSTANCE,
        },
    });
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: () => host.accept(accepted),
        websocket: host.websocket,
    });
    const socket = simulation.network.of("client").websocket("ws://host.test/");
    const messages: unknown[] = [];
    socket.addEventListener("message", ({ data }) => messages.push(data));
    await simulation.until(() => socket.readyState === WebSocket.OPEN);

    // expect the answer
    socket.send("ping");
    await simulation.until(() => messages.length > 0);
    expect(messages).toEqual(["pong"]);
    opening.resolve(new Response(null, { status: 204 }));
});

test("close a socket its voucher refuses", async () => {
    // keep a socket the host vouches for through a voucher whose session ended
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const delivered: string[] = [];
    const host = new SocketHost(async (_instanceId, path, request) => {
        delivered.push(`${request.method} ${path}`);

        return new Response(null, { status: 204 });
    }, simulation.environment("host").telemetry);
    const accepted = new Response(null, {
        headers: {
            [SOCKET_HEADER]: JSON.stringify({ id: "socket-1", attachment: null }),
            [SOCKET_INSTANCE_HEADER]: INSTANCE,
        },
    });
    const ended = new CallError("UNAUTHORIZED", {
        reason: "GRANT_INVALID",
        domain: "@destack/access",
        message: "authentication required: grant 'grant-1' is revoked",
    });
    host.vouch(accepted, "http://host.test/", async () => {
        throw ended;
    });
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: () => host.accept(accepted),
        websocket: host.websocket,
    });

    // send a call, and read how the socket closes
    const socket = simulation.network.of("client").websocket("ws://host.test/");
    const closed = new Promise<[number, string]>((resolve) => {
        socket.addEventListener("close", (event) => resolve([event.code, event.reason]));
    });
    await simulation.until(() => socket.readyState === WebSocket.OPEN);
    socket.send(JSON.stringify({ ["i"]: "1", ["p"]: { ["h"]: {} } }));

    // close with policy before delivering the call, so its client opens anew
    const code = await closed;
    await simulation.until(() => delivered.length === 2);
    expect([code, delivered]).toEqual([
        [1008, "the session no longer vouches: open anew"],
        ["PUT /.destack/workload/socket/socket-1", "DELETE /.destack/workload/socket/socket-1"],
    ]);
});

test("answer a refused call with a credential of its own", async () => {
    // keep a socket the host vouches for through a voucher that refuses every call
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const host = new SocketHost(
        async () => new Response(null, { status: 204 }),
        simulation.environment("host").telemetry,
    );
    const accepted = new Response(null, {
        headers: {
            [SOCKET_HEADER]: JSON.stringify({ id: "socket-1", attachment: null }),
            [SOCKET_INSTANCE_HEADER]: INSTANCE,
        },
    });
    const ended = new CallError("UNAUTHORIZED", {
        reason: "GRANT_INVALID",
        domain: "@destack/access",
        message: "authentication required: grant 'grant-1' is revoked",
    });
    host.vouch(accepted, "http://host.test/", async () => {
        throw ended;
    });
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: () => host.accept(accepted),
        websocket: host.websocket,
    });

    // send a call with a credential of its own
    const socket = simulation.network.of("client").websocket("ws://host.test/");
    const answered = new Promise<unknown>((resolve) => {
        socket.addEventListener("message", (event) => resolve(JSON.parse(String(event.data))));
    });
    await simulation.until(() => socket.readyState === WebSocket.OPEN);
    const headers = { authorization: "Bearer other" };
    socket.send(JSON.stringify({ ["i"]: "1", ["p"]: { ["h"]: headers } }));

    // expect the refusal under the call's identifier, on an open socket
    const answer = { ["s"]: 401, ["b"]: { json: ended.toJSON() } };
    expect([await answered, socket.readyState]).toEqual([
        { ["i"]: "1", ["p"]: answer },
        WebSocket.OPEN,
    ]);
});

test("close a vouched socket once its caller's credential is revoked", async () => {
    // keep a socket the host vouches for as a person until their session is revoked
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const delivered: string[] = [];
    const host = new SocketHost(async (_instanceId, path, request) => {
        delivered.push(`${request.method} ${path}`);

        return new Response(null, { status: 204 });
    }, simulation.environment("host").telemetry);
    const accepted = new Response(null, {
        headers: {
            [SOCKET_HEADER]: JSON.stringify({ id: "socket-1", attachment: null }),
            [SOCKET_INSTANCE_HEADER]: INSTANCE,
        },
    });
    const revoking = new AbortController();
    const person = authenticateUser("alice", simulation.clock.now());
    host.vouch(accepted, "http://host.test/", async () => ({
        ...person,
        revocation: revoking.signal,
    }));
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: () => host.accept(accepted),
        websocket: host.websocket,
    });

    // send two calls, then revoke the session without another
    const socket = simulation.network.of("client").websocket("ws://host.test/");
    const closed = new Promise<[number, string]>((resolve) => {
        socket.addEventListener("close", (event) => resolve([event.code, event.reason]));
    });
    await simulation.until(() => socket.readyState === WebSocket.OPEN);
    socket.send(JSON.stringify({ ["i"]: "1", ["p"]: { ["h"]: {} } }));
    socket.send(JSON.stringify({ ["i"]: "2", ["p"]: { ["h"]: {} } }));
    await simulation.until(() => delivered.length === 3);
    revoking.abort();

    // close with policy after both calls
    const code = await closed;
    await simulation.until(() => delivered.length === 4);
    const path = "/.destack/workload/socket/socket-1";
    expect([code, delivered]).toEqual([
        [1008, "the session no longer vouches: open anew"],
        [`PUT ${path}`, `POST ${path}`, `POST ${path}`, `DELETE ${path}`],
    ]);
});

test("forward close codes between a client and its instance", async () => {
    // record the close body of each socket the instance hears close
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const delivered: unknown[] = [];
    const host = new SocketHost(async (_instanceId, path, request) => {
        if (request.method === "DELETE") {
            delivered.push([path, request.body ?? null]);
        }

        return new Response(null, { status: 204 });
    }, simulation.environment("host").telemetry);

    // accept each upgrade under the identifier its path gives
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: (request) =>
            host.accept(
                new Response(null, {
                    headers: {
                        [SOCKET_HEADER]: JSON.stringify({
                            id: new URL(request.url).pathname.slice(1),
                            attachment: null,
                        }),
                        [SOCKET_INSTANCE_HEADER]: INSTANCE,
                    },
                }),
            ),
        websocket: host.websocket,
    });
    const network = simulation.network.of("client");
    const sockets = ["socket-1", "socket-2"].map((id) => network.websocket(`ws://host.test/${id}`));
    await simulation.until(() => sockets.every((each) => each.readyState === WebSocket.OPEN));

    // close the first from the instance and the second from the client, each with a code
    const closed = new Promise<[number, string]>((resolve) => {
        sockets[0]?.addEventListener("close", (event) => resolve([event.code, event.reason]));
    });
    const url = "http://host.test/.destack/workload/socket/socket-1";
    await host.answer(INSTANCE, new Request(url, SocketMessage.close(4001, "moved")));
    sockets[1]?.close(4002, "left");
    await simulation.idle();

    // expect the instance's code at the client, and each close's code at the instance
    expect([await closed, delivered]).toEqual([
        [4001, "moved"],
        [
            ["/.destack/workload/socket/socket-1", JSON.stringify({ code: 4001, reason: "moved" })],
            ["/.destack/workload/socket/socket-2", JSON.stringify({ code: 4002, reason: "left" })],
        ],
    ]);
});

test("close an instance's sockets as a restart once it stops", async () => {
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const host = new SocketHost(
        async () => new Response(null, { status: 204 }),
        simulation.environment("host").telemetry,
    );

    // accept a socket under the instance
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: () =>
            host.accept(
                new Response(null, {
                    headers: {
                        [SOCKET_HEADER]: JSON.stringify({ id: "socket-1", attachment: null }),
                        [SOCKET_INSTANCE_HEADER]: INSTANCE,
                    },
                }),
            ),
        websocket: host.websocket,
    });
    const socket = simulation.network.of("client").websocket("ws://host.test/socket-1");
    await simulation.until(() => socket.readyState === WebSocket.OPEN);

    // release the instance as a restart
    const closed = new Promise<[number, string]>((resolve) => {
        socket.addEventListener("close", (event) => resolve([event.code, event.reason]));
    });
    host.release(INSTANCE);
    await simulation.idle();

    expect(await closed).toEqual([WebSocketClosure.restart, "the instance stopped: open anew"]);
});

test("tell the instance the code of a delivered close", async () => {
    // take the closes that a host delivers over HTTP
    const { network, telemetry } = testSimulation().environment("instance");
    const url = "http://host.test/.destack/workload/socket";
    const sockets = new Sockets({ url, fetch: network.fetch }, { instance: INSTANCE }, telemetry);
    const codes: number[] = [];
    const headers = { [SOCKET_HEADER]: JSON.stringify({ id: "socket-1", attachment: null }) };
    for (const code of [
        WebSocketClosure.goingAway,
        WebSocketClosure.noStatus,
        WebSocketClosure.abnormal,
    ]) {
        await sockets.receive(
            new Request(`${url}/socket-1`, { ...SocketMessage.close(code, ""), headers }),
            { message: async () => {}, close: async (_socket, closed) => void codes.push(closed) },
        );
    }

    // expect a left page's code as it is, and a lost connection as an internal error
    expect(codes).toEqual([
        WebSocketClosure.goingAway,
        WebSocketClosure.noStatus,
        WebSocketClosure.internalError,
    ]);
});

test("close without a code for no status, an internal error for a lost connection", () => {
    expect([
        SocketMessage.close(WebSocketClosure.noStatus, ""),
        SocketMessage.close(WebSocketClosure.abnormal, ""),
    ]).toEqual([
        { method: "DELETE" },
        {
            method: "DELETE",
            body: JSON.stringify({ code: WebSocketClosure.internalError, reason: "" }),
        },
    ]);
});

test("park sockets while sleeping", async () => {
    // accept a socket with a ping responder and track delivered events
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const delivered: string[] = [];
    const host = new SocketHost(async (_instance, path, request) => {
        delivered.push(`${request.method} ${path}`);

        return new Response(null, { status: 204 });
    }, simulation.environment("host").telemetry);
    const accepted = new Response(null, {
        headers: {
            [SOCKET_HEADER]: JSON.stringify({
                id: "socket-1",
                attachment: null,
                respond: { request: "ping", response: "pong" },
            }),
            [SOCKET_INSTANCE_HEADER]: INSTANCE,
        },
    });
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: () => host.accept(accepted),
        websocket: host.websocket,
    });

    // open a socket, wait for its open delivery, then park the instance
    const socket = simulation.network.of("client").websocket("ws://host.test/");
    const received: string[] = [];
    socket.addEventListener("message", ({ data }) => received.push(String(data)));
    const closed = new Promise<number>((resolve) => {
        socket.addEventListener("close", ({ code }) => resolve(code));
    });
    await simulation.until(() => delivered.length === 1);
    const isParked = host.park(INSTANCE);

    // answer ping at the host
    socket.send("ping");
    await simulation.until(() => received.length === 1);
    const deliveredAfterPing = delivered.length;

    // release parked socket on a real frame
    socket.send("hello");
    const closeCode = await closed;

    expect({
        isParked,
        received,
        deliveredAfterPing,
        deliveredAfterMessage: delivered.length,
        closeCode,
    }).toEqual({
        isParked: true,
        received: ["pong"],
        deliveredAfterPing: 1,
        deliveredAfterMessage: 1,
        closeCode: WebSocketClosure.restart,
    });
});

test("close a parked vouched socket when its revocation aborts", async () => {
    // accept a vouched socket whose caller carries a revocation signal
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 16) });
    const revocation = new AbortController();
    const delivered: string[] = [];
    const host = new SocketHost(async (_instance, path, request) => {
        delivered.push(`${request.method} ${path}`);

        return new Response(null, { status: 204 });
    }, simulation.environment("host").telemetry);
    const accepted = new Response(null, {
        headers: {
            [SOCKET_HEADER]: JSON.stringify({ id: "socket-1", attachment: null }),
            [SOCKET_INSTANCE_HEADER]: INSTANCE,
        },
    });
    host.vouch(accepted, "https://host.test/", async () => ({
        ...authenticateUser("alice", simulation.clock.now()),
        revocation: revocation.signal,
    }));
    simulation.network.server("host").http({
        hostname: "host.test",
        port: 80,
        fetch: () => host.accept(accepted),
        websocket: host.websocket,
    });

    // open the socket, send one vouched call, park the instance, then revoke
    const socket = simulation.network.of("client").websocket("ws://host.test/");
    const closed = new Promise<[number, string]>((resolve) => {
        socket.addEventListener("close", ({ code, reason }) => resolve([code, reason]));
    });
    await simulation.until(() => socket.readyState === WebSocket.OPEN);
    socket.send(JSON.stringify({ ["i"]: "1", ["p"]: { ["h"]: {} } }));
    await simulation.until(() => delivered.length === 2);
    const isParked = host.park(INSTANCE);
    revocation.abort();
    const [closeCode, closeReason] = await closed;

    expect({
        isParked,
        closeCode,
        closeReason,
    }).toEqual({
        isParked: true,
        closeCode: WebSocketClosure.policy,
        closeReason: "the session no longer vouches: open anew",
    });
});

/** Read the socket refusals a host logged. */
function refusals(telemetry: TestTelemetry): CapturedRecord[] {
    return telemetry.records().filter((record) => record.event === "destack.socket.refused");
}
