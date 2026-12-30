import { expect, onTestFinished, test, vi } from "@destack/test";
import { join } from "node:path";
import { BunEnvironment } from "../bun.ts";
import { BunNetwork } from "./bun.ts";
import { BunServer } from "../server/bun.ts";
import { testSimulation } from "@destack/test/world";
import { HostWebSocket, MemoryWebSocket } from "./websocket.ts";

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

/** Network whose hostname resolution is controlled by a fixed table. */
class TableNetwork extends BunNetwork {
    /** Map from hostname to resolved addresses. */
    readonly #table: Readonly<Record<string, readonly string[]>>;

    /** Open the network with a fixed resolution table. */
    constructor(table: Readonly<Record<string, readonly string[]>>) {
        super({});
        this.#table = table;
    }

    /** Return the table's addresses for a hostname. */
    override async resolve(hostname: string): Promise<readonly string[]> {
        return this.#table[hostname] ?? [];
    }
}

test("refuse WebSocket when hostname resolves to a private address", async () => {
    // resolve a public-looking name to loopback and spy on reportError
    const reports = vi.spyOn(globalThis, "reportError").mockImplementation(() => {});
    onTestFinished(() => reports.mockRestore());
    const network = new TableNetwork({ "internal.example": ["127.0.0.1"] });
    const socket = network.websocket("wss://internal.example/ws", [], { isPublicOnly: true });

    // wait for error and close events
    const events: string[] = [];
    const closed = new Promise<number>((resolve) => {
        socket.addEventListener("error", () => events.push("error"), { once: true });
        socket.addEventListener("close", (event) => {
            events.push("close");
            resolve(event.code);
        });
    });

    const code = await closed;
    const reported = reports.mock.calls.map(([error]) =>
        error instanceof Error ? error.message : String(error),
    );
    expect([events, code, socket.readyState, reported]).toEqual([["error", "close"], 1006, 3, []]);
});

test("pin public WebSocket to the checked address with original host and server name", async () => {
    // capture the pinned URL and TLS options passed to Bun's WebSocket constructor
    const calls: {
        readonly url: string;
        readonly host: string | undefined;
        readonly serverName: string | undefined;
    }[] = [];
    const OriginalWebSocket = globalThis.WebSocket;
    class CapturingWebSocket extends EventTarget {
        /** The pinned target URL passed to the WebSocket constructor. */
        readonly url: string;
        /** The negotiated subprotocol. */
        readonly protocol = "orpc";
        /** The socket state. */
        readyState = 1;
        /** The binary message format. */
        binaryType = "blob";

        /** Capture the pinned URL and TLS options, then emit open and two messages. */
        constructor(
            url: string,
            options?: {
                readonly headers?: Record<string, string>;
                readonly tls?: { readonly serverName?: string };
            },
        ) {
            super();
            this.url = url;
            calls.push({
                url,
                host: options?.headers?.["host"],
                serverName: options?.tls?.serverName,
            });
            setTimeout(() => {
                this.dispatchEvent(new Event("open"));
                this.dispatchEvent(new MessageEvent("message", { data: "hello" }));
                this.dispatchEvent(new MessageEvent("message", { data: "second" }));
            }, 0);
        }

        /** Accept outbound messages without sending. */
        send(): void {}

        /** Pause reading, satisfying Bun's WebSocket check. */
        pause(): void {}

        /** Resume reading, satisfying Bun's WebSocket check. */
        resume(): void {}

        /** Mark the socket closed and dispatch close. */
        close(): void {
            this.readyState = 3;
            this.dispatchEvent(new CloseEvent("close", { code: 1000, wasClean: true }));
        }
    }
    Object.defineProperty(globalThis, "WebSocket", {
        value: CapturingWebSocket,
        configurable: true,
        writable: true,
    });
    onTestFinished(() => {
        Object.defineProperty(globalThis, "WebSocket", {
            value: OriginalWebSocket,
            configurable: true,
            writable: true,
        });
    });

    // open a public-only WebSocket and verify once and signal options work via EventTarget
    const network = new TableNetwork({ "public.example": ["93.184.216.34"] });
    const socket = network.websocket("wss://public.example:8443/chat", "orpc", {
        isPublicOnly: true,
    });
    const receivedOnce: unknown[] = [];
    const receivedAll: unknown[] = [];
    const aborted = new AbortController();
    const secondReceived = Promise.withResolvers<void>();
    const opened = new Promise<void>((resolve) => {
        socket.addEventListener("open", () => resolve(), { once: true });
    });
    socket.addEventListener("message", (event) => receivedOnce.push(event.data), { once: true });
    socket.addEventListener(
        "message",
        (event) => {
            receivedAll.push(event.data);
            if (receivedAll.length === 2) {
                secondReceived.resolve();
            }
        },
        { signal: aborted.signal },
    );

    await opened;
    await secondReceived.promise;
    aborted.abort();

    expect([calls, receivedOnce, receivedAll, socket.protocol]).toEqual([
        [
            {
                url: "wss://93.184.216.34:8443/chat",
                host: "public.example:8443",
                serverName: "public.example",
            },
        ],
        ["hello"],
        ["hello", "second"],
        "orpc",
    ]);
});

test("close HostWebSocket before resolution finishes", async () => {
    // hold resolution open until after close() is called
    const pending = Promise.withResolvers<MemoryWebSocket>();
    const socket = new HostWebSocket("wss://slow.example/ws", () => pending.promise);
    const closed = new Promise<number>((resolve) => {
        socket.addEventListener("close", (event) => resolve(event.code), { once: true });
    });

    // close before resolution completes and verify close fires immediately
    socket.close();
    const code = await closed;

    // resolve later and verify the inner socket is closed immediately
    const innerClosed = Promise.withResolvers<boolean>();
    const inner = new MemoryWebSocket(
        "wss://slow.example/ws",
        () => {},
        () => {
            innerClosed.resolve(true);
        },
    );
    pending.resolve(inner);
    const isInnerClosed = await innerClosed.promise;

    expect([code, socket.readyState, isInnerClosed]).toEqual([1000, 3, true]);
});
