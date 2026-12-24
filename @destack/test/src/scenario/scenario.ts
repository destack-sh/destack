import { Failure } from "@destack/error";
import {
    Operation,
    Reference,
    Check,
    type Interaction,
    Scenario,
    type SetStep,
    TelemetryCheck,
} from "@destack/scenario";
import { Clock } from "@destack/environment";
import {
    Simulation,
    SimulationGlobals,
    type SimulationImage,
} from "@destack/environment/simulation";
import { type JsonValue, present, schema } from "@destack/schema";
import { dirname, join } from "node:path";
import { Session } from "node:inspector/promises";
import { OtlpExport } from "@destack/telemetry/otlp";
import { TelemetryScope } from "@destack/telemetry";
import { isDeepStrictEqual } from "node:util";
import type { TestContext } from "vitest";
import { afterAll, beforeAll, expect, onTestFinished, test } from "../runner/bun.ts";
import { inject } from "../project/inject.ts";
import { testHost } from "../host/index.ts";
import {
    exportWorld,
    SEED,
    TEST_START,
    testSimulation,
    testSimulationOptions,
} from "../world/world.ts";
import { Trace } from "../config/trace.ts";
import { OBSERVE_VARIABLE, PROFILE_VARIABLE, TRACE_VARIABLE } from "../config/variable.ts";
import { testImageStore } from "./image.ts";
import type { TestTier } from "../config/tier.ts";
import { Matrix } from "./matrix.ts";
import { Recording } from "./recording.ts";

/** The milliseconds a step may take: ten times the slowest scenario step, about a second each. */
export const STEP_LIMIT = 10_000;

/** The variable naming a run's baseline, the commit by default. */
const BASELINE_VARIABLE = "DESTACK_BENCH_BASELINE";

/** The targets running outside the simulation. */
const EXTERNAL_TARGETS: ReadonlySet<string> = new Set(["postgresql"]);

/** The variable that replays each scenario's seed to check determinism. */
const REPLAY_VARIABLE = "DESTACK_REPLAY";

/** The variable of how often a bench plays each scenario in a fresh world, as Go's -count. */
const COUNT_VARIABLE = "DESTACK_BENCH_COUNT";

/** A base64 data URL, such as a screenshot's. */
const DATA_URL = /^data:[a-z]+\/[a-z0-9.+-]+;base64,(.*)$/su;

/** The directory of a run's artifacts below the package, such as failed steps' markup. */
export const ARTIFACT_DIRECTORY = ".destack/test";

/** The results directory below the workspace root. */
const BENCH_DIRECTORY = "target/bench";

/** The directory a package outside any workspace writes its benches to, beside its traces. */
const PACKAGE_BENCH_DIRECTORY = `${ARTIFACT_DIRECTORY}/bench`;

/** The bytes of a gibibyte, the unit the configuration states memory in. */
const BYTES_PER_GIBIBYTE = 2 ** 30;

/** The file that marks a workspace's root. */
const LOCKFILE = "bun.lock";

/** Milliseconds per second. */
const MILLISECONDS_PER_SECOND = 1000;

/** The metric counting the statements a world's databases ran. */
const STATEMENTS = "db.client.operation.duration.count";

/** A driver's costs at a moment: host, CPU and world time, and its world's statements. */
interface StepCost {
    /** The host's time, in epoch milliseconds. */
    readonly host: number;
    /** The process's CPU time, in seconds. */
    readonly cpu: number;
    /** The world's time, in epoch milliseconds. */
    readonly world: number;
    /** The statements the world's databases ran. */
    readonly statements: number;
}

/** The longest an image's build may take: 60 s, twice the longest measured, 31 s cold on CI. */
const BUILD_MILLISECONDS = 60_000;

/** The time after an image's deadline that lets its build fail with its own error. */
const BUILD_GRACE_MILLISECONDS = 1_000;

/** The longest a driver's preparation may take before tests start: 120 s for cold CI builds. */
const PREPARE_MILLISECONDS = 120_000;

/** A driver that takes the steps of an interaction and reads its observations. */
export interface Driver<Step = unknown, Observation = unknown> extends AsyncDisposable {
    /** The simulation the world runs on: its clock, network and telemetry. */
    readonly simulation: Simulation;
    /** Take one step until its work settles. */
    act(step: SetStep | Step): void | Promise<void>;
    /** Read one observation. */
    observe(observation: Observation): JsonValue | Promise<JsonValue>;
    /** Read the fingerprint of what the world did, equal across plays of one seed. */
    readonly fingerprint: () => number;
    /** Stop a step past its limit, and write where it ran. */
    readonly halt?: () => Promise<string>;
    /** Whether the driver profiles its own steps, as they run in another process. */
    readonly isProfiling?: boolean;
    /** Flush the telemetry of processes outside the world into it, such as a browser page's. */
    readonly flush?: () => Promise<void>;
}

/** The drivers of one interaction. */
export interface DriverType<Step = unknown, Observation = unknown, Instance = unknown> {
    /** The interaction of the drivers. */
    readonly interaction: Interaction<Step, Observation>;
    /** The settings that change the numbers, such as durability. */
    readonly configuration: Configuration;
    /** How a driver reaches a scenario's start: restore its `from`'s image, or replay its steps. */
    readonly from: "image" | "replay";
    /** Whether the drivers render a scenario's `render`, such as one without an interaction. */
    readonly isRendering: boolean;
    /** Whether drivers play side by side in one process, each in a world and a page of its own. */
    readonly isConcurrent: boolean;
    /** Whether host processes reach its worlds' network, as sandboxed runners do. */
    readonly isBridged: boolean;
    /** The observations it saves to files, by file name such as `markup.html`. */
    readonly files: Readonly<Record<string, Observation>>;
    /** Run-level recording files captured across all steps and saved on driver close. */
    readonly recordings?: readonly string[];
    /** Prepare driver resources once before checked scenarios run, outside test timeouts. */
    readonly prepare?: () => Promise<void>;
    /** Start a driver on a scenario in a world at its start, within its test, none for a build. */
    start(
        scenario: Scenario<unknown, Step, Observation, unknown, Instance>,
        simulation: Simulation,
        testContext: TestContext | undefined,
    ): Driver<Step, Observation> | Promise<Driver<Step, Observation>>;
}

/** A world's counters by name since it started. */
export type Counters = Readonly<Record<string, number>>;

/** A play of a scenario. */
export interface Playthrough {
    /** The checks the play failed. */
    readonly failures: readonly string[];
    /** Each operation's measurement. */
    readonly measurements: readonly Measurement[];
    /** The world's fingerprint after each step. */
    readonly fingerprints: readonly number[];
    /** The undeclared error records of the play. */
    readonly errors: readonly string[];
    /** The world's telemetry as OTLP export requests, when benched. */
    readonly telemetry: readonly OtlpExport[];
}

/** A benchmark's configuration, as Go's `key: value` lines. */
export type Configuration = Readonly<Record<string, string>>;

/** One operation's measurement. */
export interface Measurement {
    /** The operation, such as `issue.create`, none for an unnamed step. */
    readonly operation: string | undefined;
    /** The repetitions taken. */
    readonly times: number;
    /** When the first repetition started, in Unix milliseconds. */
    readonly startedAt: number;
    /** Each repetition's host time, in seconds. */
    readonly host: readonly number[];
    /** The repetitions' host CPU time, in seconds. */
    readonly cpu: number;
    /** The repetitions' world time, in seconds. */
    readonly world: number;
    /** Each counter's growth, by name. */
    readonly counters: Counters;
    /** The operation's failed checks. */
    readonly failures: readonly string[];
    /** The CPU profile of its repetitions, absent unless the bench profiles. */
    readonly profile: JsonValue | undefined;
    /** The spans its repetitions ended. */
    readonly trace: OtlpExport;
}

/** The verbs of drivers. */
export const Driver = {
    /** Report whether the run profiles CPU, as Go's -cpuprofile asks. */
    isProfiling(): boolean {
        return testHost().process.variables[PROFILE_VARIABLE] === "1";
    },

    /** List the observation names the run requested via `--observe`. */
    observed(): string[] {
        return Watch.listed();
    },

    /** Resolve and create the parent directory for a scenario artifact file. */
    async artifactPath(scenario: Scenario, name: string): Promise<string> {
        // place artifacts under the scenario's directory, and its matrix cell's within it
        const { files, process } = testHost();
        const cell = Matrix.listed().cellOf(scenario);
        const directory = join(
            process.workingDirectory,
            ARTIFACT_DIRECTORY,
            scenario.name,
            ...(cell === undefined ? [] : [cell.name]),
        );
        await files.mkdir(directory, { recursive: true });

        return join(directory, name);
    },

    /** Write a file of a scenario's run below the package, a data URL as its bytes. */
    async save(scenario: Scenario, name: string, value: JsonValue): Promise<string> {
        // write below the scenario's directory, and its matrix cell's within it
        const { files } = testHost();
        const path = await Driver.artifactPath(scenario, name);

        // write a data URL's bytes, a string as text, anything else as JSON
        const data = typeof value === "string" ? DATA_URL.exec(value) : null;
        if (data !== null) {
            await files.writeFile(
                path,
                Uint8Array.fromBase64(present(data[1], "a data URL's bytes")),
            );
        } else {
            await files.writeTextFile(
                path,
                typeof value === "string" ? value : JSON.stringify(value),
            );
        }

        return path;
    },

    /** Save the failure's observations after a failed step, listing where they went. */
    async saveFailure(
        driver: Driver,
        scenario: Scenario,
        index: number,
        files: Readonly<Record<string, unknown>>,
    ): Promise<string[]> {
        const saved: string[] = [];
        for (const [name, observation] of Object.entries(files)) {
            // read the observation, and write it beside the step's number
            try {
                const value = await driver.observe(observation);
                const path = await Driver.save(scenario, `${index + 1}.${name}`, value);
                saved.push(`step ${index + 1} saved '${path}'`);
            } catch (error) {
                saved.push(
                    `step ${index + 1} could not save '${name}': ${Failure.of(error).message}`,
                );
            }
        }

        return saved;
    },

    /** Read the moment a scenario's world starts at: its `start` global, else the run's own. */
    moment(scenario: Scenario): number {
        // read the world's globals among the display globals beside them
        const { start } = SimulationGlobals.loose().parse(scenario.globals ?? {});

        return start === undefined ? TEST_START : Date.parse(start);
    },

    /** Print how long a step or a part of a driver's start took, as the run goes. */
    report(scenario: Scenario, step: string, started: number): void {
        // print the step with its scenario's cell, if the run has a matrix
        const { clock, process } = testHost();
        const seconds = ((clock.now() - started) / MILLISECONDS_PER_SECOND).toFixed(1);
        process.stderr.writeSync(`${nameOf(scenario)}: ${step} ${seconds} s\n`);
    },

    /** Read a driver's costs so far: host, CPU and world time, and its world's statements. */
    async cost(driver: Driver): Promise<StepCost> {
        // read the host's clock and usage, and the world's statement count without per-step OTLP flushes
        const { clock, process } = testHost();
        const { user, system } = process.usage();
        const { telemetry } = driver.simulation;
        const { span } = TelemetryScope.of(import.meta.destack.package, telemetry);
        const counts = await span("destack.test.step.counts", {}, async () => telemetry.counts());

        return {
            host: clock.now(),
            cpu: user + system,
            world: driver.simulation.clock.now(),
            statements: counts[STATEMENTS] ?? 0,
        };
    },

    /** Print what a step cost since an earlier reading, its host times bounding it in a trace. */
    async measure(
        driver: Driver,
        scenario: Scenario,
        step: string,
        started: StepCost,
    ): Promise<StepCost> {
        // read the costs, and print their growth with the host times
        const { process } = testHost();
        const ended = await Driver.cost(driver);
        const host = (ended.host - started.host) / MILLISECONDS_PER_SECOND;
        const world = (ended.world - started.world) / MILLISECONDS_PER_SECOND;
        const cpu = ended.cpu - started.cpu;
        const statements = ended.statements - started.statements;
        process.stderr.writeSync(
            `${nameOf(scenario)}: ${step} cost ${host.toFixed(1)} s, ${cpu.toFixed(1)} s CPU, ${world.toFixed(1)} s simulated, ${String(statements)} statements, host ${String(started.host)}..${String(ended.host)}\n`,
        );

        return ended;
    },

    /** Read the image a scenario ends in, built once per run under the store's lock. */
    async image(scenario: Scenario, type: DriverType): Promise<SimulationImage> {
        return await imageOf(scenario, type, Driver.moment(scenario));
    },

    /** Open the world a scenario ends in, from its image, as a test's world. */
    async world(scenario: Scenario, type: DriverType): Promise<Simulation> {
        const image = await Driver.image(scenario, type);

        return testSimulation({ image, isBridged: type.isBridged });
    },

    /** Start a driver of a type on a scenario, in a world restored at its start. */
    async start<Type extends DriverType>(
        scenario: Scenario,
        type: Type,
    ): Promise<Awaited<ReturnType<Type["start"]>>> {
        // open the world, disposed once the test finishes
        const simulation = await worldOf(scenario, type, Driver.moment(scenario));
        onTestFinished(() => simulation[Symbol.asyncDispose]());

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a type's start answers its own driver
        return (await type.start(scenario, simulation, undefined)) as Awaited<
            ReturnType<Type["start"]>
        >;
    },

    /** Play a scenario's own steps and checks through a driver, measuring its operations. */
    async play(
        driver: Driver,
        scenario: Scenario,
        options: {
            /** The tier it plays in, which sets the repetitions. */
            readonly tier: TestTier;
            /** The steps it takes, every one when absent, checking the end only after the last. */
            readonly until?: number;
            /** The observations the driver saves to files, by file name. */
            readonly files: Readonly<Record<string, unknown>>;
            /** Run-level recording files captured by the driver outside per-step observations. */
            readonly recordings?: readonly string[];
            /** The milliseconds each take of a step may take. */
            readonly limit: number;
        },
    ): Promise<Playthrough> {
        // take each step up to the last asked for, measuring operations and checking observations
        const { process } = testHost();
        const { tier, until, files, recordings = [] } = options;
        const resolved = resolve(scenario, tier);
        const when = resolved.when.slice(0, until);
        const then = until === undefined ? resolved.then : [];
        const start = await recordingOf(driver);
        let latest: Recording | undefined = start;
        const failures: string[] = [];
        const measurements: Measurement[] = [];
        const fingerprints: number[] = [];
        const watched = new Watch(Watch.listed(), files, recordings);
        await watched.read(driver, scenario, 0);
        let cost = await Driver.cost(driver);
        let ending: "complete" | "broken" | "halted" = "complete";
        const saved: string[] = [];
        for (const [index, entry] of when.entries()) {
            // take the step within its limit, the step limit for each take
            const failed = failures.length;
            const { times = 1, warmup = 0 } = Operation.of(entry);
            const limit = options.limit * (times + warmup);
            try {
                // profile the step when the run profiles and the step runs here
                const profiler =
                    Driver.isProfiling() && driver.isProfiling !== true && tier !== "bench"
                        ? await CpuProfiler.start()
                        : undefined;
                let taken: Awaited<ReturnType<typeof take>> | undefined;
                try {
                    taken = await within(take(driver, entry, process.usage, tier, latest), limit);
                } finally {
                    // save the step's profile
                    const profile = await profiler?.stop();
                    if (profile !== undefined) {
                        await Driver.save(scenario, `${index}.cpuprofile`, profile);
                    }
                }

                // save what the page shows within a step's limit, before the halt
                if (taken === undefined) {
                    const saving = Driver.saveFailure(driver, scenario, index, files);
                    saved.push(
                        ...((await within(saving, options.limit)) ?? [
                            `step ${index + 1} could not save within ${options.limit} ms`,
                        ]),
                    );

                    // halt the driver and end the play
                    const halted = (await driver.halt?.()) ?? "";
                    failures.push(
                        `${labelOf(entry)}: did not finish within ${limit} ms\n${halted}`,
                    );
                    ending = "halted";
                    break;
                }

                // add its failures and its measurement, reusing the latest recording when fresh
                latest = taken.recorded;
                failures.push(...taken.failures);
                if (taken.measurement !== undefined) {
                    measurements.push(taken.measurement);
                }
            } catch (error) {
                failures.push(`${labelOf(entry)}: ${Failure.of(error).message}`);
                saved.push(...(await Driver.saveFailure(driver, scenario, index, files)));
                ending = "broken";
                break;
            }
            cost = await Driver.measure(driver, scenario, labelOf(entry), cost);
            await watched.read(driver, scenario, index + 1);

            // save what the page shows after a step whose checks failed
            if (failures.length > failed) {
                saved.push(...(await Driver.saveFailure(driver, scenario, index, files)));
            }
            fingerprints.push(driver.fingerprint());
        }

        // check the end of a complete play
        const ended = ending === "complete" ? await observe(driver, then, "the end") : [];

        // save what the page shows once the end fails
        if (ended.length > 0) {
            saved.push(...(await Driver.saveFailure(driver, scenario, when.length, files)));
        }

        // check the play's telemetry, then read the error records, past the halted driver's flush
        const recording =
            ending === "halted"
                ? await Recording.read(driver.simulation.telemetry)
                : (latest ?? (await recordingOf(driver)));
        const played = recording.since(start);
        failures.push(...ended, ...played.failures("the play", 1, then));
        const declared = [
            ...then,
            ...when.flatMap((entry) => (Operation.is(entry) ? (entry.then ?? []) : [])),
        ];
        const errors = played.undeclaredErrors(declared);

        // save what the page shows once a play fails without a save
        const isFailed = failures.length > 0 || errors.length > 0;
        if (isFailed && saved.length === 0 && ending !== "halted") {
            saved.push(...(await Driver.saveFailure(driver, scenario, when.length, files)));
        }
        failures.push(...saved);

        // dump the world's telemetry when benched
        const telemetry =
            tier === "bench"
                ? [
                      OtlpExport.traces(driver.simulation.telemetry.spans),
                      OtlpExport.logs(driver.simulation.telemetry.logs),
                      ...(await driver.simulation.telemetry.metrics()).map((each) =>
                          OtlpExport.metrics(each),
                      ),
                  ]
                : [];

        return { failures, measurements, fingerprints, errors, telemetry };
    },
};

/** Play a scenario as a test in a world restored at its start, in each cell of the run's matrix. */
export function testScenario(scenario: Scenario, types: readonly DriverType[]): void {
    // pick its driver by its interaction, then read the run's tier and matrix
    const interaction = present(scenario.interaction, `the interaction of '${scenario.name}'`);
    const type = driverOf(interaction, scenario.name, types);
    const tier = present(inject("tier"), "a test tier");
    const matrix = Matrix.listed();

    // list an example as skipped outside a bench, unless the run observes it
    if (tier !== "bench" && !Scenario.isChecked(scenario) && Watch.listed().length === 0) {
        test.skip(scenario.name, () => {});

        return;
    }

    // prepare the driver and build the start's image before the tests, outside test timeouts
    const { prepare } = type;
    if (prepare !== undefined) {
        beforeAll(async () => {
            await prepare();
        }, PREPARE_MILLISECONDS);
    }
    const { from } = scenario;
    if (from !== undefined && type.from !== "replay") {
        beforeAll(async () => {
            await imageOf(from, type, Driver.moment(scenario));
        }, BUILD_MILLISECONDS + BUILD_GRACE_MILLISECONDS);
    }

    // play it once without a matrix
    if (matrix.axes.length === 0) {
        testOnce(scenario, type, tier);
    }
    // refuse a bench's matrix, whose measurements one cell alone compares
    else if (tier === "bench") {
        throw new TypeError(`scenario '${scenario.name}' is invalid: a bench plays no matrix`);
    }
    // play each cell as a test of its own, side by side where the drivers allow, then sheet their pictures
    else {
        const cells = matrix.scenarios(scenario).map((each) => ({ ...each, name: each.cell.name }));
        const options = { concurrent: type.isConcurrent && !Driver.isProfiling() };
        test.for(cells)(`${scenario.name} $name`, options, async (cell, context) => {
            const played = await playthrough(cell.scenario, type, tier, context);
            context.expect({ failures: played.failures, errors: played.errors }).toEqual({
                failures: [],
                errors: [],
            });
        });
        afterAll(async () => {
            const { process } = testHost();
            const directory = join(process.workingDirectory, ARTIFACT_DIRECTORY);
            for (const path of await matrix.sheet(scenario, directory)) {
                process.stderr.writeSync(`${scenario.name}:   sheet ${path}\n`);
            }
        });
    }
}

/** Play a scenario once as a test, saving a bench's results and replaying its seed when asked. */
function testOnce(scenario: Scenario, type: DriverType, tier: TestTier): void {
    // play side by side where the driver allows, except a bench or profiled run
    const options = { concurrent: type.isConcurrent && tier !== "bench" && !Driver.isProfiling() };
    test(scenario.name, options, async (context) => {
        // play it and save a bench's results, again in a fresh world for each counted run
        const first = await playthrough(scenario, type, tier, context);
        const { variables } = testHost().process;
        if (tier === "bench") {
            const configuration = await configurationOf(scenario, type);
            const baseline = variables[BASELINE_VARIABLE] ?? String(configuration["commit"]);
            const count = schema
                .int()
                .min(1)
                .parse(Number(variables[COUNT_VARIABLE] ?? "1"));
            for (let run = 0; run < count; run += 1) {
                const played = run === 0 ? first : await playthrough(scenario, type, tier, context);
                const named = played.measurements.filter((each) => each.operation !== undefined);
                await save(scenario, named, played.telemetry, configuration, baseline);
            }
        }

        // expect every check to pass
        expect({ failures: first.failures, errors: first.errors }).toEqual({
            failures: [],
            errors: [],
        });

        // replay the seed when asked
        if (variables[REPLAY_VARIABLE] === "1") {
            const second = await playthrough(scenario, type, tier, context);
            expect(checkDeterminism(scenario, first, second, tier)).toBeUndefined();
        }
    });
}

/** Play the scenarios a test file exports as tests. */
export function testModule(
    exports: Readonly<Record<string, unknown>>,
    types: readonly DriverType[],
    module: string,
): void {
    // play a test file's own scenarios, never those of a module it imports
    const [path] = module.split("?");
    if (path !== expect.getState().testPath) {
        return;
    }

    // play each scenario through its interaction, else through rendering
    const played = Object.values(exports)
        .filter(isScenario)
        .flatMap((each) =>
            each.interaction !== undefined
                ? [each]
                : each.render === undefined
                  ? []
                  : [{ ...each, interaction: renderingType(types).interaction }],
        );
    for (const exported of played) {
        testScenario(exported, types);
    }
}

/** Take the one driver type of a run that renders scenarios without an interaction. */
function renderingType(types: readonly DriverType[]): DriverType {
    // require exactly one
    const rendering = types.filter((each) => each.isRendering);
    const [type] = rendering;
    if (type === undefined || rendering.length > 1) {
        throw new TypeError(
            `a run rendering scenarios is invalid: it has '${String(rendering.length)}' rendering drivers, not one`,
        );
    }

    return type;
}

/** Open a world at a scenario's start and moment: its start's image, else a fresh world. */
async function worldOf(scenario: Scenario, type: DriverType, start: number): Promise<Simulation> {
    // start from nothing for a driver replaying the scenario it continues, else restore its image
    const options = { ...testSimulationOptions(), isBridged: type.isBridged };
    if (scenario.from === undefined || type.from === "replay") {
        return new Simulation({ ...options, seed: SEED, start });
    }
    const image = await imageOf(scenario.from, type, start);

    return Simulation.restore(image, scenario.name, options);
}

/** Read a scenario's end image from a world at a moment, playing it once into the run's store. */
async function imageOf(
    scenario: Scenario,
    type: DriverType,
    start: number,
): Promise<SimulationImage> {
    // key it by the scenario and the moment its world starts at
    const key = `${scenario.package.name}/${scenario.name}@${new Date(start).toISOString()}`;

    return (await testImageStore(scenario.package.name)).image(key, async (directory) => {
        // fail a build that runs past the deadline
        const deadline = new AbortController();
        const seconds = BUILD_MILLISECONDS / MILLISECONDS_PER_SECOND;
        const stalled = testHost()
            .clock.sleep(BUILD_MILLISECONDS, deadline.signal)
            .then(
                () => Promise.reject(new Error(`building image '${key}' took over ${seconds} s`)),
                () => new Promise<never>(() => {}),
            );
        try {
            return await Promise.race([build(scenario, type, start, directory), stalled]);
        } finally {
            deadline.abort();
        }
    });
}

/** Play a scenario in a world at its start. */
async function build(
    scenario: Scenario,
    type: DriverType,
    start: number,
    directory: string,
): Promise<SimulationImage> {
    // play it in a world at its start, traced once the play fails
    await using simulation = await worldOf(scenario, type, start);
    const { files, process } = testHost();
    const trace = new Trace(process.workingDirectory, `image ${scenario.name}`);

    return await trace.build(
        () => play(scenario, type, simulation, directory),
        () => exportWorld(simulation),
        files,
    );
}

/** Play a scenario and image its settled world. */
async function play(
    scenario: Scenario,
    type: DriverType,
    simulation: Simulation,
    directory: string,
): Promise<SimulationImage> {
    // play it and refuse a failed play
    await using driver = await type.start(scenario, simulation, undefined);
    const played = await Driver.play(driver, scenario, {
        tier: "scenario",
        files: type.files,
        ...(type.recordings === undefined ? {} : { recordings: type.recordings }),
        limit: STEP_LIMIT,
    });
    if (played.failures.length > 0) {
        throw new TypeError(`scenario '${scenario.name}' failed: '${played.failures.join("; ")}'`);
    }

    // image it once its work settled
    await simulation.idle();

    return await simulation.image(directory);
}

/** Play a scenario once through a new driver, in a fresh world at its start. */
async function playthrough(
    scenario: Scenario,
    type: DriverType,
    tier: TestTier,
    testContext: TestContext,
): Promise<Playthrough> {
    // start the driver in a world at the scenario's start, both disposed once played
    const started = testHost().clock.now();
    await using simulation = await worldOf(scenario, type, Driver.moment(scenario));
    await using driver = await Promise.resolve(type.start(scenario, simulation, testContext)).catch(
        async (error: unknown) => {
            // write the world's trace of a failed start beside the error
            const trace = new Trace(testHost().process.workingDirectory, testContext.task.name);
            const path = await trace.write(0, exportWorld(simulation), testHost().files);
            throw new TypeError(`scenario start is invalid: the world's trace saved '${path}'`, {
                cause: error,
            });
        },
    );
    Driver.report(scenario, "start", started);
    const played = await Driver.play(driver, scenario, {
        tier,
        files: type.files,
        ...(type.recordings === undefined ? {} : { recordings: type.recordings }),
        limit: STEP_LIMIT,
    });
    // write a failed or traced cell's world trace under the cell's test, as cells run side by side
    const isFailed = played.failures.length > 0 || played.errors.length > 0;
    const { files, process } = testHost();
    if (!isFailed && process.variables[TRACE_VARIABLE] !== "1") {
        return played;
    }
    const trace = new Trace(process.workingDirectory, testContext.task.name);
    const path = await trace.write(0, exportWorld(simulation), files);
    if (!isFailed) {
        return played;
    }

    return { ...played, failures: [...played.failures, `the world's trace saved '${path}'`] };
}

/** Resolve a scenario's parameters for a tier. */
function resolve(
    scenario: Scenario,
    tier: TestTier,
): {
    readonly when: readonly unknown[];
    readonly then: readonly Check[];
} {
    // set the repetition parameters to one outside the bench (Go's -benchtime=1x)
    const parameters = tier === "bench" ? scenario.parameters : Scenario.once(scenario);

    // resolve the steps, then the end's checks
    const when = scenario.when.map((step) => Reference.resolve(step, parameters));
    const then = schema
        .array(Check)
        .parse(scenario.then.map((check) => Reference.resolve(check, parameters)));

    return { when, then };
}

/** Name the first step two plays differ after, none when they agree. */
export function checkDeterminism(
    scenario: Scenario,
    first: Playthrough,
    second: Playthrough,
    tier: TestTier,
): string | undefined {
    const index = first.fingerprints.findIndex(
        (fingerprint, at) => second.fingerprints[at] !== fingerprint,
    );
    const entry = resolve(scenario, tier).when[index];

    return entry === undefined ? undefined : `step ${index}: ${labelOf(entry)}`;
}

/** Select the driver types among a module's exports. */
export function driversOf(exports: Readonly<Record<string, unknown>>): DriverType[] {
    return Object.values(exports).filter((value) => isDriverType(value));
}

/** Pick the driver type of an interaction. */
function driverOf<Type extends DriverType>(
    interaction: Interaction,
    name: string,
    types: readonly Type[],
): Type {
    const type = types.find((candidate) => candidate.interaction.name === interaction.name);
    if (type === undefined) {
        throw new TypeError(`driver for interaction '${interaction.name}' of '${name}' not found`);
    }

    return type;
}

/** Read a scenario's configuration. */
async function configurationOf(scenario: Scenario, type: DriverType): Promise<Configuration> {
    // read the commit, marked dirty for a changed tree
    const { host, process } = testHost();
    const output = async (command: readonly string[]) => {
        const { stdout } = await process.spawn(command).output();

        return new TextDecoder().decode(stdout).trim();
    };
    const commit = await output(["git", "rev-parse", "--short", "HEAD"]);
    const isDirty = (await output(["git", "status", "--porcelain"])) !== "";

    // read the machine and its load (pyperf)
    const memory = Math.round(host.memory / BYTES_PER_GIBIBYTE);
    const load = host.load().map((each) => each.toFixed(2));

    return {
        pkg: scenario.package.name,
        ...inject("targets"),
        ...type.configuration,
        os: host.os,
        arch: host.architecture,
        cpu: host.processor,
        "cpu-count": String(host.processors),
        memory: `${memory} GiB`,
        "load-average": load.join(" "),
        hostname: host.hostname,
        date: new Date(testHost().clock.now()).toISOString(),
        commit: isDirty ? `${commit}-dirty` : commit,
    };
}

/** Save a scenario's measurements and telemetry. */
async function save(
    scenario: Scenario,
    measured: readonly Measurement[],
    telemetry: readonly OtlpExport[],
    configuration: Configuration,
    baseline: string,
): Promise<void> {
    // find the workspace with the lockfile
    const { files, process } = testHost();
    let root = process.workingDirectory;
    while (!(await files.exists(join(root, LOCKFILE))) && dirname(root) !== root) {
        root = dirname(root);
    }

    // write the measurements and telemetry in the workspace, else in the package directory
    const benches = (await files.exists(join(root, LOCKFILE)))
        ? join(root, BENCH_DIRECTORY)
        : join(process.workingDirectory, PACKAGE_BENCH_DIRECTORY);
    const directory = join(benches, baseline, scenario.package.name);
    const name = [scenario.name, ...Object.values(inject("targets") ?? {})].join("-");
    await files.mkdir(directory, { recursive: true });

    // add this run's lines and telemetry to the earlier runs' (Go's -count)
    await files.writeTextFile(
        join(directory, `${name}.txt`),
        format(scenario, measured, configuration),
        { append: true },
    );

    // write each operation's spans and profile, a later counted run's replacing an earlier one's
    for (const { operation, profile, trace } of measured) {
        await files.writeTextFile(
            join(directory, `${name}-${operation ?? "step"}.otlp.jsonl`),
            `${JSON.stringify(trace.body)}\n`,
        );
        if (profile !== undefined) {
            await files.writeTextFile(
                join(directory, `${name}-${operation ?? "step"}.cpuprofile`),
                JSON.stringify(profile),
            );
        }
    }
    await files.writeTextFile(
        join(directory, `${name}.otlp.jsonl`),
        telemetry.map((each) => `${JSON.stringify(each.body)}\n`).join(""),
        { append: true },
    );
}

/** Write results in Go's benchmark format. */
export function format(
    scenario: Scenario,
    measured: readonly Measurement[],
    configuration: Configuration,
): string {
    // write the configuration
    const header = Object.entries(configuration).map(([key, value]) => `${key}: ${value}`);

    // write a line per operation
    const lines = measured.map((measurement) => {
        // read the measurement
        const { operation, times, startedAt, host, cpu, world, counters } = measurement;

        // write the times, quantiles and counters
        const parameters = Object.entries(scenario.parameters).map(
            ([key, value]) => `/${key}=${value}`,
        );
        const name = `Benchmark${pascal(scenario.name)}${parameters.join("")}/op=${operation}`;
        const ordered = host.toSorted((left, right) => left - right);
        const total = host.reduce((sum, seconds) => sum + seconds, 0);
        const values = [
            `${total / times} sec/op`,
            `${quantile(ordered, 0.5)} p50-sec/op`,
            `${quantile(ordered, 0.95)} p95-sec/op`,
            `${cpu / times} cpu-sec/op`,
            `${world / times} world-sec/op`,
            `${startedAt} start-unix-ms`,
            ...Object.entries(counters).map(([unit, value]) => `${value / times} ${unit}/op`),
        ];

        return `${name} ${times} ${values.join(" ")}`;
    });

    return `${[...header, "", ...lines].join("\n")}\n`;
}

/** Take a step through a driver, requiring the refusal it expects when it names one. */
async function act(driver: Driver, entry: unknown): Promise<void> {
    // take a step that expects no refusal
    const step = Operation.step(entry);
    const { refuses } = Operation.of(entry);
    if (refuses === undefined) {
        await driver.act(step);

        return;
    }

    // take it, reading the reason of the refusal it met
    const refused = await Promise.resolve()
        .then(async () => driver.act(step))
        .then(
            () => undefined,
            (error: unknown) => codeOf(error),
        );
    if (refused !== refuses) {
        throw new TypeError(
            refused === undefined
                ? `succeeded, not refused with '${refuses}'`
                : `refused with '${refused}', not with '${refuses}'`,
        );
    }
}

/** Read a refusal's stable cause: its reason, else its call error code. */
function codeOf(error: unknown): string | undefined {
    // read the reason, else the code
    const read = (key: string): unknown =>
        typeof error === "object" && error !== null ? Reflect.get(error, key) : undefined;
    const reason = read("reason");
    const code = read("code");

    return typeof reason === "string" ? reason : typeof code === "string" ? code : undefined;
}

/** Read a quantile of sorted values by its nearest rank. */
function quantile(sorted: readonly number[], fraction: number): number {
    // take the value at the fraction's rank
    const rank = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);

    return present(sorted[Math.max(0, rank)], "a measured repetition");
}

/** Read everything a driver's world recorded so far, outside processes' telemetry included. */
async function recordingOf(driver: Driver): Promise<Recording> {
    await driver.flush?.();

    return await Recording.read(driver.simulation.telemetry);
}

/** Take a step: act once, or measure an operation and check what it promises. */
async function take(
    driver: Driver,
    entry: unknown,
    usage: () => { readonly user: number; readonly system: number },
    tier: TestTier,
    latest: Recording | undefined,
): Promise<{
    readonly failures: string[];
    readonly measurement: Measurement | undefined;
    readonly recorded: Recording | undefined;
}> {
    // measure an operation, then check it
    if (Operation.is(entry)) {
        const { measurement, recorded } = await measure(driver, entry, usage, tier, latest);
        const failed = await observe(driver, entry.then ?? [], labelOf(entry));

        return { failures: [...measurement.failures, ...failed], measurement, recorded };
    }
    // else act once
    else {
        await act(driver, Reference.repeat(entry, 0));

        return { failures: [], measurement: undefined, recorded: undefined };
    }
}

/** Wait for some work within a limit, absent once the limit passes first. */
async function within<Value>(work: Promise<Value>, limit: number): Promise<Value | undefined> {
    // wait for the work or the limit
    const deadline = new AbortController();
    const late = testHost()
        .clock.sleep(limit, deadline.signal)
        .then(
            (): undefined => undefined,
            (error: unknown): undefined => {
                // end once the work came first
                if (!deadline.signal.aborted) {
                    throw error;
                }

                return undefined;
            },
        );

    // ignore the failure of late work, since the halt explains it
    work.catch(() => undefined);
    try {
        return await Promise.race([work, late]);
    } finally {
        deadline.abort();
    }
}

/** Measure an operation's repetitions. */
async function measure(
    driver: Driver,
    operation: Operation,
    usage: () => { readonly user: number; readonly system: number },
    tier: TestTier,
    latest: Recording | undefined,
): Promise<{ readonly measurement: Measurement; readonly recorded: Recording | undefined }> {
    // check metric growth only on the bench, in a seeded world
    const isSeeded = Object.values(inject("targets") ?? {}).every(
        (target) => !EXTERNAL_TARGETS.has(target),
    );
    const isMeasured = isSeeded && tier === "bench";
    const checks = (operation.then ?? []).filter((check) => isMeasured || !("metric" in check));
    const needsRecording =
        tier === "bench" ||
        checks.some((check) => "spans" in check || "logs" in check || "metric" in check);

    // warm up, then time each repetition
    const warmup = operation.warmup ?? 0;
    for (let repetition = 0; repetition < warmup; repetition += 1) {
        await act(driver, Reference.repeat(operation, repetition));
    }
    const before = {
        usage: usage(),
        now: driver.simulation.clock.now(),
        recorded: needsRecording
            ? warmup === 0 && latest !== undefined
                ? latest
                : await recordingOf(driver)
            : undefined,
    };
    const host: number[] = [];
    const startedAt = testHost().clock.now();
    const times = operation.times ?? 1;
    const isProfiling = Driver.isProfiling();
    const profiler = isProfiling ? await CpuProfiler.start() : undefined;
    for (let repetition = 0; repetition < times; repetition += 1) {
        const acted = Clock.monotonic.now();
        await act(driver, Reference.repeat(operation, warmup + repetition));
        host.push((Clock.monotonic.now() - acted) / MILLISECONDS_PER_SECOND);
    }
    const profile = await profiler?.stop();
    const after = {
        usage: usage(),
        now: driver.simulation.clock.now(),
        recorded: needsRecording ? await recordingOf(driver) : undefined,
    };

    // record the totals and the failed checks
    const cpu = after.usage.user + after.usage.system - before.usage.user - before.usage.system;
    const emitted =
        before.recorded !== undefined && after.recorded !== undefined
            ? after.recorded.since(before.recorded)
            : undefined;

    return {
        measurement: {
            operation: operation.operation,
            times,
            startedAt,
            host,
            cpu,
            world: (after.now - before.now) / MILLISECONDS_PER_SECOND,
            counters:
                emitted === undefined
                    ? {}
                    : {
                          ...emitted.counters(),
                          ...emitted.work(),
                          ...emitted.outermost(),
                          ...emitted.queries(),
                          ...emitted.rows(),
                          ...emitted.reads(),
                          ...emitted.wakes(),
                          ...emitted.listings(),
                      },
            failures:
                emitted === undefined ? [] : emitted.failures(labelOf(operation), times, checks),
            profile,
            trace: OtlpExport.traces(emitted === undefined ? [] : emitted.spans),
        },
        recorded: after.recorded,
    };
}

/** A CPU profile of this process through the inspector, as DevTools and speedscope read it. */
class CpuProfiler {
    /** The inspector session sampling the process. */
    readonly #session: Session;

    /** Keep a session that samples. */
    private constructor(session: Session) {
        this.#session = session;
    }

    /** Start sampling this process. */
    static async start(): Promise<CpuProfiler> {
        // sample this process from now on
        const session = new Session();
        session.connect();
        await session.post("Profiler.enable");
        await session.post("Profiler.start");

        return new CpuProfiler(session);
    }

    /** Stop sampling and read the profile. */
    async stop(): Promise<JsonValue> {
        // stop sampling, then read the profile
        const { profile } = await this.#session.post("Profiler.stop");
        this.#session.disconnect();

        return schema.json().parse(profile);
    }
}

/** The observations a run reads after each step, printing or saving each change. */
class Watch {
    /** The observations by file name, such as `markup.html`, or name alone, such as `focused`. */
    readonly #names: readonly string[];
    /** The observations the driver saves to files, by file name. */
    readonly #files: Readonly<Record<string, unknown>>;
    /** Run-level recording files handled by the driver itself. */
    readonly #recordings: ReadonlySet<string>;
    /** The last value of each, as JSON. */
    readonly #last = new Map<string, string>();

    /** Watch some observations by file name, among the files the driver saves. */
    constructor(
        names: readonly string[],
        files: Readonly<Record<string, unknown>>,
        recordings: readonly string[] = [],
    ) {
        this.#names = names;
        this.#files = files;
        this.#recordings = new Set(recordings);
    }

    /** List the observations the run asks for. */
    static listed(): string[] {
        const listed = testHost().process.variables[OBSERVE_VARIABLE] ?? "";

        return listed.split(",").filter((name) => name !== "");
    }

    /** Read each observation after a step, printing a changed value or saving it to its file. */
    async read(driver: Driver, scenario: Scenario, step: number): Promise<void> {
        const { process } = testHost();
        for (const name of this.#names) {
            // run-level recordings are finalized when the driver closes
            if (this.#recordings.has(name)) {
                continue;
            }
            // skip a file the driver does not save, telling so before the first step
            const isFile = name.includes(".");
            if (isFile && !Object.hasOwn(this.#files, name)) {
                if (step === 0) {
                    process.stderr.writeSync(
                        `${scenario.name}:   ${name} skipped: the driver saves none\n`,
                    );
                }
                continue;
            }

            // read it
            const [kind = name] = name.split(".");
            const value = await driver.observe({ [kind]: {} });
            const serialized = JSON.stringify(value);
            const isChanged = this.#last.get(name) !== serialized;
            this.#last.set(name, serialized);

            // save a changed one with a file name
            if (isChanged && isFile) {
                const path = await Driver.save(scenario, `${step}.${name}`, value);
                process.stderr.writeSync(`${scenario.name}:   ${name} ${path}\n`);
            }
            // print any other changed one
            else if (isChanged) {
                process.stderr.writeSync(`${scenario.name}:   ${name} ${serialized}\n`);
            }
        }
    }
}

/** List the failed observation checks. */
async function observe(driver: Driver, checks: readonly Check[], label: string): Promise<string[]> {
    const failures: string[] = [];
    for (const check of checks) {
        // leave telemetry to the recording
        if (TelemetryCheck.is(check)) {
            continue;
        }

        // compare the observation with its limit, else with the expected value
        const { is, atMost, ...observation } = check;
        const value = await driver.observe(observation);
        const observed = `${label} observed ${JSON.stringify(observation)} as ${JSON.stringify(value)}`;
        if (atMost !== undefined && !(typeof value === "number" && value <= atMost)) {
            failures.push(`${observed}, not a number of at most ${atMost}`);
        } else if (atMost === undefined && !isDeepStrictEqual(value, is)) {
            failures.push(`${observed}, not ${JSON.stringify(is)}`);
        }
    }

    return failures;
}

/** Name a step by its operation, else its JSON. */
function labelOf(entry: unknown): string {
    const { operation } = Operation.of(entry);

    return operation ?? JSON.stringify(Operation.step(entry));
}

/** Write a kebab-case or dotted name in PascalCase, as Go names benchmarks. */
function pascal(name: string): string {
    return name
        .split(/[-.]/u)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join("");
}

/** Read a scenario's name, with its cell if the run has a matrix. */
function nameOf(scenario: Scenario): string {
    const cell = Matrix.listed().cellOf(scenario);

    return cell === undefined ? scenario.name : `${scenario.name} ${cell.name}`;
}

/** Report whether a module export is a scenario. */
function isScenario(value: unknown): value is Scenario {
    return (
        typeof value === "object" && value !== null && "kind" in value && value.kind === "scenario"
    );
}

/** Report whether a value is a driver type. */
function isDriverType(value: unknown): value is DriverType {
    return (
        (typeof value === "object" || typeof value === "function") &&
        value !== null &&
        "interaction" in value &&
        "configuration" in value &&
        "from" in value &&
        "files" in value &&
        "start" in value &&
        typeof value.start === "function"
    );
}
