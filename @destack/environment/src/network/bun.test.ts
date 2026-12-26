import { expect, onTestFinished, test, vi } from "@destack/test";
import { join } from "node:path";
import { BunEnvironment } from "../bun.ts";
import { BunNetwork } from "./bun.ts";
import { BunServer } from "../server/bun.ts";
import { testSimulation } from "@destack/test/world";

/** The host's network, with no proxy variables. */
const NETWORK = new BunNetwork({});

/** The time the simulation starts at. */
const START = Date.UTC(2026, 9, 24);

test("fetch over Unix sockets", async () => {
    // serve a greeting on a Unix socket in a temporary directory
    const { files, server } = BunEnvironment.system;
    const directory = await files.makeTemporaryDirectory("destack-unix-");
    const unix = join(directory, "listener.sock");
    const listener = server.http({ unix, fetch: () => new Response("hello") });

    // fetch it at any host, then through a simulation, which sends it to the host's socket
    try {
        const response = await NETWORK.fetch(new Request("http://localhost/"), { unix });
        const simulation = testSimulation({ seed: 1, start: START });
        const simulated = await simulation
            .environment("node")
            .network.fetch(new Request("http://localhost/"), { unix });
        expect([await response.text(), await simulated.text()]).toEqual(["hello", "hello"]);
    } finally {
        await listener.stop(true);
        await files.remove(directory, { recursive: true, force: true });
    }
});

test("refuse a request where nothing listens", async () => {
    // free a port, and name a socket nobody opened
    const listener = BunServer.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response(),
    });
    const { host } = listener.url;
    await listener.stop(true);
    const unix = "/tmp/destack-missing.sock";

    // read both refusals as the simulated network gives them
    const request = () => new Request(`http://${host}/`, { method: "POST", body: "hello" });
    const refusals = await Promise.all(
        [NETWORK.fetch(request()), NETWORK.fetch(request(), { unix })].map((response) =>
            response.catch((error: Error) => [error.message, "code" in error && error.code]),
        ),
    );
    expect(refusals).toEqual([
        [`connection refused: nothing listens at '${host}'`, "ConnectionRefused"],
        [`connection refused: nothing listens at '${unix}'`, "ConnectionRefused"],
    ]);
});

test("refuse an untraced handler's failure", async () => {
    // serve a handler that fails on an untraced server
    const failure = new TypeError("the database is gone");
    const reports = vi.spyOn(globalThis, "reportError").mockImplementation(() => {});
    onTestFinished(() => reports.mockRestore());
    const listener = BunServer.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => Promise.reject(failure),
    });
    onTestFinished(() => listener.stop(true));

    // expect our refusal without a trace, and one report
    const response = await NETWORK.fetch(new Request(listener.url));
    expect([response.status, await response.json(), reports.mock.calls]).toEqual([
        500,
        {
            defined: false,
            status: 500,
            code: "INTERNAL_SERVER_ERROR",
            reason: "INTERNAL_SERVER_ERROR",
            domain: "http",
            message: "internal server error",
        },
        [[failure]],
    ]);
});
