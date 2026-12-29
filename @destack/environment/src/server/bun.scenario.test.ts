import { NDJSON_TYPE } from "../pipe/ndjson.ts";
import { expect, test } from "@destack/test";
import { BunNetwork } from "../network/bun.ts";
import { BunServer } from "./bun.ts";

/** The pause between two events, past Bun's 10 s idle timeout. */
const PAUSE_MILLISECONDS = 11_000;

/** The messages a socket sends, 48 MiB in all: three times Bun's 16 MiB buffer limit. */
const MESSAGE_COUNT = 48;

/** The bytes of each message: 1 MiB. */
const MESSAGE_BYTES = 1024 * 1024;

/** The pause between two counts of sent messages, 100 times one message on loopback. */
const SETTLE_MILLISECONDS = 200;

test("hold streams open", async () => {
    // stream two parts a pause apart, past the idle timeout, as the type asked for
    const encoder = new TextEncoder();
    const listener = BunServer.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) =>
            new Response(
                new ReadableStream({
                    async start(controller) {
                        controller.enqueue(encoder.encode("first\n"));
                        await Bun.sleep(PAUSE_MILLISECONDS);
                        controller.enqueue(encoder.encode("second\n"));
                        controller.close();
                    },
                }),
                { headers: { "content-type": request.headers.get("accept") ?? "" } },
            ),
    });

    // read an event stream and a stream of JSON lines in full
    try {
        const read = async (accept: string) =>
            (await fetch(listener.url, { headers: { accept } })).text();
        const streams = await Promise.all(["text/event-stream", NDJSON_TYPE].map(read));
        expect(streams).toEqual(["first\nsecond\n", "first\nsecond\n"]);
    } finally {
        await listener.stop(true);
    }
});

test("send past the buffer limit", async () => {
    // send every message as the socket opens, each after the previous one's buffer took it
    const sent = Promise.withResolvers<void>();
    const listener = BunServer.http<undefined>({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => ({ attachment: undefined }),
        websocket: {
            open: (socket) => {
                const sending = async () => {
                    for (let index = 0; index < MESSAGE_COUNT; index++) {
                        await socket.send(new Uint8Array(MESSAGE_BYTES).fill(index));
                    }
                };
                sending().then(sent.resolve, sent.reject);
            },
            message: () => {},
        },
    });

    // receive every message, reading each one's first byte
    try {
        const firsts: number[] = [];
        const received = Promise.withResolvers<void>();
        const socket = new WebSocket(listener.url.href.replace(/^http/u, "ws"));
        socket.binaryType = "arraybuffer";
        socket.addEventListener("message", (event: MessageEvent<ArrayBuffer>) => {
            firsts.push(new Uint8Array(event.data)[0] ?? -1);
            if (firsts.length === MESSAGE_COUNT) {
                received.resolve();
            }
        });
        await Promise.all([sent.promise, received.promise]);
        socket.close();

        expect(firsts).toEqual(Array.from({ length: MESSAGE_COUNT }, (_, index) => index));
    } finally {
        await listener.stop(true);
    }
});

test("wait for a paused client", async () => {
    // send every message as the socket opens, counting those its buffer took
    let count = 0;
    const listener = BunServer.http<undefined>({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => ({ attachment: undefined }),
        websocket: {
            open: (socket) => {
                const sending = async () => {
                    for (let index = 0; index < MESSAGE_COUNT; index++) {
                        await socket.send(new Uint8Array(MESSAGE_BYTES));
                        count++;
                    }
                };
                sending().catch(reportError);
            },
            message: () => {},
        },
    });

    // pause a forwarded socket at its first message
    try {
        const network = new BunNetwork({});
        const upgrade = new Request(listener.url, {
            headers: { upgrade: "websocket", connection: "Upgrade" },
        });
        const socket = network.forward(upgrade, listener.url.href.replace(/^http/u, "ws"));
        const received = Promise.withResolvers<void>();
        const paused = Promise.withResolvers<void>();
        let read = 0;
        socket.addEventListener("message", () => {
            read++;
            if (read === 1) {
                socket.pause();
                paused.resolve();
            } else if (read === MESSAGE_COUNT) {
                received.resolve();
            }
        });
        await paused.promise;

        // wait until the server sends nothing more
        let previous: number;
        do {
            previous = count;
            await Bun.sleep(SETTLE_MILLISECONDS);
        } while (count !== previous);

        // expect the server to wait, then to send the rest once the client reads again
        const isWaiting = count < MESSAGE_COUNT;
        socket.resume();
        await received.promise;
        socket.close();
        expect([isWaiting, read]).toEqual([true, MESSAGE_COUNT]);
    } finally {
        await listener.stop(true);
    }
});

test("discard sends once a socket closes", async () => {
    // send from the close handler, once the client closed the socket
    const outcome = Promise.withResolvers<string>();
    const listener = BunServer.http<undefined>({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => ({ attachment: undefined }),
        websocket: {
            message: () => {},
            close: (socket) => {
                socket.send("late").then(
                    () => outcome.resolve("discarded"),
                    (error: unknown) => outcome.resolve(String(error)),
                );
            },
        },
    });

    // open a socket, then close it
    try {
        const socket = new WebSocket(listener.url.href.replace(/^http/u, "ws"));
        const opened = Promise.withResolvers<void>();
        socket.addEventListener("open", () => opened.resolve());
        await opened.promise;
        socket.close();

        // expect the late send to settle without a refusal, as a WebSocket discards it
        expect(await outcome.promise).toEqual("discarded");
    } finally {
        await listener.stop(true);
    }
});

test("discard waiting sends once a socket closes", async () => {
    // send past the buffer limit, and tell when every send settles and the socket closes
    const sent = Promise.withResolvers<string>();
    const closed = Promise.withResolvers<void>();
    const listener = BunServer.http<undefined>({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => ({ attachment: undefined }),
        websocket: {
            open: (socket) => {
                const sending = async () => {
                    for (let index = 0; index < MESSAGE_COUNT; index++) {
                        await socket.send(new Uint8Array(MESSAGE_BYTES).fill(index));
                    }
                };
                sending().then(
                    () => sent.resolve("discarded"),
                    (error: unknown) => sent.resolve(String(error)),
                );
            },
            message: () => {},
            close: () => closed.resolve(),
        },
    });

    // close the socket on its first message, while the server waits for a drain
    try {
        const socket = new WebSocket(listener.url.href.replace(/^http/u, "ws"));
        socket.addEventListener("message", () => socket.close(), { once: true });
        await closed.promise;

        // expect the waiting sends to settle without a refusal
        expect(await sent.promise).toEqual("discarded");
    } finally {
        await listener.stop(true);
    }
});
