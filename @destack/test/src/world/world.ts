import { OtlpExporter } from "@destack/telemetry/otlp";
import { Simulation, SimulationOptions } from "@destack/environment/simulation";
import { BunSimulationRuntime } from "@destack/environment/simulation/bun";
import { afterAll, inject, onTestFinished, type TestContext, TestRunner } from "vitest";
import { present } from "@destack/schema";
import { TEST_TIERS } from "../config/tier.ts";
import { testHost } from "../host/index.ts";

/** The seed of a test's own simulated world. */
export const SEED = 1;

/** The moment a test's own world starts at unless it names another: 2026-10-01T00:00:00Z. */
export const TEST_START = Date.UTC(2026, 9, 1);

/** The milliseconds in a second, as db records statement durations in seconds. */
const MILLISECONDS_PER_SECOND = 1000;

/** The worlds a slow or failed test ran, each summarised for the run's report. */
declare module "vitest" {
    /** The values a test reports beside its result. */
    export interface TaskMeta {
        /** The worlds the test ran, each summarised, when it failed or ran slow. */
        worlds?: WorldSummary[];
    }
}

/** What a test's world spent, which a slow or failed test reports. */
export interface WorldSummary {
    /** The host milliseconds in which some span of the world ran. */
    readonly busy: number;
    /** The statements the world's databases ran. */
    readonly statements: number;
    /** The milliseconds the statements took. */
    readonly statementMilliseconds: number;
    /** The world's spans as a tree, then its failures and histograms, for a failed test only. */
    readonly description: string | undefined;
}

/** The runtime of every world in this test process, pruning ended processes' roots once. */
const RUNTIME = new BunSimulationRuntime();

/** Read the options the test run gives every world: Bun, jitter, and the readback it asks for. */
export function testSimulationOptions(): ReturnType<typeof SimulationOptions.of> {
    const host = testHost();

    return SimulationOptions.of(
        host.process,
        RUNTIME,
        OtlpExporter.spans(host.process.variables, (request) => host.network.fetch(request)),
    );
}

/** Open a test's own running world at a start, which its stores and nodes share, until it ends. */
export function testSimulation(
    start = TEST_START,
    options: Omit<Partial<SimulationOptions>, "seed" | "start"> = {},
): Simulation {
    // stop the world once its test finishes, or once its file's tests did for a world they share
    const simulation = new Simulation({
        ...testSimulationOptions(),
        ...options,
        seed: SEED,
        start,
    });
    const dispose = () => simulation[Symbol.asyncDispose]();
    const current = TestRunner.getCurrentTest();
    if (current === undefined) {
        afterAll(dispose);
    }
    // leave a concurrent test's world to its own disposal, as Vitest's current test may be a neighbour
    else if (current.concurrent !== true) {
        onTestFinished(async (context) => {
            await summarize(simulation, context);
            await dispose();
        });
    }

    return simulation;
}

/** Summarise a world in its test's report once the test failed or ran slow for its tier. */
async function summarize(simulation: Simulation, context: TestContext): Promise<void> {
    // measure the test so far against its tier
    const { meta } = context.task;
    const result = present(context.task.result, "a test result");
    const tier = present(inject("tier"), "a test tier");
    const started = present(result.startTime, "the start of a running test");
    const elapsed = testHost().clock.now() - started;
    const isFailed = result.state === "fail";
    if (!isFailed && elapsed <= TEST_TIERS[tier].slow) {
        return;
    }

    // read the world's busy time and statements, and describe it when the test failed
    const { telemetry } = simulation;
    const counts = await telemetry.counts();
    const seconds = counts["db.client.operation.duration.seconds"] ?? 0;
    const summary: WorldSummary = {
        busy: telemetry.busy,
        statements: counts["db.client.operation.duration.count"] ?? 0,
        statementMilliseconds: seconds * MILLISECONDS_PER_SECOND,
        description: isFailed ? await telemetry.describe() : undefined,
    };
    meta.worlds = [...(meta.worlds ?? []), summary];
}
