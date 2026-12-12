import { expect, test } from "@destack/test";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { testSimulation } from "@destack/test/world";
import { Network } from "./network.ts";
import { HttpTransport } from "./transport.ts";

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
