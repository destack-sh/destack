import {
    BearerProtocol,
    type RelaySocket,
    REQUEST_TIMEOUT_MILLISECONDS,
    type ServerSocket,
    UpgradeSocket,
} from "@destack/environment";
import { Failure } from "@destack/error";
import { CallError, ObjectError } from "@destack/object";
import {
    SOCKET_HEADER,
    SOCKET_INSTANCE_HEADER,
    SocketAcceptance,
    SocketMessage,
} from "@destack/object/workload";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { MachineError } from "../error/index.ts";
import { SocketBridge } from "./bridge.ts";

test("forward a socket with its upgrade's headers, its token as a subprotocol", async () => {
    // record the head of each upgrade the other origin accepts
    await using simulation = testSimulation();
    const heads: (string | null)[][] = [];
    simulation.network.server("machine").http({
        hostname: "machine.test",
        port: 443,
        fetch: (request) => {
            const names = ["forwarded", "origin", "authorization", "sec-websocket-protocol"];
            heads.push(names.map((name) => request.headers.get(name)));

            return { attachment: undefined, headers: { "sec-websocket-protocol": "orpc" } };
        },
        websocket: { open: () => undefined, message: () => undefined, close: () => undefined },
    });

    // forward a page's upgrade for a name to the machine's endpoint, as a relay does
    const bridge = new SocketBridge(
        { answer: async () => new Response(null, { status: 204 }) },
        simulation.environment("relay"),
    );
    const upgrade = new Request("https://machine.test/connect", {
        headers: {
            upgrade: "websocket",
            connection: "Upgrade",
            forwarded: "host=notes.example.test;proto=https",
            origin: "https://notes.example.test",
            authorization: "Bearer token-1",
            "sec-websocket-protocol": "orpc",
        },
    });
    const answer = await bridge.forward(upgrade);

    // expect the name, the page's origin and the token as a subprotocol at the machine, and the client accepted
    const accepted = SocketAcceptance.parse(
        JSON.parse(answer.headers.get(SOCKET_HEADER) ?? "null"),
    );
    expect([heads, answer.status, accepted.protocol]).toEqual([
        [
            [
                "host=notes.example.test;proto=https",
                "https://notes.example.test",
                null,
                `orpc, ${BearerProtocol.write("token-1")}`,
            ],
        ],
        200,
        "orpc",
    ]);
});

test("name the target and close event of a refused socket", async () => {
    // refuse every upgrade at the other origin
    await using simulation = testSimulation();
    simulation.network.server("machine").http({
        hostname: "machine.test",
        port: 443,
        fetch: () => new Response("upgrade refused", { status: 403 }),
        websocket: { open: () => undefined, message: () => undefined, close: () => undefined },
    });

    // forward an upgrade there
    const bridge = new SocketBridge(
        { answer: async () => new Response(null, { status: 204 }) },
        simulation.environment("relay"),
    );
    const upgrade = new Request("https://machine.test/connect?scope=space-1", {
        headers: { upgrade: "websocket", connection: "Upgrade" },
    });
    const answer = await bridge.forward(upgrade);

    // expect the refusal to name the full target and how its socket closed
    const failure = await Failure.read(answer);
    expect([answer.status, failure.reason, failure.message]).toEqual([
        502,
        "TARGET_UNREACHABLE",
        "could not open a socket to 'wss://machine.test/connect?scope=space-1': closed with 1006 ''",
    ]);

    // expect a record of the headers the refused upgrade sent
    const refused = simulation.telemetry.logs
        .filter((record) => record.eventName === "destack.bridge.refused")
        .map((record) => record.attributes);
    expect(refused).toEqual([
        {
            "url.full": "wss://machine.test/connect?scope=space-1",
            "destack.websocket.close.code": 1006,
            "destack.bridge.headers.size": 33,
            "destack.bridge.header.largest": "connection",
            "destack.bridge.header.largest.size": 17,
        },
    ]);
});

test("refuse a socket as the other origin does", async () => {
    // refuse every upgrade at the other origin, as a server of the Workers runtime does
    await using simulation = testSimulation();
    const environment = simulation.environment("relay");
    const refusal = ObjectError.of("STORE_FORMAT_UNSUPPORTED", "store format is not supported");
    const send = async () =>
        Object.assign(CallError.response(refusal, environment.telemetry), { webSocket: null });
    const bridge = new SocketBridge(
        { answer: async () => new Response(null, { status: 204 }) },
        { ...environment, network: { ...environment.network, ...UpgradeSocket.network(send) } },
    );

    // forward an upgrade there
    const answer = await bridge.forward(
        new Request("https://machine.test/connect", {
            headers: { upgrade: "websocket", connection: "Upgrade" },
        }),
    );

    // expect its reason in the answer and in the log
    const { reason, message } = await Failure.read(answer);
    const logged = simulation.telemetry.logs
        .filter((record) => record.eventName === "destack.bridge.refused")
        .map((record) => record.attributes["error.message"]);
    expect({ status: answer.status, reason, message, logged }).toEqual({
        status: 501,
        reason: "STORE_FORMAT_UNSUPPORTED",
        message: "store format is not supported",
        logged: ["store format is not supported"],
    });
});

test("forward each end's close code and reason across the bridge", async () => {
    // accept upgrades at the other origin, keeping each socket and recording each close
    await using simulation = testSimulation();
    const servers: ServerSocket<undefined>[] = [];
    const closes: [number, string][] = [];
    simulation.network.server("machine").http({
        hostname: "machine.test",
        port: 443,
        fetch: () => ({ attachment: undefined, headers: { "sec-websocket-protocol": "orpc" } }),
        websocket: {
            open: (socket) => void servers.push(socket),
            message: () => undefined,
            close: (_socket, code, reason) => void closes.push([code, reason]),
        },
    });

    // bridge two upgrades, taking the close each delivers to its client
    const delivered = Promise.withResolvers<Awaited<ReturnType<typeof SocketMessage.closed>>>();
    const bridge = new SocketBridge(
        {
            answer: async (_instance, request) => {
                if (request.method === "DELETE") {
                    delivered.resolve(await SocketMessage.closed(request));
                }

                return new Response(null, { status: 204 });
            },
        },
        simulation.environment("relay"),
    );
    const first = await bridge.forward(upgradeRequest());
    const second = await bridge.forward(upgradeRequest());
    const instance = present(second.headers.get(SOCKET_INSTANCE_HEADER), "the second bridge");
    await openClient(bridge, first);
    await openClient(bridge, second);

    // close the first at the other origin, and the second at its client
    present(servers[0], "the first socket").close(4001, "moved");
    await bridge.receive(instance, new Request("http://bridge", SocketMessage.close(4002, "left")));
    await simulation.idle();

    // expect the other origin's close at the client, and both closes at the other origin
    expect([first.status, await delivered.promise, closes]).toEqual([
        200,
        { code: 4001, reason: "moved" },
        [
            [4001, "moved"],
            [4002, "left"],
        ],
    ]);
});

test("relay what the other end sends before its client opened", async () => {
    // send a message and close at the other origin as soon as it opens
    await using simulation = testSimulation();
    simulation.network.server("machine").http({
        hostname: "machine.test",
        port: 443,
        fetch: () => ({ attachment: undefined, headers: { "sec-websocket-protocol": "orpc" } }),
        websocket: {
            open: (socket) => {
                void socket.send("refused");
                socket.close(4001, "moved");
            },
            message: () => undefined,
            close: () => undefined,
        },
    });

    // bridge an upgrade, opening its client's socket only after both arrived
    const received: unknown[] = [];
    const closed = Promise.withResolvers<void>();
    const bridge = new SocketBridge(
        {
            answer: async (_instance, request) => {
                if (request.method === "DELETE") {
                    received.push(await SocketMessage.closed(request));
                    closed.resolve();
                } else {
                    received.push(await SocketMessage.read(request));
                }

                return new Response(null, { status: 204 });
            },
        },
        simulation.environment("relay"),
    );
    const answer = await bridge.forward(upgradeRequest());
    await simulation.idle();
    const early = [...received];
    await openClient(bridge, answer);
    await closed.promise;

    expect([early, received]).toEqual([[], ["refused", { code: 4001, reason: "moved" }]]);
});

test("close the other end of a client that never opened", async () => {
    // accept upgrades at the other origin, recording each close
    await using simulation = testSimulation();
    const closes: [number, string][] = [];
    simulation.network.server("machine").http({
        hostname: "machine.test",
        port: 443,
        fetch: () => ({ attachment: undefined, headers: { "sec-websocket-protocol": "orpc" } }),
        websocket: {
            open: () => undefined,
            message: () => undefined,
            close: (_socket, code, reason) => void closes.push([code, reason]),
        },
    });

    // bridge two upgrades, opening the client's socket of the second alone
    const bridge = new SocketBridge(
        { answer: async () => new Response(null, { status: 204 }) },
        simulation.environment("relay"),
    );
    await bridge.forward(upgradeRequest());
    await openClient(bridge, await bridge.forward(upgradeRequest()));

    // expect one close once the upgrade's time passed
    await simulation.sleep(REQUEST_TIMEOUT_MILLISECONDS);
    expect(closes).toEqual([[1000, "the client's socket never opened"]]);
});

test("pause the other end while its client reads nothing", async () => {
    // send four messages of 400 KB from the other origin, then close
    await using simulation = testSimulation();
    const messages = ["a", "b", "c", "d"].map((letter) => letter.repeat(400 * 1024));
    simulation.network.server("machine").http({
        hostname: "machine.test",
        port: 443,
        fetch: () => ({ attachment: undefined, headers: { "sec-websocket-protocol": "orpc" } }),
        websocket: {
            open: (socket) => {
                messages.forEach((message) => void socket.send(message));
                socket.close(4001, "moved");
            },
            message: () => undefined,
            close: () => undefined,
        },
    });

    // bridge an upgrade to a client that reads nothing yet
    const reading = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const received: unknown[] = [];
    const environment = simulation.environment("relay");
    const sockets: RelaySocket[] = [];
    const forward = (upgrade: Request, url: string) => {
        const socket = environment.network.forward(upgrade, url);
        sockets.push(socket);

        return socket;
    };
    const bridge = new SocketBridge(
        {
            answer: async (_instance, request) => {
                await reading.promise;
                if (request.method === "DELETE") {
                    received.push(await SocketMessage.closed(request));
                    closed.resolve();
                } else {
                    received.push(await SocketMessage.read(request));
                }

                return new Response(null, { status: 204 });
            },
        },
        { ...environment, network: { ...environment.network, forward } },
    );
    await openClient(bridge, await bridge.forward(upgradeRequest()));
    await simulation.until(() => sockets[0]?.isPaused === true);

    // read at the client, and expect every message and the close in order on a resumed socket
    reading.resolve();
    await closed.promise;
    expect([received, sockets[0]?.isPaused]).toEqual([
        [...messages, { code: 4001, reason: "moved" }],
        false,
    ]);
});

test("answer a refused call with a credential of its own over the bridge", async () => {
    // accept upgrades at the other origin, recording each message
    await using simulation = testSimulation();
    const messages: unknown[] = [];
    simulation.network.server("machine").http({
        hostname: "machine.test",
        port: 443,
        fetch: () => ({ attachment: undefined, headers: { "sec-websocket-protocol": "orpc" } }),
        websocket: {
            open: () => undefined,
            message: (_socket, message) => void messages.push(message),
            close: () => undefined,
        },
    });

    // bridge an upgrade that refuses to sign each call, recording what its client receives
    const answers: unknown[] = [];
    const bridge = new SocketBridge(
        {
            answer: async (_instance, request) => {
                answers.push(await SocketMessage.read(request));

                return new Response(null, { status: 204 });
            },
        },
        simulation.environment("relay"),
    );
    const refused = MachineError.of("SESSION_UNAUTHENTICATED", "authentication required: ended");
    const opened = await bridge.forward(upgradeRequest(), async () => {
        throw refused;
    });
    const instance = present(opened.headers.get(SOCKET_INSTANCE_HEADER), "the bridge");

    // send a call with a credential of its own, then one without
    const send = (headers: Readonly<Record<string, string>>) => {
        const frame = JSON.stringify({ ["i"]: "1", ["p"]: { ["h"]: headers } });

        return bridge.receive(instance, new Request("http://bridge", SocketMessage.request(frame)));
    };
    await send({ authorization: "Bearer other" });
    await expect(send({})).rejects.toBe(refused);
    await simulation.idle();

    // expect the first call's refusal at its client, and no call at the other origin
    const answer = {
        ["s"]: 401,
        ["b"]: { json: present(CallError.of(refused), "the call error").toJSON() },
    };
    expect({ answers, messages }).toEqual({
        answers: [JSON.stringify({ ["i"]: "1", ["p"]: answer })],
        messages: [],
    });
});

/** Tell a bridge that the host opened the client's socket of its answer. */
async function openClient(bridge: SocketBridge, answer: Response): Promise<void> {
    const instance = present(answer.headers.get(SOCKET_INSTANCE_HEADER), "the bridge");
    await bridge.receive(instance, new Request("http://bridge", { method: "PUT" }));
}

/** Build an upgrade to the other origin's socket. */
function upgradeRequest(): Request {
    return new Request("https://machine.test/connect", {
        headers: { upgrade: "websocket", connection: "Upgrade", "sec-websocket-protocol": "orpc" },
    });
}
