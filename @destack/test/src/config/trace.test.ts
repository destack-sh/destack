import { schema } from "@destack/schema";
import { expect, test } from "vitest";
import { testHost } from "../host/index.ts";
import { exportWorld, testSimulation } from "../world/world.ts";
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
    // write the trace of a test's eighth world, its unfinished work logged first
    const simulation = testSimulation();
    const { files, process } = testHost();
    const trace = new Trace(process.workingDirectory, "Write a World: its Trace");
    const file = await trace.write(7, exportWorld(simulation), files);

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

test("fail a build with where its world's trace is", async () => {
    // fail a build in a world
    const simulation = testSimulation();
    const { files, process } = testHost();
    const trace = new Trace(process.workingDirectory, "image broken");
    const failure = new TypeError("the world is invalid");
    const built = await trace
        .build(
            () => Promise.reject(failure),
            () => exportWorld(simulation),
            files,
        )
        .catch((error: unknown) => error);

    // expect the build's failure as the cause of one naming the written trace
    const file = trace.path(0, "otlp.jsonl");
    const cause = built instanceof Error ? built.cause : undefined;
    expect([built, cause, await files.exists(file)]).toEqual([
        new Error(`building 'image broken' failed, trace: '${file}'`),
        failure,
        true,
    ]);
});
