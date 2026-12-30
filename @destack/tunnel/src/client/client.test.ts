import { testSimulation } from "@destack/test/world";
import { TestTelemetry } from "@destack/telemetry/test";
import { expect, refusal, test } from "@destack/test";
import { REFUSAL_PROTOCOL, WebSocketClosure } from "@destack/environment";
import { Simulation } from "@destack/environment/simulation";
import { schema } from "@destack/schema";
import {
    Frame,
    FrameFlag,
    FrameType,
    GoAwayCode,
    Head,
    PING_MESSAGE,
    SESSION_FORMAT,
} from "../session/index.ts";
import { TunnelError } from "../error/index.ts";
import { PackageId } from "@destack/package";
import { TUNNEL_METADATA_PATH, TunnelClient, type TunnelStatus } from "./client.ts";

/** The tunnel URL of a relay where nothing listens. */
const NOWHERE = "http://relay.test/tunnel";

/** The relay's package, the audience of the tokens its tunnel accepts. */
const RELAY = PackageId.parse("package-01996ab0-0000-7000-8000-000000000002");

/** The first stream a relay opens, as a session numbers its own streams. */
const STREAM = 2;

/** The machine dialing the tunnels. */
const MACHINE = schema.identifier("machine").parse("machine-01996ab0-0000-7000-8000-000000000001");

/** A connection to a silent relay. */
interface SilentConnection {
    /** The offered subprotocols, as the client listed them. */
    readonly protocols: string | null;
    /** The messages the client sent after the upgrade, in order. */
    readonly messages: (string | Uint8Array)[];
    /** The close code the client sent, absent while open. */
    closed?: number;
}

/** Answer a request for the tunnel's metadata, naming the relay's package as its resource. */
function metadata(request: Request): Response | undefined {
    return new URL(request.url).pathname === TUNNEL_METADATA_PATH
        ? Response.json({ resource: PackageId.resource(RELAY) })
        : undefined;
}

/** Serve a relay that accepts upgrades and answers nothing after, recording each connection. */
function silentRelay(simulation: Simulation) {
    // accept each upgrade with the tunnel protocol, recording what the client sends
    const connections: SilentConnection[] = [];
    const listener = simulation.network.server("relay").http<SilentConnection>({
        hostname: "relay.test",
        port: 80,
        fetch: (request) => {
            // answer the metadata, and record each upgrade
            const answered = metadata(request);
            if (answered !== undefined) {
                return answered;
            }
            const connection: SilentConnection = {
                protocols: request.headers.get("sec-websocket-protocol"),
                messages: [],
            };
            connections.push(connection);

            return {
                attachment: connection,
                headers: { "sec-websocket-protocol": SESSION_FORMAT.protocol },
            };
        },
        websocket: {
            message: (socket, message) => socket.attachment.messages.push(message),
            close: (socket, code) => {
                socket.attachment.closed = code;
            },
        },
    });

    return { url: `${listener.url.origin}/tunnel`, connections };
}

/** Serve a relay that answers each session ping, dropping the first connections as it answers. */
function answeringRelay(
    simulation: Simulation,
    { dropped = 0, probe }: { readonly dropped?: number; readonly probe?: Frame } = {},
) {
    // accept each upgrade with the tunnel protocol, counting the connections
    const sockets = new Set<{ close: () => void }>();
    let connections = 0;
    const listener = simulation.network.server("relay").http<undefined>({
        hostname: "relay.test",
        port: 80,
        fetch: (request) => {
            // answer the metadata, and count each upgrade
            const answered = metadata(request);
            if (answered !== undefined) {
                return answered;
            }
            connections += 1;

            return {
                attachment: undefined,
                headers: { "sec-websocket-protocol": SESSION_FORMAT.protocol },
            };
        },
        websocket: {
            open: (socket) => void sockets.add(socket),
            message: (socket, message) => {
                // answer a liveness probe with a frame
                if (message === PING_MESSAGE && probe !== undefined) {
                    void socket.send(probe.encode());
                }

                // answer a session ping, closing the first connections in the same turn
                const frame = typeof message === "string" ? undefined : Frame.decode(message);
                if (frame?.type === FrameType.ping && frame.has(FrameFlag.syn)) {
                    void socket.send(
                        new Frame(FrameType.ping, FrameFlag.ack, 0, frame.value).encode(),
                    );
                    if (connections <= dropped) {
                        socket.close();
                    }
                }
            },
            close: (socket) => void sockets.delete(socket),
        },
    });

    // drop every open connection
    const drop = () => {
        for (const socket of sockets) {
            socket.close();
        }
    };

    return { url: `${listener.url.origin}/tunnel`, connections: () => connections, drop };
}

/** Serve a relay that forwards one request on a stream and resets it when asked. */
function forwardingRelay(simulation: Simulation) {
    // accept each upgrade with the tunnel protocol, recording what the client sends on the stream
    const answers: Frame[] = [];
    let reset: (() => void) | undefined;
    const listener = simulation.network.server("relay").http<undefined>({
        hostname: "relay.test",
        port: 80,
        fetch: (request) =>
            metadata(request) ?? {
                attachment: undefined,
                headers: { "sec-websocket-protocol": SESSION_FORMAT.protocol },
            },
        websocket: {
            message: (socket, message) => {
                // answer a session ping, then forward a request on a stream
                const frame = typeof message === "string" ? undefined : Frame.decode(message);
                if (frame?.type === FrameType.ping && frame.has(FrameFlag.syn)) {
                    const head = Head.request(new Request("http://machine.test/slow"));
                    void socket.send(
                        new Frame(FrameType.ping, FrameFlag.ack, 0, frame.value).encode(),
                    );
                    void socket.send(
                        new Frame(
                            FrameType.data,
                            FrameFlag.syn,
                            STREAM,
                            0,
                            Head.encode(head),
                        ).encode(),
                    );
                    reset = () =>
                        void socket.send(
                            new Frame(FrameType.window, FrameFlag.rst, STREAM).encode(),
                        );
                }
                // record what the client sends on the stream
                else if (frame?.stream === STREAM) {
                    answers.push(frame);
                }
            },
        },
    });

    return { url: `${listener.url.origin}/tunnel`, answers, reset: () => reset?.() };
}

/** Describe a warning the tunnel package recorded. */
function warning(event: string, attributes: Record<string, string>) {
    return {
        scope: "@destack/tunnel",
        event,
        severity: "WARN",
        attributes,
    };
}

/** Refuse a forwarded upgrade, which these tests never send. */
function refuseUpgrade(): never {
    throw new TypeError("the test forwards no upgrade");
}

test("refuse waiters after close", async () => {
    // dial a relay that never answers, as a machine with a token
    await using simulation = testSimulation();
    const statuses: TunnelStatus[] = [];
    const client = TunnelClient.open({
        url: async () => NOWHERE,
        machineId: MACHINE,
        token: async () => "token",
        fetch: async () => new Response(null, { status: 204 }),
        websocket: refuseUpgrade,
        renewed: () => {},
        changed: (status) => void statuses.push(status),
        environment: simulation.environment("machine"),
        retry: { initialInterval: 10, maximumInterval: 10 },
    });
    const waiting = refusal(client.opened());

    // refuse the caller waiting before the close, and one asking after it, never telling it open
    await client.close();
    expect([await waiting, await refusal(client.opened()), statuses]).toEqual([
        ["SERVICE_UNAVAILABLE", "CLIENT_UNAVAILABLE", "tunnel client is unavailable: closed"],
        ["SERVICE_UNAVAILABLE", "CLIENT_UNAVAILABLE", "tunnel client is unavailable: closed"],
        [],
    ]);
});

test("redial without tokens", async () => {
    // dial with a token the issuer refuses, asked for the resource the relay names
    await using simulation = testSimulation();
    const statuses: TunnelStatus[] = [];
    const audiences: PackageId[] = [];
    using telemetry = TestTelemetry.of(simulation.telemetry);
    const relay = silentRelay(simulation);
    const client = TunnelClient.open({
        url: async () => relay.url,
        machineId: MACHINE,
        token: async (audience) => {
            audiences.push(audience);
            throw new TypeError("the issuer is unreachable");
        },
        fetch: async () => new Response(null, { status: 204 }),
        websocket: refuseUpgrade,
        renewed: () => {},
        changed: (status) => void statuses.push(status),
        environment: simulation.environment("machine"),
        retry: { initialInterval: 10, maximumInterval: 10 },
    });

    // warn of each failed dial, then stop
    await simulation.until(() => telemetry.records().length === 2);
    await client.close();
    const failed = [
        warning("destack.tunnel.failed", {
            "destack.tunnel.reason": `dialing ${relay.url} failed: TypeError: the issuer is unreachable`,
        }),
    ];
    expect([telemetry.records(), statuses, audiences]).toEqual([
        [...failed, ...failed],
        [],
        [RELAY, RELAY],
    ]);
});

test("redial without a URL", async () => {
    // dial a relay whose URL fails to read once
    await using simulation = testSimulation();
    using telemetry = TestTelemetry.of(simulation.telemetry);
    const relay = silentRelay(simulation);
    let reads = 0;
    const client = TunnelClient.open({
        url: async () => {
            reads += 1;
            if (reads === 1) {
                throw new TypeError("the universe is unreachable");
            }

            return relay.url;
        },
        machineId: MACHINE,
        token: async () => {
            throw new TypeError("the issuer is unreachable");
        },
        fetch: async () => new Response(null, { status: 204 }),
        websocket: refuseUpgrade,
        renewed: () => {},
        changed: () => {},
        environment: simulation.environment("machine"),
        retry: { initialInterval: 10, maximumInterval: 10 },
    });

    // warn of the read, then of the dial
    await simulation.until(() => telemetry.records().length === 2);
    await client.close();
    expect(telemetry.records()).toEqual([
        warning("destack.tunnel.failed", {
            "destack.tunnel.reason":
                "reading the relay's URL failed: TypeError: the universe is unreachable",
        }),
        warning("destack.tunnel.failed", {
            "destack.tunnel.reason": `dialing ${relay.url} failed: TypeError: the issuer is unreachable`,
        }),
    ]);
});

test("drop silent relays", async () => {
    // dial a relay that accepts the upgrade and answers nothing after
    await using simulation = testSimulation();
    const statuses: TunnelStatus[] = [];
    using telemetry = TestTelemetry.of(simulation.telemetry);
    const relay = silentRelay(simulation);
    const client = TunnelClient.open({
        url: async () => relay.url,
        machineId: MACHINE,
        token: async () => "token",
        fetch: async () => new Response(null, { status: 204 }),
        websocket: refuseUpgrade,
        renewed: () => {},
        changed: (status) => void statuses.push(status),
        environment: simulation.environment("machine"),
        heartbeat: 20,
        retry: { initialInterval: 10, maximumInterval: 10 },
    });

    // dial again after the unanswered liveness probe drops the socket, and close while connected to a peer that never answers the close
    await simulation.until(() => relay.connections.length >= 2);
    await client.close();
    await simulation.until(() => relay.connections[1]?.closed !== undefined);

    // expect a probe on the first connection and a go-away on the second
    const ping = new Frame(FrameType.ping, FrameFlag.syn, 0).encode();
    const away = new Frame(FrameType.goAway, 0, 0, GoAwayCode.normal).encode();
    expect([relay.connections, telemetry.records(), statuses]).toEqual([
        [
            {
                protocols: `${SESSION_FORMAT.protocol}, ${REFUSAL_PROTOCOL}, destack.bearer.token`,
                messages: [ping, PING_MESSAGE],
                closed: WebSocketClosure.normal,
            },
            {
                protocols: `${SESSION_FORMAT.protocol}, ${REFUSAL_PROTOCOL}, destack.bearer.token`,
                messages: [ping, away],
                closed: WebSocketClosure.normal,
            },
        ],
        [
            warning("destack.tunnel.failed", {
                "destack.tunnel.reason": `${relay.url} closed with 1000 'the relay did not answer a probe'`,
            }),
        ],
        [],
    ]);
});

test("read any frame as an answer", async () => {
    // answer each probe with a session ping
    await using simulation = testSimulation();
    const relay = answeringRelay(simulation, {
        probe: new Frame(FrameType.ping, FrameFlag.syn, 0),
    });
    const client = TunnelClient.open({
        url: async () => relay.url,
        machineId: MACHINE,
        token: async () => "token",
        fetch: async () => new Response(null, { status: 204 }),
        websocket: refuseUpgrade,
        renewed: () => {},
        changed: () => {},
        environment: simulation.environment("machine"),
        heartbeat: 20,
        retry: { initialInterval: 10, maximumInterval: 10 },
    });

    // stay on the first connection for ten heartbeats
    await simulation.wait(client.opened());
    await simulation.sleep(200);
    const connections = relay.connections();
    await client.close();

    expect(connections).toBe(1);
});

test("end silent dials", async () => {
    // dial with a token that never arrives the first time
    await using simulation = testSimulation();
    using telemetry = TestTelemetry.of(simulation.telemetry);
    const relay = answeringRelay(simulation);
    let tokens = 0;
    const client = TunnelClient.open({
        url: async () => relay.url,
        machineId: MACHINE,
        token: async () => {
            tokens += 1;

            return tokens === 1 ? await new Promise<string>(() => {}) : "token";
        },
        fetch: async () => new Response(null, { status: 204 }),
        websocket: refuseUpgrade,
        renewed: () => {},
        changed: () => {},
        environment: simulation.environment("machine"),
        retry: { initialInterval: 1000, maximumInterval: 1000 },
    });

    // end the first dial at the minute, then open the tunnel with the next one
    await simulation.sleep(59_999);
    const before = telemetry.records();
    await simulation.sleep(1);
    const after = telemetry.records();
    await simulation.wait(client.opened());
    await client.close();

    expect({ before, after }).toEqual({
        before: [],
        after: [
            warning("destack.tunnel.failed", {
                "destack.tunnel.reason": `dialing ${relay.url} failed: TimeoutError: the relay did not answer the dial`,
            }),
        ],
    });
});

test("warn of refused tunnels", async () => {
    // dial a relay that refuses each upgrade, stating its failure on the refusal subprotocol
    await using simulation = testSimulation();
    const statuses: TunnelStatus[] = [];
    using telemetry = TestTelemetry.of(simulation.telemetry);
    const failure = JSON.stringify({ code: "UNAUTHORIZED", message: "token lapsed" });
    const listener = simulation.network.server("relay").http<undefined>({
        hostname: "relay.test",
        port: 80,
        fetch: (request) =>
            metadata(request) ?? {
                attachment: undefined,
                headers: { "sec-websocket-protocol": REFUSAL_PROTOCOL },
            },
        websocket: {
            open: (socket) => {
                void socket.send(failure);
                socket.close(WebSocketClosure.policy, "upgrade refused: TOKEN_LAPSED");
            },
            message: () => {},
        },
    });
    const url = `${listener.url.origin}/tunnel`;
    const client = TunnelClient.open({
        url: async () => url,
        machineId: MACHINE,
        token: async () => "token",
        fetch: async () => new Response(null, { status: 204 }),
        websocket: refuseUpgrade,
        renewed: () => {},
        changed: (status) => void statuses.push(status),
        environment: simulation.environment("machine"),
        retry: { initialInterval: 10, maximumInterval: 10 },
    });

    // warn of each refusal as stated, never of the close, and never open
    await simulation.until(() => telemetry.records().length === 2);
    await client.close();
    const refused = warning("destack.tunnel.refused", {
        "destack.tunnel.url": url,
        "destack.tunnel.detail": failure,
    });
    expect([telemetry.records(), statuses]).toEqual([[refused, refused], []]);
});

test("report tunnel state", async () => {
    // dial a relay that answers
    await using simulation = testSimulation();
    const statuses: TunnelStatus[] = [];
    const relay = answeringRelay(simulation);
    const client = TunnelClient.open({
        url: async () => relay.url,
        machineId: MACHINE,
        token: async () => "token",
        fetch: async () => new Response(null, { status: 204 }),
        websocket: refuseUpgrade,
        renewed: () => {},
        changed: (status) => void statuses.push(status),
        environment: simulation.environment("machine"),
        retry: { initialInterval: 10, maximumInterval: 10 },
    });

    // open the tunnel, drop it, open the next, then close the client
    await client.opened();
    relay.drop();
    await simulation.until(() => relay.connections() === 2 && statuses.length === 3);
    await client.close();
    expect(statuses).toEqual(["open", "dialing", "open"]);
});

test("skip dropped tunnels", async () => {
    // dial a relay that drops the first connection as it answers
    await using simulation = testSimulation();
    const statuses: TunnelStatus[] = [];
    const relay = answeringRelay(simulation, { dropped: 1 });
    const client = TunnelClient.open({
        url: async () => relay.url,
        machineId: MACHINE,
        token: async () => "token",
        fetch: async () => new Response(null, { status: 204 }),
        websocket: refuseUpgrade,
        renewed: () => {},
        changed: (status) => void statuses.push(status),
        environment: simulation.environment("machine"),
        retry: { initialInterval: 10, maximumInterval: 10 },
    });

    // open only the second tunnel
    await simulation.until(() => statuses.length === 1);
    const opened = [relay.connections(), statuses];
    await client.close();
    expect(opened).toEqual([2, ["open"]]);
});

test.for([
    ["the reset", (signal: AbortSignal): unknown => signal.reason, []],
    ["an abort", (): unknown => new DOMException("The operation was aborted.", "AbortError"), []],
    ["its own error", (): unknown => new Error("the handler broke"), ["the handler broke"]],
] as const)("leave requests the relay reset, failing with %s", async ([, failure, captured]) => {
    // dial a relay that forwards a request the machine fails once the request aborts
    await using simulation = testSimulation();
    using telemetry = TestTelemetry.of(simulation.telemetry);
    const relay = forwardingRelay(simulation);
    const forwarded = Promise.withResolvers<Request>();
    const left = Promise.withResolvers<unknown>();
    const client = TunnelClient.open({
        url: async () => relay.url,
        machineId: MACHINE,
        token: async () => "token",
        fetch: (request) => {
            // fail once the relay drops the stream
            forwarded.resolve(request);

            return new Promise<Response>((_, reject) => {
                request.signal.addEventListener("abort", () => {
                    left.resolve(request.signal.reason);
                    reject(failure(request.signal));
                });
            });
        },
        websocket: refuseUpgrade,
        renewed: () => {},
        changed: () => {},
        environment: simulation.environment("machine"),
        heartbeat: 1000,
        retry: { initialInterval: 10, maximumInterval: 10 },
    });

    // reset the stream while the machine answers, then close
    await simulation.wait(forwarded.promise);
    relay.reset();
    const reason = await simulation.wait(left.promise);
    await client.close();

    // answer nothing, capturing only the handler's own error
    const exceptions = telemetry.take().map((exception) => exception.message);
    expect([reason, relay.answers, exceptions]).toEqual([
        TunnelError.of("STREAM_UNAVAILABLE", "stream '2' is unavailable: reset by the peer"),
        [],
        captured,
    ]);
});
