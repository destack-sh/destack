import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import type { ReadableLogRecord } from "@opentelemetry/sdk-logs";
import type { Environment } from "@destack/environment";
import type { SimulatedTelemetry } from "@destack/environment/simulation";
import { schema } from "@destack/schema";
import { Telemetry, TelemetryMeterProvider, type TelemetryOptions } from "../sdk/index.ts";

/** The event and attribute of a compiler's line of standard error, as its host logs it. */
const COMPILER_STDERR = "destack.compiler.printed";

/** The one reader of each world's telemetry, which every part of a test world shares. */
const READERS = new WeakMap<Pick<SimulatedTelemetry, "logs">, TestTelemetry>();

/** The stack frames a captured exception's description shows: enough to find its thrower. */
const STACK_FRAMES = 8;

/** An exception a package captured, as a test reads it back. */
export interface CapturedException {
    /** The capturing package's name, its records' instrumentation scope. */
    readonly scope: string;
    /** The error's name. */
    readonly name: string;
    /** The error's message. */
    readonly message: string;
}

/** A log record a package emitted, as a test reads it back. */
export interface CapturedRecord {
    /** The emitting package's name, its records' instrumentation scope. */
    readonly scope: string;
    /** The record's event name, such as tunnel.open or exception. */
    readonly event: string | undefined;
    /** The record's severity text, such as WARN. */
    readonly severity: string | undefined;
    /** The record's attributes. */
    readonly attributes: Readonly<Record<string, unknown>>;
}

/** The records a test reads back from a world's telemetry, refusing exceptions no test took. */
export class TestTelemetry implements Disposable {
    /** The world's telemetry. */
    readonly #recorded: Pick<SimulatedTelemetry, "logs">;
    /** The records a test took already, which later reads skip. */
    #taken = 0;

    /** Read back the records a world's telemetry keeps, from its first one. */
    private constructor(recorded: Pick<SimulatedTelemetry, "logs">) {
        this.#recorded = recorded;
    }

    /** Read a world's one reader, which reads its records from the first one. */
    static of(recorded: Pick<SimulatedTelemetry, "logs">): TestTelemetry {
        // open the reader on first use, reading from the world's first record
        let reader = READERS.get(recorded);
        if (reader === undefined) {
            reader = new TestTelemetry(recorded);
            READERS.set(recorded, reader);
        }

        return reader;
    }

    /** List the exceptions packages captured, oldest first. */
    exceptions(): CapturedException[] {
        return this.#unread()
            .filter(
                (record) =>
                    record.eventName === "exception" && "exception.type" in record.attributes,
            )
            .map((record) => ({
                scope: record.instrumentationScope.name,
                name: schema.string().parse(record.attributes["exception.type"]),
                message: schema.string().parse(record.attributes["exception.message"]),
            }));
    }

    /** List the records packages emitted, oldest first. */
    records(): CapturedRecord[] {
        return this.#unread().map((record) => ({
            scope: record.instrumentationScope.name,
            event: record.eventName,
            severity: record.severityText,
            attributes: { ...record.attributes },
        }));
    }

    /** Read the last lines the world's compilers wrote to their standard error, oldest first. */
    compilerOutput(lines: number): string[] {
        return this.records()
            .filter((record) => record.event === COMPILER_STDERR)
            .map((record) => String(record.attributes[COMPILER_STDERR]))
            .slice(-lines);
    }

    /** Describe the unread exceptions with the causes their stack traces list. */
    describe(): string {
        const described = this.#unread()
            .filter(
                (record) =>
                    record.eventName === "exception" && "exception.type" in record.attributes,
            )
            .map((record) => {
                // read each cause's first line below the stack
                const stack = record.attributes["exception.stacktrace"];
                const causes =
                    typeof stack === "string"
                        ? stack
                              .split("\nCaused by: ")
                              .slice(1)
                              .map((section) => section.split("\n")[0])
                        : [];

                // read the top frames of where it was thrown and where it was captured
                const frames = TestTelemetry.#frames(stack);
                const captured = TestTelemetry.#frames(record.attributes["code.stacktrace"]).filter(
                    (line) => !line.includes("/@destack/telemetry/"),
                );

                // read what the capturing package tagged it with, such as its job and key
                const tagged = Object.fromEntries(
                    Object.entries(record.attributes).filter(
                        ([name]) => !name.startsWith("exception.") && name !== "code.stacktrace",
                    ),
                );

                return {
                    scope: record.instrumentationScope.name,
                    name: record.attributes["exception.type"],
                    message: record.attributes["exception.message"],
                    ...(causes.length === 0 ? {} : { causes }),
                    ...(frames.length === 0 ? {} : { frames }),
                    ...(captured.length === 0 ? {} : { captured }),
                    ...(Object.keys(tagged).length === 0 ? {} : { tagged }),
                };
            });

        return JSON.stringify(described);
    }

    /** Read the exceptions packages captured and skip the records read so far. */
    take(): CapturedException[] {
        const captured = this.exceptions();
        this.#taken = this.#recorded.logs.length;

        return captured;
    }

    /** Refuse the exceptions no test took. */
    [Symbol.dispose](): void {
        const described = this.describe();
        if (this.take().length > 0) {
            throw new TypeError(`the test took no captured exceptions: '${described}'`);
        }
    }

    /** Read a stack's top frames, none for a missing stack. */
    static #frames(stack: unknown): string[] {
        return typeof stack === "string"
            ? stack
                  .split("\n")
                  .filter((line) => line.trimStart().startsWith("at "))
                  .slice(0, STACK_FRAMES)
                  .map((line) => line.trim())
            : [];
    }

    /** List the records emitted since the last take. */
    #unread(): readonly ReadableLogRecord[] {
        return this.#recorded.logs.slice(this.#taken);
    }
}

/** Start an application's telemetry exporting nothing, on an environment's clock and randomness. */
export function startSilentTelemetry(
    options: TelemetryOptions,
    environment: Pick<Environment, "clock" | "random">,
): Promise<Telemetry> {
    const silent = {
        ...options,
        meters: () => TelemetryMeterProvider.none(),
        signals: () => ({ traces: {}, logs: {} }),
    };

    return Telemetry.start(silent, new AsyncLocalStorageContextManager(), {}, environment);
}
