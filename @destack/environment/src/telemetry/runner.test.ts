import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { SpanStatusCode } from "@opentelemetry/api";
import { Failure } from "@destack/error";
import { SpanRunner } from "./runner.ts";

/** Fail with an error. */
function failing(error: Error): () => Promise<never> {
    return () => Promise.reject(error);
}

/** Yield one value, then wait until the signal aborts and fail with its reason. */
async function* waiting(signal: AbortSignal): AsyncGenerator<number> {
    yield 1;
    await new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

test("end streams their reader aborts or closes as closed by the reader", async () => {
    // follow two streams in spans: one its reader aborts, one its reader returns early
    await using simulation = testSimulation();
    const { telemetry } = simulation.environment("node");
    const run = SpanRunner.of(
        telemetry.tracers.getTracer("test"),
        telemetry.meters.getMeter("test"),
        telemetry,
    );
    const stopping = new AbortController();
    const aborted = await run("aborted", {}, () => waiting(stopping.signal));
    const iterator = aborted[Symbol.asyncIterator]();
    await iterator.next();
    const ending = iterator.next();
    stopping.abort();
    await ending.catch(() => undefined);
    const returned = await run("returned", {}, () => waiting(new AbortController().signal));
    await returned[Symbol.asyncIterator]().return?.(undefined);

    // read both as closed by their reader, a cancellation that fails neither
    const spans = simulation.telemetry.spans.map((span) => ({
        name: span.name,
        type: span.attributes["error.type"],
        status: span.status.code,
    }));
    expect(spans).toEqual([
        { name: "aborted", type: "CLIENT_CLOSED_REQUEST", status: SpanStatusCode.UNSET },
        { name: "returned", type: "CLIENT_CLOSED_REQUEST", status: SpanStatusCode.UNSET },
    ]);
});

test("fail spans by their own faults", async () => {
    // refuse and fail a call in a server span each, refuse one in an internal span and one to a client
    await using simulation = testSimulation();
    const { telemetry } = simulation.environment("node");
    const run = SpanRunner.of(
        telemetry.tracers.getTracer("test"),
        telemetry.meters.getMeter("test"),
        telemetry,
    );
    const missing = Failure.error(Failure.http("NOT_FOUND", "note 'groceries' not found"));
    const broken = Failure.error(Failure.http("INTERNAL_SERVER_ERROR", "the disk is gone"));
    await run("refused", {}, failing(missing), { kind: "server" }).catch(() => undefined);
    await run("broken", {}, failing(broken), { kind: "server" }).catch(() => undefined);
    await run("lookup", {}, failing(missing)).catch(() => undefined);
    await run("request", {}, failing(missing), { kind: "client" }).catch(() => undefined);

    // stop a client's call through its owner's abort, which fails it with a bare abort
    const stopping = new AbortController();
    stopping.abort();
    const stopped = new DOMException("The operation was aborted.", "AbortError");
    await run("stopped", {}, failing(stopped), { kind: "client", signal: stopping.signal }).catch(
        () => undefined,
    );

    // fail a client's call with a refusal that states its wait
    const starting = Failure.error({
        ...Failure.http("SERVICE_UNAVAILABLE", "the server is starting"),
        retryAfter: 1000,
    });
    await run("starting", {}, failing(starting), { kind: "client" }).catch(() => undefined);

    // lose the peer of a client's call and of a lasting one, and fail a server as unavailable
    const lost = Failure.error(Failure.http("SERVICE_UNAVAILABLE", "the socket closed"));
    await run("lost", {}, failing(lost), { kind: "client" }).catch(() => undefined);
    await run("dropped", {}, failing(lost), { kind: "client", isLasting: true }).catch(
        () => undefined,
    );
    await run("unavailable", {}, failing(lost), { kind: "server" }).catch(() => undefined);

    // expect the refusals unfailed with their type and message, the fault and the client's refused request failed,
    //  the stopped call unfailed as its owner's, the waiting and the lasting call unfailed with their message,
    //  and an exception on each but a client's lost peer
    const spans = simulation.telemetry.spans.map((span) => ({
        name: span.name,
        type: span.attributes["error.type"],
        message: span.attributes["destack.error.message"],
        status: span.status.code,
        exceptions: span.events.length,
    }));
    expect(spans).toEqual([
        {
            name: "refused",
            type: "NOT_FOUND",
            message: "note 'groceries' not found",
            status: SpanStatusCode.UNSET,
            exceptions: 1,
        },
        {
            name: "broken",
            type: "INTERNAL_SERVER_ERROR",
            message: undefined,
            status: SpanStatusCode.ERROR,
            exceptions: 1,
        },
        {
            name: "lookup",
            type: "NOT_FOUND",
            message: "note 'groceries' not found",
            status: SpanStatusCode.UNSET,
            exceptions: 1,
        },
        {
            name: "request",
            type: "NOT_FOUND",
            message: undefined,
            status: SpanStatusCode.ERROR,
            exceptions: 1,
        },
        {
            name: "stopped",
            type: "CLIENT_CLOSED_REQUEST",
            message: "The operation was aborted.",
            status: SpanStatusCode.UNSET,
            exceptions: 1,
        },
        {
            name: "starting",
            type: "SERVICE_UNAVAILABLE",
            message: "the server is starting",
            status: SpanStatusCode.UNSET,
            exceptions: 0,
        },
        {
            name: "lost",
            type: "SERVICE_UNAVAILABLE",
            message: undefined,
            status: SpanStatusCode.ERROR,
            exceptions: 0,
        },
        {
            name: "dropped",
            type: "SERVICE_UNAVAILABLE",
            message: "the socket closed",
            status: SpanStatusCode.UNSET,
            exceptions: 0,
        },
        {
            name: "unavailable",
            type: "SERVICE_UNAVAILABLE",
            message: undefined,
            status: SpanStatusCode.ERROR,
            exceptions: 1,
        },
    ]);
});

test("record work timed apart with its host time under a simulated clock", async () => {
    // record work that took 12 host milliseconds while the world's clock stood still
    await using simulation = testSimulation();
    const { telemetry } = simulation.environment("node");
    const run = SpanRunner.of(
        telemetry.tracers.getTracer("test"),
        telemetry.meters.getMeter("test"),
        telemetry,
    );
    run.record("compiled", { "test.size": 3 }, { start: 1000, end: 1000, elapsed: 12 });

    // keep the attributes and note the host's seconds
    const spans = simulation.telemetry.spans.map((span) => ({
        name: span.name,
        attributes: span.attributes,
    }));
    expect(spans).toEqual([
        { name: "compiled", attributes: { "test.size": 3, "destack.span.elapsed": 0.012 } },
    ]);
});
