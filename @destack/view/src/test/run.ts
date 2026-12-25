import { Scenario } from "@destack/scenario";
import { Simulation } from "@destack/environment/simulation";
import { BunSimulationRuntime } from "@destack/environment/simulation/bun";
import { schema } from "@destack/schema";
import { inject } from "@destack/test";
import { TestCode } from "@destack/test/config";
import { testHost } from "@destack/test/host";
import { Driver, STEP_LIMIT } from "@destack/test/scenario";
import { Globals, viewInteraction } from "../scenario/index.ts";
import { BrowserViewDriver } from "./page.ts";

/** Options for playing browser scenarios directly against a served scenario origin. */
export interface RunBrowserScenariosOptions {
    /** The HTTP origin serving the compiled scenario page. */
    readonly origin: string;
    /** The Playwright WebSocket endpoint of a running headless Chromium server. */
    readonly endpoint: string;
    /** Optional substring or regex pattern filtering scenario names. */
    readonly grep?: string;
}

/** Outcome of one scenario played by `runBrowserScenarios`. */
export interface ScenarioOutcome {
    /** The scenario's name. */
    readonly name: string;
    /** Whether all steps and assertions passed. */
    readonly status: "passed" | "failed";
    /** Elapsed wall milliseconds for this scenario. */
    readonly durationMs: number;
    /** Failure messages when the scenario failed. */
    readonly failures: readonly string[];
}

/** Summary of a direct browser scenario run. */
export interface ScenarioRunSummary {
    /** Number of passing scenarios. */
    readonly passed: number;
    /** Number of failing scenarios. */
    readonly failed: number;
    /** Total wall milliseconds for the run. */
    readonly durationMs: number;
    /** Individual scenario outcomes in execution order. */
    readonly results: readonly ScenarioOutcome[];
}

/** Schema validating serialized scenario plans returned by `ScenarioPage.scenarios()`. */
const CompiledScenarioPlan = schema.object({
    name: schema.string(),
    globals: Globals,
    start: schema.array(schema.unknown()),
    when: schema.array(schema.unknown()),
    then: schema.array(schema.unknown()),
    parameters: schema.record(schema.string(), schema.number()),
});

/** Serialized scenario plan read from the browser's `ScenarioPage.scenarios()`. */
type CompiledScenarioPlan = schema.Infer<typeof CompiledScenarioPlan>;

/** Play compiled browser scenarios directly over Playwright without Vitest. */
export async function runBrowserScenarios(
    options: RunBrowserScenariosOptions,
): Promise<ScenarioRunSummary> {
    // connect to Chromium and read the compiled scenario plans from the scenario page
    const { clock } = testHost();
    const started = clock.now();
    const plans = (await readCompiledPlans(options.origin, options.endpoint)).filter(isCheckedPlan);
    const pattern = options.grep === undefined ? undefined : new RegExp(options.grep, "u");
    const selected =
        pattern === undefined ? plans : plans.filter((plan) => pattern.test(plan.name));

    // provide the scenario host context directly and play selected scenarios concurrently
    const results: ScenarioOutcome[] = Array.from({ length: selected.length });
    const restore = inject.provide({
        tier: "scenario",
        targets: { database: "sqlite" },
        host: { kind: "memory", endpoint: options.endpoint, origin: options.origin },
    });
    try {
        const concurrency = Math.min(4, Math.max(1, selected.length));
        let nextIndex = 0;
        const worker = async (): Promise<void> => {
            while (nextIndex < selected.length) {
                const current = nextIndex;
                nextIndex += 1;
                const plan = selected[current];
                if (plan !== undefined) {
                    results[current] = await playOne(plan, options.origin, options.endpoint);
                }
            }
        };
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
    } finally {
        restore();
    }

    // tally outcomes and return the summary
    const passed = results.filter((each) => each.status === "passed").length;
    const failed = results.length - passed;

    return {
        passed,
        failed,
        durationMs: Math.round(clock.now() - started),
        results,
    };
}

/** Report whether a compiled scenario has checks or expected refusals (skipping pure examples). */
function isCheckedPlan(plan: CompiledScenarioPlan): boolean {
    if (plan.then.length > 0) {
        return true;
    }

    return plan.when.some((entry) => {
        if (typeof entry !== "object" || entry === null) {
            return false;
        }
        const thenSteps: unknown = Reflect.get(entry, "then");
        const refuses: unknown = Reflect.get(entry, "refuses");

        return (Array.isArray(thenSteps) && thenSteps.length > 0) || refuses !== undefined;
    });
}

/** Load the scenario page once on a pooled tab to read its compiled scenario definitions. */
async function readCompiledPlans(
    origin: string,
    endpoint: string,
): Promise<readonly CompiledScenarioPlan[]> {
    const raw = await BrowserViewDriver.plans({ kind: "memory", endpoint, origin });

    return schema.array(CompiledScenarioPlan).parse(raw);
}

/** Play one compiled scenario plan through BrowserViewDriver and Driver.play. */
async function playOne(
    plan: CompiledScenarioPlan,
    origin: string,
    endpoint: string,
): Promise<ScenarioOutcome> {
    // rebuild the scenario object from the browser-compiled plan and play it in a simulated world
    const { clock } = testHost();
    const started = clock.now();
    const bare = Scenario.bare(
        { name: plan.name, package: import.meta.destack.package },
        plan.name,
        viewInteraction,
    );
    const from =
        plan.start.length === 0
            ? undefined
            : {
                  ...bare,
                  when: plan.start,
                  then: [],
                  parameters: plan.parameters,
              };
    const merged: unknown = {
        ...bare,
        ...(from === undefined ? {} : { from }),
        globals: plan.globals,
        when: plan.when,
        then: plan.then,
        parameters: plan.parameters,
    };
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- plan was serialized from a compiled view Scenario
    const scenario = merged as Parameters<typeof BrowserViewDriver.start>[0];
    try {
        await using simulation = new Simulation({
            seed: 1,
            start: Driver.moment(scenario),
            runtime: new BunSimulationRuntime(),
        });
        await using driver = await BrowserViewDriver.start(
            scenario,
            simulation,
            undefined,
            { kind: "memory", endpoint, origin },
            "scenario",
        );
        const played = await Driver.play(driver, scenario, {
            tier: "scenario",
            files: BrowserViewDriver.files,
            limit: STEP_LIMIT,
        });
        const failures = [...played.failures, ...played.errors];

        return {
            name: plan.name,
            status: failures.length === 0 ? "passed" : "failed",
            durationMs: Math.round(clock.now() - started),
            failures,
        };
    } catch (error) {
        return {
            name: plan.name,
            status: "failed",
            durationMs: Math.round(clock.now() - started),
            failures: [error instanceof Error ? error.message : String(error)],
        };
    }
}

/** Run directly as a standalone Bun script when invoked with origin and endpoint arguments. */
async function main(): Promise<void> {
    // read [origin, endpoint, grep?] from process arguments and print results
    const { process } = testHost();
    const [origin, endpoint, grep] = process.arguments;
    if (origin === undefined || endpoint === undefined) {
        throw new TypeError("usage: run.ts <origin> <endpoint> [grep]");
    }
    const isFiltered = grep !== undefined && grep !== "";
    const summary = await runBrowserScenarios({
        origin,
        endpoint,
        ...(isFiltered ? { grep } : {}),
    });
    for (const result of summary.results) {
        const mark = result.status === "passed" ? "✓" : "✗";
        process.stdout.writeSync(`${mark} ${result.name} (${result.durationMs}ms)\n`);
        for (const failure of result.failures) {
            process.stdout.writeSync(`  ${failure}\n`);
        }
    }
    process.stdout.writeSync(
        `${summary.passed} passed, ${summary.failed} failed (${summary.durationMs}ms)\n`,
    );

    // tell a pattern without a scenario from a passed run
    if (isFiltered && summary.results.length === 0) {
        process.exit(TestCode.unmatched);
    }
    process.exit(summary.failed === 0 ? TestCode.passed : 1);
}

if (import.meta.main) {
    await main();
}
