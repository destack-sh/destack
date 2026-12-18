import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { diag, DiagLogLevel, SeverityNumber, trace } from "@opentelemetry/api";
import { present } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { Clock } from "../clock/clock.ts";
import { yieldToEventLoop } from "../clock/wait.ts";
import { recordSpanException } from "./exception.ts";
import { LineExporter } from "./line.ts";
import { SpanRunner } from "./runner.ts";
import { SpanPath } from "./span.ts";

test("write records as lines", async () => {
    // log an event and an exception to a runtime's log
    const lines: [string, SeverityNumber][] = [];
    const telemetry = new LineExporter((line, severity) => lines.push([line, severity])).telemetry(
        Clock.system,
        new AsyncLocalStorageContextManager().enable(),
    );
    const logger = telemetry.loggers.getLogger("@example/notes");
    const time = Date.UTC(2026, 10, 18, 12, 4, 31, 456);
    logger.emit({
        eventName: "note.saved",
        timestamp: time,
        severityNumber: SeverityNumber.INFO,
        severityText: "INFO",
        attributes: { "note.id": "note-1", "note.title": "Plan the week", "note.words": 3 },
    });
    logger.emit({
        eventName: "exception",
        timestamp: time,
        severityNumber: SeverityNumber.ERROR,
        severityText: "ERROR",
        attributes: {
            "exception.type": "TypeError",
            "exception.message": "the note is gone",
            "exception.stacktrace": "TypeError: the note is gone\n    at save",
        },
    });

    // write the event, then the failure with its stack, each with its severity
    expect(lines).toEqual([
        [
            '12:04:31.456 INFO  note.saved note.id=note-1 note.title="Plan the week" note.words=3\n',
            SeverityNumber.INFO,
        ],
        [
            "12:04:31.456 ERROR exception TypeError: the note is gone\nTypeError: the note is gone\n    at save\n",
            SeverityNumber.ERROR,
        ],
    ]);
});

test("stop writing once the output fails", async () => {
    // fail every write as a pipe without a reader does
    let attempts = 0;
    const telemetry = new LineExporter(() => {
        attempts += 1;
        throw Object.assign(new Error("broken pipe"), { code: "EPIPE" });
    }).telemetry(Clock.system, new AsyncLocalStorageContextManager().enable());
    const logger = telemetry.loggers.getLogger("@example/notes");

    // report the SDK's failures into the same log, as a machine's own log does
    let reported = 0;
    const report = () => {
        reported += 1;
        logger.emit({ eventName: "exception", severityNumber: SeverityNumber.ERROR });
    };
    diag.setLogger(
        { error: report, warn: report, info: () => {}, debug: () => {}, verbose: () => {} },
        DiagLogLevel.WARN,
    );
    onTestFinished(() => diag.disable());

    // write once, report that failure once, and yield to the event loop again
    logger.emit({ eventName: "note.saved", severityNumber: SeverityNumber.INFO });
    await yieldToEventLoop();
    expect({ attempts, reported }).toEqual({ attempts: 1, reported: 1 });
});

test("join records to the span they are written in", async () => {
    // log an exception inside a span
    const lines: string[] = [];
    const telemetry = new LineExporter((line) => lines.push(line)).telemetry(
        Clock.system,
        new AsyncLocalStorageContextManager().enable(),
    );
    const logger = telemetry.loggers.getLogger("@example/notes");
    const span = SpanRunner.of(
        telemetry.tracers.getTracer("@example/notes"),
        telemetry.meters.getMeter("@example/notes"),
        telemetry,
    );
    const time = Date.UTC(2026, 10, 18, 12, 4, 31, 456);
    const context = await span("notes.save", {}, (saving) => {
        logger.emit({
            eventName: "exception",
            timestamp: time,
            severityNumber: SeverityNumber.ERROR,
            severityText: "ERROR",
            attributes: { "exception.type": "TypeError", "exception.message": "the note is gone" },
            context: telemetry.context.active(),
        });

        return saving.spanContext();
    });

    // write the exception with the trace and span it was written in
    expect(lines).toEqual([
        `12:04:31.456 ERROR exception trace_id=${context.traceId} span_id=${context.spanId} TypeError: the note is gone\n`,
    ]);
});

test("write info spans and failed spans as lines", async () => {
    // run an info span, a failing info span, a debug span and a failing debug span on a runtime's log
    const lines: string[] = [];
    const telemetry = new LineExporter((line) => lines.push(line)).telemetry(
        Clock.system,
        new AsyncLocalStorageContextManager().enable(),
    );
    const span = SpanRunner.of(
        telemetry.tracers.getTracer("@example/notes"),
        telemetry.meters.getMeter("@example/notes"),
        telemetry,
    );
    await span(
        "notes.start",
        { "notes.count": 2 },
        async () => {
            SpanPath.add(telemetry.context.active(), { "notes.reads": 1 });
            await span("notes.open", {}, () => undefined, { level: "info" });
        },
        { level: "info" },
    );
    const failure = thrown("the disk is gone", thrown("no space left on the device"));
    await span("notes.load", {}, () => Promise.reject(failure), {
        level: "info",
    }).catch(() => undefined);
    await span("notes.request", {}, () => undefined);
    await span("notes.save", {}, () => {
        // record an earlier attempt's failure, then fail the span
        recordSpanException(
            present(trace.getSpan(telemetry.context.active()), "the active span"),
            thrown("the note is locked"),
        );

        return Promise.reject(thrown("the note is gone"));
    }).catch(() => undefined);

    // write the info spans with their durations, traces and parents, and each failed one as an error
    const ids: string[] = [];
    const named = (id: string) => {
        // name each identifier by the order it first appears in
        if (!ids.includes(id)) {
            ids.push(id);
        }

        return `#${ids.indexOf(id)}`;
    };
    expect(
        lines.map((line) =>
            line
                .replace(/^\d\d:\d\d:\d\d\.\d{3} /u, "")
                .replace(/duration_ms=\d+/u, "duration_ms=…")
                .replaceAll(/(?<==)[\da-f]{16,32}\b/gu, named),
        ),
    ).toEqual([
        "INFO  notes.open duration_ms=… trace_id=#0 span_id=#1 parent_span_id=#2\n",
        "INFO  notes.start notes.count=2 duration_ms=… trace_id=#0 span_id=#2\n",
        'ERROR notes.load destack.error.cause="no space left on the device" error.type=INTERNAL_SERVER_ERROR duration_ms=… trace_id=#3 span_id=#4 Error: the disk is gone\nError: the disk is gone\n    at notes\nCaused by: Error: no space left on the device\n    at notes\n',
        "ERROR notes.save error.type=INTERNAL_SERVER_ERROR duration_ms=… trace_id=#5 span_id=#6 Error: the note is gone\nError: the note is gone\n    at notes\n",
    ]);
});

test("write linked spans", async () => {
    // run a root span linked to an earlier one
    const lines: string[] = [];
    const telemetry = new LineExporter((line) => lines.push(line)).telemetry(
        Clock.system,
        new AsyncLocalStorageContextManager().enable(),
    );
    const span = SpanRunner.of(
        telemetry.tracers.getTracer("@example/notes"),
        telemetry.meters.getMeter("@example/notes"),
        telemetry,
    );
    const cause = await span("notes.write", {}, (written) => written.spanContext(), {
        level: "info",
    });
    await span("notes.pass", {}, () => undefined, { level: "info", links: [{ context: cause }] });

    // expect the pass's line to name the write's trace and span as its link
    const ids: string[] = [];
    const named = (id: string) => {
        // name each identifier by the order it first appears in
        if (!ids.includes(id)) {
            ids.push(id);
        }

        return `#${ids.indexOf(id)}`;
    };
    expect(
        lines.map((line) =>
            line
                .replace(/^\d\d:\d\d:\d\d\.\d{3} /u, "")
                .replace(/duration_ms=\d+/u, "duration_ms=…")
                .replaceAll(/(?<=[=,-])[\da-f]{16,32}\b/gu, named),
        ),
    ).toEqual([
        "INFO  notes.write duration_ms=… trace_id=#0 span_id=#1\n",
        "INFO  notes.pass duration_ms=… trace_id=#2 span_id=#3 links=#0-#1\n",
    ]);
});

test("write records as JSON", () => {
    // log an event through a JSON line exporter
    const lines: string[] = [];
    const telemetry = new LineExporter(
        (line) => lines.push(line),
        LineExporter.options({ DESTACK_LOG_FORMAT: "json" }),
    ).telemetry(Clock.system, new AsyncLocalStorageContextManager().enable());
    telemetry.loggers.getLogger("@example/notes").emit({
        eventName: "note.saved",
        timestamp: Date.UTC(2026, 10, 18, 12, 4, 31),
        severityNumber: SeverityNumber.INFO,
        severityText: "INFO",
        attributes: { "note.id": "note-1", "note.words": 3 },
    });

    // write the time, level, name and attributes as one object per line
    expect(lines.map((line): unknown => JSON.parse(line))).toEqual([
        {
            time: "2026-11-18T12:04:31.000Z",
            level: "INFO",
            name: "note.saved",
            "note.id": "note-1",
            "note.words": 3,
        },
    ]);
});

/** Make an error with a fixed stack, the same on every machine. */
function thrown(message: string, cause?: Error): Error {
    return Object.assign(new Error(message, cause === undefined ? {} : { cause }), {
        stack: `Error: ${message}\n    at notes`,
    });
}

test("print from the asked level", () => {
    // log a development build at the info level
    const lines = vi.spyOn(console, "log").mockImplementation(() => {});
    onTestFinished(() => lines.mockRestore());
    const local = present(LineExporter.at("2026.9.1-dev", "info"), "the development log");

    // emit an info record and a debug record below the level
    for (const severityNumber of [SeverityNumber.INFO, SeverityNumber.DEBUG]) {
        mount(local, severityNumber);
    }

    // print the info record alone
    expect(lines.mock.calls).toEqual([
        ["12:04:31.000 INFO  destack.page.mount destack.view.name=notes"],
    ]);
});

test("log a release only when asked", () => {
    // ask a release for no level, then for the debug level
    const lines = vi.spyOn(console, "log").mockImplementation(() => {});
    onTestFinished(() => lines.mockRestore());
    const quiet = LineExporter.at("2026.9.0", null);
    const asked = present(LineExporter.at("2026.9.0", "debug"), "the asked log");

    // print a debug record through the asked log
    mount(asked, SeverityNumber.DEBUG);
    expect([quiet, lines.mock.calls]).toEqual([
        undefined,
        [["12:04:31.000 DEBUG destack.page.mount destack.view.name=notes"]],
    ]);
});

/** Emit a page mount record through a log's telemetry at a severity. */
function mount(log: LineExporter, severityNumber: SeverityNumber): void {
    const telemetry = log.telemetry(Clock.system, new AsyncLocalStorageContextManager().enable());
    telemetry.loggers.getLogger("@example/notes").emit({
        eventName: "destack.page.mount",
        timestamp: Date.UTC(2026, 10, 18, 12, 4, 31),
        severityNumber,
        attributes: { "destack.view.name": "notes" },
    });
}
