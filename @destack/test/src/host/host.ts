import type { Environment, HostCapability, Opener } from "@destack/environment";
import { BunEnvironment } from "@destack/environment/bun";
import { LineExporter, LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { SimulatedTelemetry } from "@destack/environment/simulation";
import { OtlpExport } from "@destack/telemetry/otlp";
import type { RunnerTestCase } from "vitest";
import { currentTest } from "../runner/bun.ts";
import { traceFailure } from "../trace/failure.ts";
import { Trace } from "../config/trace.ts";

/** The level a test run prints its host's telemetry at unless it asks for more: warnings. */
const TEST_LOG_LEVEL = "warn";

/** The opener of the real host in tests, refusing to open the person's applications. */
const REFUSING_OPENER: Opener = {
    openUrl: (url) => Promise.reject(new TypeError(`a test opened '${url}' on the host`)),
    from: () => REFUSING_OPENER,
};

/** The host's telemetry each running test records, written as the test's trace once it fails. */
const RECORDED = new WeakMap<RunnerTestCase, SimulatedTelemetry>();

/** Read the real host, for the integration tests that need the operating system itself. */
export function testHost(): Environment<HostCapability> {
    // print the host's telemetry as every process does, at warnings unless the run asks for more
    const system = BunEnvironment.system;
    const variables = { [LOG_LEVEL_VARIABLE]: TEST_LOG_LEVEL, ...system.process.variables };
    const exporter = new LineExporter(
        (line, severity) => LineExporter.console(line, severity),
        LineExporter.options(variables),
    );

    // print alone outside a test or in a concurrent one, whose current test may be a neighbour,
    //  else record the test's telemetry too, once per test
    const current = currentTest();
    const telemetry =
        current === undefined || current.concurrent === true
            ? exporter.telemetry(system.clock, system.telemetry.context)
            : (RECORDED.get(current) ?? record(current, exporter, system));

    return { ...system, telemetry, opener: REFUSING_OPENER };
}

/** Record a test's host telemetry as it prints, writing it as the test's trace on failure. */
function record(
    test: RunnerTestCase,
    exporter: LineExporter,
    system: typeof BunEnvironment.system,
): SimulatedTelemetry {
    // record the host's spans and log records, passing each to the printer too
    const recorded = new SimulatedTelemetry({
        clock: system.clock,
        random: system.random,
        processors: [exporter.processor],
        spanProcessors: [exporter.spans],
    });
    RECORDED.set(test, recorded);

    // write the host's trace beside the test's worlds once it fails
    traceFailure(test, async () => {
        const written = new Trace(system.process.workingDirectory, test.name);
        await written.write("host", OtlpExport.world(recorded), system.files);
    });

    return recorded;
}
