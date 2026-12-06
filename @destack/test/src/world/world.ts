import { join } from "node:path";
import type {} from "@destack/package/import-meta";
import { OtlpExport, OtlpExporter } from "@destack/telemetry/otlp";
import { TelemetryScope } from "@destack/telemetry";
import {
    type SimulatedTelemetry,
    Simulation,
    type SimulationImage,
    SimulationOptions,
} from "@destack/environment/simulation";
import { BunSimulationRuntime } from "@destack/environment/simulation/bun";
import { afterAll, afterEach, inject, onTestFinished, TestRunner } from "vitest";
import { type JsonValue, present } from "@destack/schema";
import { TEST_TIERS } from "../config/tier.ts";
import { TRACE_VARIABLE } from "../config/variable.ts";
import { testHost } from "../host/index.ts";

/** The seed of a test's own simulated world. */
export const SEED = 1;

/** The moment a test's own world starts at unless it names another: 2026-10-01T00:00:00Z. */
export const TEST_START = Date.UTC(2026, 9, 1);

/** The directory below the package a failed test's world writes its trace to. */
const TRACE_DIRECTORY = ".destack/test/trace";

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

/** What a test's world spent, which a slow or failed test reports. */
export interface WorldSummary {
    /** The host milliseconds the test ran until it finished. */
    readonly duration: number;
    /** The host milliseconds in which some span of the world ran. */
    readonly busy: number;
    /** The statements the world's databases ran. */
    readonly statements: number;
    /** The world's description and trace, for a failed test or a traced run, else null. */
    readonly detail: WorldDetail | null;
}

/** Where a failed or traced test's world spent its time, span by span. */
export interface WorldDetail {
    /** The world's spans as a tree, then its failures and histograms. */
    readonly description: string;
    /** The file with the world's spans and logs as OTLP/JSON lines. */
    readonly trace: string;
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
    }

    return simulation;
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
            const path = await writeTraceFile(
                `${task.name}-${objects.length}.objects.json`,
                `${JSON.stringify(report.rows, null, 2)}\n`,
            );
            task.meta.objects = [...objects, `${report.text}\nrows: ${path}`];
        }
    });
}

/** Summarise a world in a test's report once the test failed or ran slow for its tier. */
async function summarize(
    telemetry: SimulatedTelemetry,
    current = TestRunner.getCurrentTest(),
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
    if (!isFailed && elapsed <= TEST_TIERS[tier].slow) {
        return;
    }

    // describe and trace the world of a failed test, or of a slow one in a traced run
    const { meta } = current;
    const isTraced = isFailed || testHost().process.variables[TRACE_VARIABLE] === "1";
    const detail = isTraced
        ? {
              description: await telemetry.describe(),
              trace: await writeTrace(telemetry, current.name, meta.worlds?.length ?? 0),
          }
        : null;

    // read the world's busy time and statements
    const counts = await telemetry.counts();
    const summary: WorldSummary = {
        duration: elapsed,
        busy: telemetry.busy,
        statements: counts["db.client.operation.duration.count"] ?? 0,
        detail,
    };
    meta.worlds = [...(meta.worlds ?? []), summary];
}

/** Write a world's spans and logs as OTLP/JSON lines, answering the file. */
async function writeTrace(
    telemetry: SimulatedTelemetry,
    test: string,
    index: number,
): Promise<string> {
    // write the spans on the host's clock, which orders them as the world's still clock cannot, then the logs
    const requests = [OtlpExport.traces(telemetry.hostSpans), OtlpExport.logs(telemetry.logs)];

    return await writeTraceFile(
        `${test}-${index}.otlp.jsonl`,
        requests.map((each) => `${JSON.stringify(each.body)}\n`).join(""),
    );
}

/** Write a file into the trace directory under a name made safe for paths, returning its path. */
async function writeTraceFile(name: string, text: string): Promise<string> {
    // make the file's name safe for paths, inside the trace directory
    const { files, process } = testHost();
    const directory = join(process.workingDirectory, TRACE_DIRECTORY);
    const path = join(directory, name.toLowerCase().replaceAll(/[^a-z0-9.]+/gu, "-"));

    // write it, making the directory first
    await files.mkdir(directory, { recursive: true });
    await files.writeTextFile(path, text);

    return path;
}
