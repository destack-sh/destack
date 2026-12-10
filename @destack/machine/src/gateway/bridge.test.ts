import { BearerProtocol } from "@destack/environment";
import { SOCKET_HEADER, SocketAcceptance } from "@destack/object/workload";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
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
