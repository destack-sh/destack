import { OtlpExport, OtlpExporter } from "@destack/telemetry/otlp";
import { TelemetryScope } from "@destack/telemetry";
import {
    type SimulatedTelemetry,
    Simulation,
    type StatementCount,
    type SimulationImage,
    SimulationOptions,
} from "@destack/environment/simulation";
import type { StatementShape } from "@destack/environment";
import { BunSimulationRuntime } from "@destack/environment/simulation/bun";
import { afterAll, afterEach, onTestFinished, TestRunner } from "vitest";
import { inject } from "../project/inject.ts";
import { type JsonValue, present } from "@destack/schema";
import { TEST_TIERS } from "../config/tier.ts";
import { Trace } from "../config/trace.ts";
import { TRACE_VARIABLE } from "../config/variable.ts";
import { testHost } from "../host/index.ts";
import { traceFailure } from "../trace/failure.ts";

/** The seed of a test's own simulated world. */
export const SEED = 1;

/** The moment a test's own world starts at unless it names another: 2026-10-01T00:00:00Z. */
export const TEST_START = Date.UTC(2026, 9, 1);

/** The milliseconds in a second. */
const MILLISECONDS_PER_SECOND = 1000;

/** The statement shapes and the spans running them a slow test reports: a line's worth each. */
const TOP_COUNTS = 5;

/** The label a restored world splits its image's seed by. */
const RESTORE_LABEL = "copy";

/** The worlds a slow or failed test ran, each summarised for the run's report. */
declare module "vitest" {
    /** The values a test reports beside its result. */
    export interface TaskMeta {
        /** The worlds the test ran, each summarised, when it failed or ran slow. */
        worlds?: WorldSummary[];
        /** The objects of the test's stores as it failed, each store's listing in text. */
        objects?: string[];
    }
}

/** Export a running world's spans and logs, logging its unfinished work first. */
export function exportWorld(simulation: Simulation): OtlpExport[] {
    simulation.logUnfinished();

    return OtlpExport.world(simulation.telemetry);
}

/** What a test's world spent, which a slow or failed test reports. */
export interface WorldSummary {
    /** The host milliseconds the test ran until it finished. */
    readonly duration: number;
    /** The host milliseconds in which some span of the world ran. */
    readonly busy: number;
    /** The statements the world's databases ran. */
    readonly statements: number;
    /** The host milliseconds the statements took in their turns. */
    readonly statementTime: number;
    /** The statement shapes that took the most host time, the most first. */
    readonly shapes: readonly StatementShape[];
    /** The spans that ran the most statements themselves, by shape, the most first. */
    readonly spans: readonly StatementCount[];
    /** The world's trace, null unless failed or traced. */
    readonly trace: WorldTrace | null;
}

/** A world's spans and logs, described as text and written to a file. */
export interface WorldTrace {
    /** The world's spans as a tree, then its failures and histograms. */
    readonly description: string;
    /** The file with the world's spans and logs as OTLP/JSON lines. */
    readonly file: string;
}

/** How a test's world starts: fresh from a seed at a moment, or restored from an image. */
export type TestSimulationOptions = Partial<SimulationOptions> &
    (
        | {
              /** The seed the world draws from, SEED by default. */
              readonly seed?: number;
              /** The moment the world starts at, TEST_START by default. */
              readonly start?: number;
              /** No image, as the world starts fresh. */
              readonly image?: never;
          }
        | {
              /** No seed, as the image splits its own. */
              readonly seed?: never;
              /** No start, as the world starts at the image's time. */
              readonly start?: never;
              /** The image the world restores. */
              readonly image: SimulationImage;
          }
    );

/** The runtime of every world in this test process, pruning ended processes' roots once. */
const RUNTIME = new BunSimulationRuntime();

/** Read the options the test run gives every world: Bun, jitter, its logs and its report. */
export function testSimulationOptions(): ReturnType<typeof SimulationOptions.of> {
    // read the process's options and its span exporter, if any
    const host = testHost();
    const options = SimulationOptions.of(host.process, RUNTIME);
    const exported = OtlpExporter.spans(host);

    return {
        ...options,
        report: async (telemetry) => {
            // report as the run asks, export the world's host spans, then summarise it for its test
            await options.report?.(telemetry);
            await exported?.(telemetry.hostSpans);
            await summarize(telemetry);
        },
    };
}

/** Open a test's own running world, fresh or restored from an image, until its test ends. */
export function testSimulation(options: TestSimulationOptions = {}): Simulation {
    // start the world fresh from its seed, else restore it from its image
    const { image, seed = SEED, start = TEST_START, ...rest } = options;
    const given = { ...testSimulationOptions(), ...rest };
    const simulation =
        image === undefined
            ? new Simulation({ ...given, seed, start })
            : Simulation.restore(image, RESTORE_LABEL, given);

    // stop the world once its test finishes, or once its file's tests did for a world they share,
    //  summarising a shared world for each of its tests
    const scope = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);
    const dispose = () =>
        scope.span("destack.test.world.dispose", {}, () => simulation[Symbol.asyncDispose](), {
            level: "info",
        });
    const current = TestRunner.getCurrentTest();
    if (current === undefined) {
        afterEach(({ task }) => summarize(simulation.telemetry, task));
        afterAll(dispose);
    }
    // leave a concurrent test's world to its own disposal, as Vitest's current test may be a neighbour
    else if (current.concurrent !== true) {
        onTestFinished(dispose);

        // trace the world's work once a test fails: its unfinished work logged first, then every record written
        traceFailure(current, async () => {
            // write the world's exports beside the test's other worlds
            const { files, process } = testHost();
            const written = new Trace(process.workingDirectory, current.name);
            const index = current.meta.worlds?.length ?? 0;
            await written.write(index, exportWorld(simulation), files);
        });
    }

    return simulation;
}

/**
 * Read the signal bounding the running work: a test's at its tier, else a setup's.
 *
 * A setup, such as a world image's build, runs before any test and hangs at the scenario tier.
 * A concurrent test throws, as Vitest's current test may be a neighbour.
 */
export function testSignal(): AbortSignal {
    // take the running test's, refusing a concurrent one, whose current test may be a neighbour
    const current = TestRunner.getCurrentTest();
    if (current?.concurrent === true) {
        throw new TypeError("a test signal is invalid: concurrent tests share no current test");
    }

    return current?.context.signal ?? AbortSignal.timeout(TEST_TIERS.scenario.hang);
}

/** The objects of a store, summed up as text and whole as JSON. */
export interface ObjectReport {
    /** The summary tables. */
    readonly text: string;
    /** The rows whole, by type. */
    readonly rows: JsonValue;
}

/** List a test's objects in its report once it fails, and write them whole beside its traces. */
export function reportObjects(list: () => Promise<ObjectReport>): void {
    // leave objects outside a test, or in a concurrent one whose neighbour Vitest may name
    const current = TestRunner.getCurrentTest();
    if (current === undefined || current.concurrent === true) {
        return;
    }

    // add the listing to a failed test's report, before the cleanups registered earlier close it
    onTestFinished(async ({ task }) => {
        if (task.result?.state === "fail") {
            const objects = task.meta.objects ?? [];
            const report = await list();
            const { files, process } = testHost();
            const trace = new Trace(process.workingDirectory, task.name);
            const path = await trace.writeObjects(objects.length, report.rows, files);
            task.meta.objects = [...objects, `${report.text}\nrows: ${path}`];
        }
    });
}

/** Summarise a world in a test's report once the test failed, ran slow or is traced. */
export async function summarize(
    telemetry: SimulatedTelemetry,
    current = TestRunner.getCurrentTest(),
    variables: Readonly<Record<string, string | undefined>> = testHost().process.variables,
): Promise<void> {
    // leave a world outside a test, or in a concurrent one whose neighbour Vitest may name
    if (current === undefined || current.concurrent === true) {
        return;
    }

    // measure the test so far against its tier
    const result = present(current.result, "a test result");
    const tier = present(inject("tier"), "a test tier");
    const started = present(result.startTime, "the start of a running test");
    const elapsed = testHost().clock.now() - started;
    const isFailed = result.state === "fail";
    const isTraced = isFailed || variables[TRACE_VARIABLE] === "1";
    if (!isTraced && elapsed <= TEST_TIERS[tier].slow) {
        return;
    }

    // describe and trace the world of a failed or traced test
    const { meta } = current;
    const { files, process } = testHost();
    const index = meta.worlds?.length ?? 0;
    const trace = isTraced
        ? {
              description: await telemetry.describe(),
              file: await new Trace(process.workingDirectory, current.name).write(
                  index,
                  OtlpExport.world(telemetry),
                  files,
              ),
          }
        : null;

    // read the world's busy time, statements, their top shapes and writing spans
    const counts = await telemetry.counts();
    const shapes = await telemetry.shapes();
    const seconds = shapes.reduce((sum, shape) => sum + shape.seconds, 0);
    const summary: WorldSummary = {
        duration: elapsed,
        busy: telemetry.busy,
        statements: counts["db.client.operation.duration.count"] ?? 0,
        statementTime: seconds * MILLISECONDS_PER_SECOND,
        shapes: shapes.toSorted((left, right) => right.seconds - left.seconds).slice(0, TOP_COUNTS),
        spans: (await telemetry.statements()).slice(0, TOP_COUNTS),
        trace,
    };
    meta.worlds = [...(meta.worlds ?? []), summary];
}
