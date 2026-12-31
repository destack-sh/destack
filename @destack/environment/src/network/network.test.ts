import { Failure } from "@destack/error";
import { expect, test } from "@destack/test";
import { BunEnvironment } from "../bun.ts";
import { Network } from "./network.ts";

test("stream bodies until abort", async () => {
    // serve a body that sends a chunk and never ends
    const { server } = BunEnvironment.system;
    const listener = server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    start: (controller) => controller.enqueue(new TextEncoder().encode("first")),
                }),
                { status: 202, headers: { "x-stream": "open" } },
            ),
    });

    // read the first chunk, then abort the request and read again
    try {
        const aborting = new AbortController();
        const response = await Network.browser("http://localhost").fetch(
            new Request(listener.url, { signal: aborting.signal }),
        );
        if (response.body === null) {
            throw new TypeError("the response has no body");
        }
        const reader = response.body.getReader();
        const first = await reader.read();
        aborting.abort();
        const next = await reader.read().then(
            () => "read",
            (error: unknown) => (error instanceof Error ? error.name : String(error)),
        );

        // expect the status, headers and URL kept, and the read after the abort to fail
        expect({
            url: response.url,
            status: response.status,
            header: response.headers.get("x-stream"),
            first: new TextDecoder().decode(first.value),
            next,
        }).toEqual({
            url: listener.url.href,
            status: 202,
            header: "open",
            first: "first",
            next: "AbortError",
        });
    } finally {
        await listener.stop(true);
    }
});

test("read a closed peer as unavailable in the browser's fetch", async () => {
    // serve on a free port, then close it
    const { server } = BunEnvironment.system;
    const listener = server.http({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const { url } = listener;
    await listener.stop();

    // fetch it, reading the refusal as its caller does
    const refusal = await Network.browser("http://localhost")
        .fetch(new Request(url))
        .then(
            () => {
                throw new TypeError("the closed peer answered");
            },
            (error: unknown) => Failure.of(error),
        );

    expect([refusal.reason, refusal.code, Failure.isTransient(refusal)]).toEqual([
        "FETCH_UNAVAILABLE",
        "SERVICE_UNAVAILABLE",
        true,
    ]);
});
