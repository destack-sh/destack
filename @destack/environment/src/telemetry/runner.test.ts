import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { SpanRunner } from "./runner.ts";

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

    // read both as closed by their reader
    const spans = simulation.telemetry.spans.map((span) => ({
        name: span.name,
        type: span.attributes["error.type"],
        message: span.status.message,
    }));
    expect(spans).toEqual([
        { name: "aborted", type: "CLIENT_CLOSED_REQUEST", message: "the reader closed the stream" },
        {
            name: "returned",
            type: "CLIENT_CLOSED_REQUEST",
            message: "the reader closed the stream",
        },
    ]);
});
