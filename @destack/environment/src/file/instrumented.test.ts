import { SpanRunner } from "../telemetry/runner.ts";
import { SpanPath } from "../telemetry/span.ts";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { SpanStatusCode } from "@opentelemetry/api";
import { FileSystemError } from "./error.ts";

test("count file operations in spans", async () => {
    // write a file, read it back, read its status and list its directory in a span, then walk the directory
    await using simulation = testSimulation();
    const node = simulation.environment("node");
    const { files } = node;
    const directory = await files.makeTemporaryDirectory("instrumented-");
    const path = files.join(directory, "notes.txt");
    const { telemetry } = node;
    const run = SpanRunner.of(
        telemetry.tracers.getTracer("test"),
        telemetry.meters.getMeter("test"),
        telemetry,
    );
    const totals = await run("work", {}, async () => {
        await files.writeTextFile(path, "pinned");
        await files.readTextFile(path);
        await files.stat(path);
        await files.readDirectory(directory);

        return SpanPath.totals(telemetry.context.active());
    });
    await files.readDirectory(directory, { recursive: true });

    // expect the quick verbs in the totals and only the walk as a file span
    const spans = simulation.telemetry.spans
        .filter((span) => span.name.startsWith("destack.file."))
        .map((span) => [span.name, span.attributes["file.path"]]);
    expect({ totals, spans }).toEqual({
        totals: { "destack.file.read.count": 2, "destack.file.write.count": 1 },
        spans: [["destack.file.list", directory]],
    });
});

test("walk a missing directory", async () => {
    // walk a directory that does not exist
    await using simulation = testSimulation();
    const { files } = simulation.environment("node");
    const directory = await files.makeTemporaryDirectory("instrumented-");
    const missing = files.join(directory, "missing");
    const refusal = await files
        .readDirectory(missing, { recursive: true })
        .catch((error: unknown) => error);

    // expect the refusal, and an unfailed span that found nothing, timed on the monotonic clock
    const spans = simulation.telemetry.spans.map((span) => [
        span.name,
        span.status.code,
        {
            ...span.attributes,
            "destack.span.elapsed": typeof span.attributes["destack.span.elapsed"],
        },
    ]);
    expect({ isMissing: FileSystemError.is(refusal, "FILE_NOT_FOUND"), spans }).toEqual({
        isMissing: true,
        spans: [
            [
                "destack.file.list",
                SpanStatusCode.UNSET,
                {
                    "file.path": missing,
                    "file.found": false,
                    "destack.span.outermost": true,
                    "destack.span.elapsed": "number",
                },
            ],
        ],
    });
});
