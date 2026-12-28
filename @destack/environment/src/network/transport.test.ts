import { expect, onTestFinished, test, vi } from "@destack/test";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { testSimulation } from "@destack/test/world";
import { Network } from "./network.ts";
import { HttpTransport } from "./transport.ts";
import { HttpServer } from "../server/http.ts";
import { Deadline, REQUEST_TIMEOUT_MILLISECONDS, TIMEOUT_HEADER } from "../clock/deadline.ts";

/** Name a span's end of a call. */
function kindOf(kind: SpanKind): string {
    return kind === SpanKind.CLIENT ? "client" : "server";
}

test("trace requests at both ends", async () => {
    // serve a path back, a missing one as not found, and a starting and a broken one as unavailable
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 0, 1) });
    const server = simulation.environment("server");
    server.server.http({
        hostname: "server.test",
        port: 443,
        fetch: (request) => {
            const { pathname } = new URL(request.url);
            const answers: Record<string, ResponseInit> = {
                "/missing": { status: 404 },
                "/starting": { status: 503, headers: { "retry-after": "1" } },
                "/broken": { status: 503 },
            };

            return new Response(pathname, answers[pathname] ?? { status: 200 });
        },
    });
    const { network } = simulation.environment("client");
    for (const path of ["/found", "/missing", "/starting", "/broken"]) {
        await simulation.wait(network.fetch(new Request(`https://server.test${path}`)));
    }

    // read each span's kind, status and parent's kind, and the durations' counts by status
    const spans = simulation.telemetry.spans;
    const kinds = new Map(spans.map((span) => [span.spanContext().spanId, kindOf(span.kind)]));
    const traced = spans.map((span) => ({
        name: span.name,
        kind: kindOf(span.kind),
        status: span.attributes["http.response.status_code"],
        error: span.attributes["error.type"],
        failed: span.status.code === SpanStatusCode.ERROR,
        parent:
            span.parentSpanContext === undefined
                ? "none"
                : kinds.get(span.parentSpanContext.spanId),
    }));
    const counts = Object.fromEntries(
        Object.entries(await simulation.telemetry.counts()).filter(([key]) =>
            key.endsWith(".count"),
        ),
    );

    // expect a server span inside each client span, the missing path a client error alone,
    //  and an unavailable answer failing both ends unless it states a wait
    const found = { name: "GET", status: 200, error: undefined, failed: false };
    const missing = { name: "GET", status: 404 };
    const starting = { name: "GET", status: 503, error: "503", failed: false };
    const broken = { name: "GET", status: 503, error: "503", failed: true };
    expect({ traced, counts }).toEqual({
        traced: [
            { ...found, kind: "server", parent: "client" },
            { ...found, kind: "client", parent: "none" },
            { ...missing, kind: "server", error: undefined, failed: false, parent: "client" },
            { ...missing, kind: "client", error: "404", failed: true, parent: "none" },
            { ...starting, kind: "server", parent: "client" },
            { ...starting, kind: "client", parent: "none" },
            { ...broken, kind: "server", parent: "client" },
            { ...broken, kind: "client", parent: "none" },
        ],
        counts: {
            "http.client.request.duration.count": 4,
            "http.server.request.duration.count": 4,
        },
    });
});

test("refuse a failed handler's request with its trace", async () => {
    // serve a handler that fails, listening to the errors reported
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 0, 1) });
    const failure = new TypeError("the database is gone");
    simulation.environment("server").server.http({
        hostname: "server.test",
        port: 443,
        fetch: () => Promise.reject(failure),
    });
    const reports = vi.spyOn(globalThis, "reportError").mockImplementation(() => {});
    onTestFinished(() => reports.mockRestore());
    const { network } = simulation.environment("client");
    const response = await simulation.wait(network.fetch(new Request("https://server.test/")));
    const body: unknown = await response.json();

    // expect a refusal that hides the error and gives the trace, a failed span and one report
    const server = simulation.telemetry.spans.find((span) => span.kind === SpanKind.SERVER);
    expect({
        status: response.status,
        body,
        failed: server?.status.code === SpanStatusCode.ERROR,
        reported: reports.mock.calls,
    }).toEqual({
        status: 500,
        body: {
            defined: false,
            status: 500,
            code: "INTERNAL_SERVER_ERROR",
            reason: "INTERNAL_SERVER_ERROR",
            domain: "http",
            message: "internal server error",
            data: { traceId: server?.spanContext().traceId },
        },
        failed: true,
        reported: [[failure]],
    });
});

test("report unknown methods as _OTHER", async () => {
    // serve anything, then send a WebDAV method across the world
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 0, 1) });
    simulation.environment("server").server.http({
        hostname: "server.test",
        port: 443,
        fetch: () => new Response(null, { status: 207 }),
    });
    const { network } = simulation.environment("client");
    await simulation.wait(
        network.fetch(new Request("https://server.test/notes", { method: "PROPFIND" })),
    );

    // read each end's span name and method
    const methods = simulation.telemetry.spans.map((span) => [
        span.name,
        span.attributes["http.request.method"],
    ]);
    expect(methods).toEqual([
        ["_OTHER", "_OTHER"],
        ["_OTHER", "_OTHER"],
    ]);
});

test("propagate trace headers selectively", async () => {
    // trace a page's network and a server's, each noting the trace header it sends
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 0, 1) });
    const { telemetry } = simulation.environment("client");
    const sent: boolean[] = [];
    const fetch = (request: Request) => {
        sent.push(request.headers.has("traceparent"));

        return Promise.resolve(new Response("ok"));
    };
    const page = new HttpTransport(
        { ...Network.system, origin: "https://page.test", fetch },
        telemetry,
    );
    const server = new HttpTransport({ ...Network.system, fetch }, telemetry);

    // fetch the page's origin and another from the page, then the other from the server
    await page.fetch(new Request("https://page.test/own"));
    await page.fetch(new Request("https://other.test/catalog.json"));
    await server.fetch(new Request("https://other.test/catalog.json"));

    // expect the page to keep its trace from the other origin, which a preflight would refuse
    expect(sent).toEqual([true, false, true]);
});

test("send deadlines to servers", async () => {
    // answer the time left on the deadline each request runs under
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 0, 1) });
    const server = simulation.environment("server");
    server.server.http({
        hostname: "server.test",
        port: 443,
        fetch: () => {
            const deadline = Deadline.get(server.telemetry.context.active());

            return new Response(String(deadline?.remaining()));
        },
    });

    // fetch under a 2 s deadline, without one, and with a timeout past the server's
    const { network, telemetry, clock } = simulation.environment("client");
    const within = Deadline.set(telemetry.context.active(), Deadline.after(2000, clock));
    const read = async (response: Promise<Response>) => (await simulation.wait(response)).text();
    const url = "https://server.test/";
    const answers = [
        await read(telemetry.context.with(within, () => network.fetch(new Request(url)))),
        await read(network.fetch(new Request(url))),
        await read(network.fetch(new Request(url, { headers: { [TIMEOUT_HEADER]: "90000" } }))),
    ];

    // expect a share of the caller's time left, else the server's request timeout, at most that
    expect(answers.map(Number)).toEqual([
        1800,
        REQUEST_TIMEOUT_MILLISECONDS,
        REQUEST_TIMEOUT_MILLISECONDS,
    ]);
});

test("stop fetches at the deadline", async () => {
    // serve nothing back
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 0, 1) });
    const server = simulation.environment("server");
    server.server.http({
        hostname: "server.test",
        port: 443,
        fetch: () => new Promise<Response>(() => {}),
    });

    // fetch under a 1 s deadline
    const { network, telemetry, clock } = simulation.environment("client");
    const within = Deadline.set(telemetry.context.active(), Deadline.after(1000, clock));
    const fetched = telemetry.context.with(within, () =>
        network.fetch(new Request("https://server.test/")),
    );
    const error = await simulation.wait(fetched).catch((caught: unknown) => caught);

    expect([
        error instanceof Error ? error.name : undefined,
        error instanceof Error ? error.message : undefined,
        clock.now() - Date.UTC(2026, 0, 1),
    ]).toEqual(["TimeoutError", "GET https://server.test/ timed out", 1000]);
});

test("hear from a server why the one behind it is down", async () => {
    // serve one server that keeps starting, and one that answers nothing
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 0, 1) });
    const behind = simulation.environment("behind");
    behind.server.http({ hostname: "starting.test", port: 443, fetch: () => answerStarting(0) });
    behind.server.http({
        hostname: "silent.test",
        port: 443,
        fetch: () => new Promise<Response>(() => {}),
    });

    // serve one in front that waits for them within its request's deadline, then answers why
    const front = simulation.environment("front");
    front.server.http({
        hostname: "front.test",
        port: 443,
        fetch: async (request) => {
            const name = new URL(request.url).pathname.slice(1);
            const send = () => front.network.fetch(new Request(`https://${name}.test/`));
            const deadline = Deadline.request(front.telemetry.context.active(), front.clock);

            return await HttpTransport.wait(send, front.clock, deadline.at).then(
                ({ status }) => new Response(`${name}: ${status}`),
                (error: unknown) =>
                    new Response(`${name}: ${error instanceof Error ? error.name : "unknown"}`),
            );
        },
    });

    // ask for both under a request's deadline
    const { network, telemetry, clock } = simulation.environment("client");
    const ask = async (name: string) => {
        const context = telemetry.context.active();
        const within = Deadline.set(context, Deadline.request(context, clock));
        const url = `https://front.test/${name}`;
        const response = telemetry.context.with(within, () => network.fetch(new Request(url)));

        return await (await simulation.wait(response)).text();
    };

    // expect both reasons before the client's own deadline passes
    expect([await ask("starting"), await ask("silent")]).toEqual([
        "starting: 503",
        "silent: TimeoutError",
    ]);
});

test("roundtrip wait headers", () => {
    // write a wait of one and a half seconds
    const stated = new Headers();
    HttpServer.retryAfter(stated, 1500);

    // round the wait up to two seconds, read a date as the wait until it, and nothing for any other value
    const now = Date.parse("Wed, 21 Oct 2026 07:28:00 GMT");
    const read = (value?: string) =>
        HttpTransport.retryAfter(
            { headers: new Headers(value === undefined ? {} : { "retry-after": value }) },
            now,
        );
    expect([
        stated.get("retry-after"),
        HttpTransport.retryAfter({ headers: stated }, now),
        read("Wed, 21 Oct 2026 07:28:30 GMT"),
        read("Wed, 21 Oct 2026 07:27:00 GMT"),
        read(),
        read("soon"),
        read("Mon, 99 Foo 2026 99:99:99 GMT"),
    ]).toEqual(["2", 2000, 30_000, 0, undefined, undefined, undefined]);
});

test("retry while starting", async () => {
    // expect the served answer within the deadline, and the starting one once the next wait reaches it
    expect([await waitUntil(5000), await waitUntil(2000), await waitUntil(1500)]).toEqual([
        [200, 3, 2000],
        [503, 2, 1000],
        [503, 2, 1000],
    ]);
});

/** Answer a request as a server starting for its first two attempts, then as serving. */
function answerStarting(attempt: number): Response {
    return attempt < 2
        ? new Response(null, { status: 503, headers: { "retry-after": "1" } })
        : new Response("served");
}

/** Wait on the starting server until a deadline, reading the answer, attempts and time passed. */
async function waitUntil(deadline: number): Promise<number[]> {
    // advance the clock by each wait
    let now = 0;
    let attempts = 0;
    const clock = {
        now: () => now,
        sleep: async (milliseconds: number) => void (now += milliseconds),
    };
    const response = await HttpTransport.wait(
        async () => answerStarting(attempts++),
        clock,
        deadline,
    );

    return [response.status, attempts, now];
}
