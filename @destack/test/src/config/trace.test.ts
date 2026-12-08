import { schema } from "@destack/schema";
import { expect, test } from "vitest";
import { testHost } from "../host/index.ts";
import { otlp, testSimulation } from "../world/world.ts";
import { Trace } from "./trace.ts";

/** The lines of a trace's file: a traces request, then a logs request. */
const TraceLines = schema.tuple([
    schema.looseObject({ resourceSpans: schema.array(schema.unknown()) }),
    schema.looseObject({
        resourceLogs: schema.array(
            schema.looseObject({
                scopeLogs: schema.array(
                    schema.looseObject({
                        logRecords: schema.array(
                            schema.looseObject({ eventName: schema.string() }),
                        ),
                    }),
                ),
            }),
        ),
    }),
]);

test("write a world's spans and logs", async () => {
    // log a world's unfinished work, then write the trace of its test's eighth world
    const simulation = testSimulation();
    simulation.logUnfinished();
    const { files, process } = testHost();
    const trace = new Trace(process.workingDirectory, "Write a World: its Trace");
    const file = await trace.write(7, otlp(simulation.telemetry), files);

    // expect the file at the test's path, its second line listing the log record
    const text = await files.readTextFile(file);
    const [, logs] = TraceLines.parse(
        text
            .trimEnd()
            .split("\n")
            .map((line): unknown => JSON.parse(line)),
    );
    const events = logs.resourceLogs.flatMap((resource) =>
        resource.scopeLogs.flatMap((each) => each.logRecords.map((record) => record.eventName)),
    );
    expect([file, trace.path("*", "objects.json"), events]).toEqual([
        `${process.workingDirectory}/.destack/test/trace/write-a-world-its-trace-7.otlp.jsonl`,
        `${process.workingDirectory}/.destack/test/trace/write-a-world-its-trace-*.objects.json`,
        ["destack.simulation.unfinished"],
    ]);
});
