import { SpanRunner } from "../telemetry/runner.ts";
import { SpanPath } from "../telemetry/span.ts";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { FileSystemError } from "./error.ts";

test("total file work in spans", async () => {
    // read, write and lock in a span, one read missing its file
    await using simulation = testSimulation();
    const node = simulation.environment("node");
    const { files, telemetry } = node;
    const directory = await files.makeTemporaryDirectory("instrumented-");
    const path = files.join(directory, "notes.txt");
    const run = SpanRunner.of(
        telemetry.tracers.getTracer("test"),
        telemetry.meters.getMeter("test"),
        telemetry,
    );
    const { totals, isMissing } = await run("work", {}, async () => {
        await files.writeTextFile(path, "pinned");
        await files.readTextFile(path);
        await files.stat(path);
        await files.readDirectory(directory, { recursive: true });
        const refusal = await files
            .readTextFile(files.join(directory, "missing"))
            .catch((error: unknown) => error);
        const lock = await files.lock(files.join(directory, "lock"), "exclusive");
        await lock.close();

        return {
            totals: SpanPath.totals(telemetry.context.active()),
            isMissing: FileSystemError.is(refusal, "FILE_NOT_FOUND"),
        };
    });

    // expect each kind counted, the failed read too, timed in milliseconds, and no file spans
    const kinds = Object.fromEntries(
        Object.entries(totals).map(([name, value]) => [
            name,
            name.endsWith(".elapsed") ? typeof value : value,
        ]),
    );
    const spans = simulation.telemetry.spans.filter((span) =>
        span.name.startsWith("destack.file."),
    );
    expect({ kinds, isMissing, spans }).toEqual({
        kinds: {
            "destack.file.write.count": 1,
            "destack.file.write.elapsed": "number",
            "destack.file.read.count": 4,
            "destack.file.read.elapsed": "number",
            "destack.file.lock.count": 1,
            "destack.file.lock.elapsed": "number",
        },
        isMissing: true,
        spans: [],
    });
});
