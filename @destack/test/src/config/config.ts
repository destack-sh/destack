import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as vitest from "vitest/config";
import type { TestProjectInlineConfiguration, ViteUserConfig } from "vitest/config";
import { type Plugin, type PluginOption, searchForWorkspaceRoot } from "vite";
import { modulePlugin } from "@destack/package/vite";
import { ModuleTransformer } from "@destack/package/transform";
import { Resolver } from "@destack/package/resolver";
import { DependencyName } from "@destack/package";
import {
    type DirectoryEntry,
    type Environment,
    type FileSystem,
    FileSystemError,
} from "@destack/environment";
import { BunFileSystem } from "@destack/environment/bun";
import { Digest, present, schema, Version } from "@destack/schema";
import type { TestMatrix } from "../project/index.ts";
import { TEST_TIERS, type TestTier } from "./tier.ts";
import { Trace } from "./trace.ts";
import { RESULTS_VARIABLE, TIERS_VARIABLE } from "./variable.ts";
import type { WorldSummary } from "../world/world.ts";
import type { Reporter, TestCase, TestModule, TestProject, Vitest } from "vitest/node";

/** The milliseconds in a second. */
const MILLISECONDS_PER_SECOND = 1000;

/** The modules whose exported scenarios a run plays as tests. */
const SCENARIO_MODULE = /\.scenario\.tsx?$/u;

/** The shared test options: one module graph per worker, cached modules, and quick polls. */
const TEST = { isolate: false, fsModuleCache: true } as const;

/** The test server options, whose dependencies the runner leaves to Bun or inlines. */
type TestServer = NonNullable<ViteUserConfig["test"]>["server"];

/** Add the person's caches to the modules a test server leaves to Bun to load. */
function withCaches(
    server: TestServer,
    environment: Environment<"process">,
): NonNullable<TestServer> {
    // match the person's cache directory and the one the environment names
    const { variables } = environment.process;
    const named = variables["DESTACK_CACHE_DIRECTORY"];
    const caches = [
        BunFileSystem.cacheDirectoryOf(variables),
        ...(named === undefined ? [] : [named]),
    ];
    const external = caches.map((cache) => new RegExp(RegExp.escape(`${cache}/`), "u"));

    return {
        ...server,
        deps: { ...server?.deps, external: [...external, ...(server?.deps?.external ?? [])] },
    };
}

/** How often `expect.poll` rechecks in milliseconds, a local sync round trip taking a few. */
const POLL_INTERVAL = 5;

/** The test options a tier sets, which configurations leave to it. */
type TierOption = "testTimeout" | "hookTimeout" | "slowTestThreshold";

/** The test options of a tier: its hang ceiling, slow threshold, and setup files. */
function tierOptions(tier: TestTier, setupFiles: string | readonly string[] | undefined) {
    const { slow, hang } = TEST_TIERS[tier];

    return {
        testTimeout: hang,
        hookTimeout: hang,
        // run the configuration's own setup first, so the worker's setup imports over its globals
        setupFiles: [setupFiles ?? [], ABORT_SETUP].flat(),
        slowTestThreshold: slow,
        expect: { poll: { interval: POLL_INTERVAL, timeout: hang } },
        // measure one file at a time, so no benchmark shares the machine with another
        ...(tier === "bench" ? { fileParallelism: false } : {}),
    };
}

/** The setup each worker runs after the configuration's own. */
const ABORT_SETUP = new URL("../setup/abort.ts", import.meta.url).pathname;

/** The time past a test's hang limit for its own timeout to fail it, in milliseconds. */
const HANG_GRACE = 10_000;

/** How often the hang limits are checked outside the workers, in milliseconds. */
const HANG_INTERVAL = 1_000;

/** How long a hung run's workers are measured, past the one second `ps` resolves on Linux. */
const USAGE_INTERVAL = 3_000;

/** The seconds in a day. */
const SECONDS_PER_DAY = 86_400;

/** The symbol attaching a run's watchdog notifier to its Vitest instance across module loaders. */
const WATCHDOG_SYMBOL = Symbol.for("destack.watchdog");

/** A watchdog on each test file's hang limit, run outside the worker that a hang blocks. */
export class Watchdog {
    /** The run's clock and process, which a hang ends. */
    readonly #environment: Environment<"process">;
    /** The hang limit of a project's tests, absent for a project without one. */
    readonly #limitOf: (project: string) => number | undefined;
    /** The files workers run, by module, with their limits and last progress. */
    readonly #running = new Map<string, TestFile>();
    /** The modules the server transformed so far, for every file in its setup. */
    #transformed = 0;
    /** The last module the server transformed, and when. */
    #last: { readonly id: string; readonly at: number } | undefined;
    /** The last setup build phase reported, and when. */
    #phase: { readonly name: string; readonly at: number } | undefined;
    /** The modules loading or transforming, with their start times. */
    readonly #loading = new Map<string, number>();
    /** The Vite servers whose plugin pipeline attached this watchdog. */
    #attached = 0;

    /** Watch the files of a run, each by its project's limit. */
    constructor(
        limitOf: (project: string) => number | undefined,
        environment: Environment<"process">,
    ) {
        this.#limitOf = limitOf;
        this.#environment = environment;
    }

    /** Record progress on a setup phase for the Vitest run owning a project. */
    static note(project: TestProject, phase: string): void {
        const notify: unknown = Reflect.get(project.vitest, WATCHDOG_SYMBOL);
        if (typeof notify === "function") {
            Reflect.apply(notify, undefined, [phase]);
        }
    }

    /** Report each file's setup and tests, failing the run once one stops making progress. */
    reporter(): Reporter {
        let timer: number | undefined;
        const { clock } = this.#environment;

        return {
            onInit: (instance: Vitest) => {
                Reflect.set(instance, WATCHDOG_SYMBOL, (phase: string) => this.#notePhase(phase));
            },
            onTestRunStart: () => {
                timer = clock.setInterval(() => void this.#check(), HANG_INTERVAL);
            },
            onTestModuleQueued: (module: TestModule) => {
                // start a file's setup, which imports its modules
                const limit = this.#limitOf(module.project.name);
                if (limit !== undefined) {
                    const now = clock.now();
                    this.#running.set(module.id, {
                        project: module.project.name,
                        file: module.relativeModuleId,
                        test: undefined,
                        limit,
                        at: now,
                        queuedAt: now,
                        transformed: this.#transformed,
                    });
                }
            },
            onTestModuleStart: (module: TestModule) => this.#progress(module),
            onTestCaseReady: (test: TestCase) => this.#progress(test.module, test),
            onTestCaseResult: (test: TestCase) => this.#progress(test.module, test),
            onTestModuleEnd: (module: TestModule) => {
                this.#running.delete(module.id);
            },
            onTestRunEnd: () => {
                clock.clearInterval(timer);
            },
        };
    }

    /** Count each module the server transforms as progress of every file in its setup. */
    plugin(): Plugin {
        return {
            name: "destack-watchdog",
            configResolved: () => {
                this.#attached += 1;
            },
            // note each module from load through all transforms until the post-transform completes
            load: {
                order: "pre",
                handler: (id) => {
                    this.#loading.set(id, this.#environment.clock.now());
                },
            },
            transform: {
                order: "post",
                handler: (_code, id) => {
                    // note the module, then move each file in its setup on
                    const at = this.#environment.clock.now();
                    this.#transformed += 1;
                    this.#last = { id, at };
                    this.#loading.delete(id);
                    for (const [module, file] of this.#running) {
                        if (file.test === undefined) {
                            this.#running.set(module, { ...file, at });
                        }
                    }
                },
            },
        };
    }

    /** Record a setup or lazy build phase as progress for every running file. */
    #notePhase(name: string): void {
        const at = this.#environment.clock.now();
        this.#phase = { name, at };
        for (const [module, file] of this.#running) {
            this.#running.set(module, { ...file, at });
        }
    }

    /** Note progress on a file's every report, and the test it began. */
    #progress(module: TestModule, test?: TestCase): void {
        const known = this.#running.get(module.id);
        if (known !== undefined) {
            this.#running.set(module.id, {
                ...known,
                ...(test === undefined ? {} : { test }),
                at: this.#environment.clock.now(),
            });
        }
    }

    /** Fail the run once a file makes no progress past its limit and grace, ending the workers. */
    async #check(): Promise<void> {
        // find a file past its limit
        const { clock, process } = this.#environment;
        const now = clock.now();
        const hung = [...this.#running.values()].find(
            (file) => now - file.at > file.limit + HANG_GRACE,
        );
        if (hung === undefined) {
            return;
        }

        // stop following files, as the run ends with this one
        this.#running.clear();

        // measure the stall
        const stalled = `no progress for ${now - hung.at} ms, past its ${hung.limit} ms limit`;
        const { test } = hung;

        // say what a hung setup transformed
        if (test === undefined) {
            const detail = this.#describeSetup(hung, now);
            process.stderr.writeSync(
                `test '${hung.file} > its setup' hung: ${stalled}; ${detail}\n`,
            );
        }
        // say where a hung test's traces are
        else {
            const traces = new Trace(process.workingDirectory, test.name).path("*", "otlp.jsonl");
            process.stderr.writeSync(
                `test '${hung.file} > ${test.fullName}' hung: ${stalled}; its traces are at '${traces}'\n`,
            );
        }

        // say whether each worker spins or waits, then end them
        process.stderr.writeSync(`${await this.#usage()}\n`);
        await process.run(["pkill", "-KILL", "-P", String(process.id)]);
        process.exit(1);
    }

    /** Describe the CPU each worker used lately: all when it spins, none when it waits. */
    async #usage(): Promise<string> {
        // read the workers' CPU time twice, an interval apart
        const { clock } = this.#environment;
        const before = await this.#workerTimes();
        await clock.sleep(USAGE_INTERVAL);
        const after = await this.#workerTimes();

        // describe the CPU of each worker in both readings
        const used = [...after].flatMap(([id, times]) => {
            const earlier = before.get(id);

            return earlier === undefined
                ? []
                : [
                      `worker ${id} used ${times.own - earlier.own} s, ` +
                          `its child processes ${times.children - earlier.children} s`,
                  ];
        });

        return `CPU over the last ${USAGE_INTERVAL / 1000} s: ${used.join(", ")}`;
    }

    /** Read the CPU seconds each worker and its child processes used so far, by process id. */
    async #workerTimes(): Promise<Map<number, WorkerTimes>> {
        // list each process with its parent and CPU time
        const { process } = this.#environment;
        const listed = await process.run(["ps", "axS", "-o", "pid=,ppid=,time="]);
        const lines = new TextDecoder().decode(listed.stdout).trim().split("\n");
        const rows = lines.map((line) => ProcessRow.parse(line));

        // index the processes by parent
        const children = Map.groupBy(rows, (row) => row.parent);

        // sum each worker's descendants, walking down from it
        const times = new Map<number, WorkerTimes>();
        for (const worker of children.get(process.id) ?? []) {
            const stack = [...(children.get(worker.id) ?? [])];
            let below = 0;
            for (let row = stack.pop(); row !== undefined; row = stack.pop()) {
                below += row.seconds;
                stack.push(...(children.get(row.id) ?? []));
            }
            times.set(worker.id, { own: worker.seconds, children: below });
        }

        return times;
    }

    /** Describe a file's setup. */
    #describeSetup(file: TestFile, now: number): string {
        // read the setup's project, time, attached servers, transforms and latest module
        const project = `project '${file.project}' (watchdog on ${this.#attached} servers)`;
        const elapsed = `it ran ${now - file.queuedAt} ms`;
        const count = `the server transformed ${this.#transformed - file.transformed} modules`;
        const last = this.#last;
        const latest =
            last === undefined ? "none yet" : `the last '${last.id}' ${now - last.at} ms ago`;

        // name the waiting loads and latest setup phase, oldest first
        const waiting = [...this.#loading]
            .toSorted(([, first], [, second]) => first - second)
            .map(([id, at]) => `'${id}' for ${now - at} ms`);
        const loading = waiting.length === 0 ? "no load waiting" : `loading ${waiting.join(", ")}`;
        const phase =
            this.#phase === undefined
                ? ""
                : `, last phase '${this.#phase.name}' ${now - this.#phase.at} ms ago`;

        return `${project}, ${elapsed}, ${count} since it began, ${latest}, ${loading}${phase}`;
    }
}

/** A test file a worker runs, as the watchdog follows it. */
interface TestFile {
    /** The project name running the file. */
    readonly project: string;
    /** The file, relative to its project. */
    readonly file: string;
    /** The last test it began, absent during its setup. */
    readonly test: Pick<TestCase, "name" | "fullName"> | undefined;
    /** Its project's hang limit, in milliseconds. */
    readonly limit: number;
    /** When it last made progress. */
    readonly at: number;
    /** When its setup began. */
    readonly queuedAt: number;
    /** The modules the server had transformed when its setup began. */
    readonly transformed: number;
}

/** The CPU seconds a worker and its child processes used. */
interface WorkerTimes {
    /** The worker's own seconds. */
    readonly own: number;
    /** The seconds of every process below it. */
    readonly children: number;
}

/** A process `ps` lists, with its CPU seconds. */
class ProcessRow {
    /** The process id. */
    readonly id: number;
    /** The parent's process id. */
    readonly parent: number;
    /** The CPU seconds it and its exited children used. */
    readonly seconds: number;

    /** Make a row from its fields. */
    constructor(id: number, parent: number, seconds: number) {
        this.id = id;
        this.parent = parent;
        this.seconds = seconds;
    }

    /** Read one `pid ppid time` line, refusing any other shape. */
    static parse(line: string): ProcessRow {
        // split the line, refusing a malformed one
        const fields = line.trim().split(/\s+/u);
        const [id, parent, time] = fields;
        if (fields.length !== 3 || id === undefined || parent === undefined || time === undefined) {
            throw new TypeError(`ps line '${line}' is not a pid, parent and time`);
        }

        return new ProcessRow(Number(id), Number(parent), cpuSeconds(time));
    }
}

/** Read a `ps` CPU time, `[DD-][HH:]MM:SS[.CC]`, in whole seconds. */
function cpuSeconds(time: string): number {
    // split off the days, then add each colon field at its weight
    const dash = time.indexOf("-");
    const days = dash === -1 ? 0 : Number(time.slice(0, dash));
    const fields = time
        .slice(dash + 1)
        .split(":")
        .map((field) => Math.floor(Number(field)));
    const seconds = fields.reduce((total, field) => total * 60 + field, 0);

    return days * SECONDS_PER_DAY + seconds;
}

/** Print what each slow or failed test's worlds spent, with each failed world's description. */
function worldReporter(environment: Environment<"process">): Reporter {
    const { stderr } = environment.process;

    return {
        onTestCaseResult: async (test: TestCase) => {
            // report only a test that ran, as a skipped one has no diagnostic
            if (test.result().state === "skipped") {
                return;
            }

            // read the worlds the test summarised, none when it passed in time
            const worlds: readonly WorldSummary[] = test.meta().worlds ?? [];

            // print each world's busy time and statements, their top shapes and spans, then its trace
            const lines: string[] = [];
            for (const world of worlds) {
                const duration = world.duration.toFixed(0);
                const busy = world.busy.toFixed(0);
                const statementTime = world.statementTime.toFixed(0);
                const shapes = world.shapes.map((shape) => {
                    const [turns, execution, preparation] = [
                        shape.seconds,
                        shape.execution,
                        shape.preparation,
                    ].map((seconds) => (seconds * MILLISECONDS_PER_SECOND).toFixed(0));

                    return `${shape.count} ${shape.name} ${turns} ms (executing ${execution} ms, ${shape.prepares} prepares ${preparation} ms)`;
                });
                const spans = world.spans.map(({ name, count }) => `${count} ${name}`);
                lines.push(
                    `test '${test.module.relativeModuleId} > ${test.fullName}' ran ${duration} ms: its world was busy ${busy} ms and ran ${world.statements} statements in ${statementTime} ms of their turns`,
                    `  statement time by shape: ${shapes.join(", ")}`,
                    `  statements by span: ${spans.join(", ")}`,
                    ...(world.trace === null
                        ? []
                        : [world.trace.description, `trace: ${world.trace.file}`]),
                );
            }

            // print the objects of each store the failed test listed
            for (const objects of test.meta().objects ?? []) {
                lines.push(`test '${test.fullName}' objects:\n${objects}`);
            }

            // write them once, waiting while a full pipe drains
            if (lines.length > 0) {
                await stderr.write(`${lines.join("\n")}\n`);
            }
        },
    };
}

/** The exports of a package.json. */
const Manifest = schema.looseObject({
    exports: schema.record(schema.string(), schema.unknown()).exactOptional(),
});

/** The build extension a destack.json declares, such as `./build#viewExtension`. */
const Definition = schema.looseObject({ build: schema.string().exactOptional() });

/** A test project, its tier and the targets it runs against. */
export type ProjectConfiguration = Omit<TestProjectInlineConfiguration, "test"> & {
    /** The tier of its tests. */
    readonly tier: TestTier;
    /** The values it runs against by kind, one project per combination. */
    readonly targets?: TestMatrix;
    /** The test options, the tier's own left to it. */
    readonly test?: Omit<NonNullable<TestProjectInlineConfiguration["test"]>, TierOption>;
};

/** The test options of a configuration, the tier's own left to it. */
type TestOptions = Omit<NonNullable<ViteUserConfig["test"]>, "projects" | TierOption>;

/** A test configuration: its tier alone, or its projects each with theirs. */
export type TestConfiguration = Omit<ViteUserConfig, "test"> & {
    /** The values its tests run against by kind, where its projects declare none. */
    readonly targets?: TestMatrix;
} & (
        | {
              /** The tier of its tests. */
              readonly tier: TestTier;
              /** The test options. */
              readonly test?: TestOptions;
          }
        | {
              /** The tier, which each project declares instead. */
              readonly tier?: never;
              /** The test options and the projects, each run once per combination. */
              readonly test: TestOptions & { readonly projects: readonly ProjectConfiguration[] };
          }
    );

/** Name Vitest's JSON reporter writing a run's results to a file. */
function jsonReporter(outputFile: string): ["json", { outputFile: string }] {
    return ["json", { outputFile }];
}

/** Define a test configuration whose package sources receive Destack module metadata. */
export function defineConfiguration(
    configuration: TestConfiguration,
    environment: Environment<"files" | "process">,
    resolver: Resolver,
): ViteUserConfig {
    // split off the tier, the targets, the projects and the global setup the projects run in the root's place
    const { tier, targets, test, ...rest } = configuration;
    const { source } = resolver;
    const { globalSetup, ...options } = test ?? {};
    // keep the root's own options apart from the projects it lists, which the tiers filter
    const { projects: _listed, ...root } = { projects: undefined, ...options };
    const listed = test !== undefined && "projects" in test ? test.projects : undefined;
    const tiers = selectedTiers(environment);
    const declared = listed?.filter((project) => tiers === undefined || tiers.has(project.tier));
    const setup = globalSetup === undefined ? {} : { globalSetup };
    const kept = declared?.length === 0 ? undefined : declared;
    const isExcluded =
        (tier !== undefined && tiers !== undefined && !tiers.has(tier)) || declared?.length === 0;

    // build the projects of a run that includes the tier, its targets' projects too
    const projects = isExcluded
        ? undefined
        : configuredProjects(kept, tier, targets, setup)?.map((project) => ({
              ...project,
              test: { ...project.test, server: withCaches(project.test?.server, environment) },
          }));
    const tiered = tier === undefined ? {} : tierOptions(tier, root.setupFiles);

    // read the results file the run names
    const results = environment.process.variables[RESULTS_VARIABLE];

    // fail a run whose test outlives its tier's hang limit, its project naming the tier, else the configuration
    const limitOf = (project: string) => {
        const [prefix = ""] = project.split(":");
        const named = isTier(prefix) ? prefix : tier;

        return named === undefined ? undefined : TEST_TIERS[named].hang;
    };
    const watchdog = new Watchdog(limitOf, environment);

    return vitest.defineConfig({
        ...rest,
        test: {
            ...TEST,
            // report to the terminal, watch for hangs, and write the results file a run names
            reporters: [
                "default",
                watchdog.reporter(),
                worldReporter(environment),
                ...(results === undefined ? [] : [jsonReporter(results)]),
            ],
            ...(projects === undefined
                ? {
                      ...root,
                      ...setup,
                      ...tiered,
                      ...(tier === undefined ? {} : { provide: { ...root.provide, tier } }),
                      // run nothing in a tier the run leaves out
                      ...(isExcluded ? { exclude: ["**"], passWithNoTests: true } : {}),
                  }
                : { ...options, projects: withWatchdog(projects, watchdog) }),
            server: withCaches(options.server, environment),
        },
        plugins: [
            modulePlugin(new ModuleTransformer({ resolver })),
            cachePlugin(source, resolver, environment),
            resolverPlugin(resolver, environment),
            watchdog.plugin(),
            ...(rest.plugins ?? []).map(withoutServer),
        ],
    });
}

/** Play each exported scenario of a module as tests, through the drivers of some modules. */
export function scenarioPlugin(modules: readonly string[]): Plugin {
    return {
        name: "destack-scenarios",
        configureVitest({ defineCacheKeyGenerator }) {
            // key a cached scenario module by the drivers it imports, which a run may switch
            defineCacheKeyGenerator(({ id }) =>
                SCENARIO_MODULE.test(id) ? modules.join(" ") : undefined,
            );
        },
        transform: {
            filter: { id: SCENARIO_MODULE },
            handler(code, id) {
                // import the module itself, the runner and the drivers' modules, then play its exports
                const self = JSON.stringify(`./${basename(id)}`);
                const imported = modules.map(
                    (module, index) =>
                        `import * as __DestackDrivers${index} from ${JSON.stringify(module)};`,
                );
                const types = modules
                    .map((_, index) => `...__destackDriversOf(__DestackDrivers${index})`)
                    .join(", ");
                const played = [
                    `import { driversOf as __destackDriversOf, testModule as __destackTestModule } from "@destack/test/scenario";`,
                    `import * as __destackScenarios from ${self};`,
                    ...imported,
                    `__destackTestModule(__destackScenarios, [${types}], ${JSON.stringify(id)});`,
                ];

                return { code: `${code}\n${played.join("\n")}\n`, map: null };
            },
        },
    };
}

/** Attach the root watchdog's plugin to every project that does not extend the root config. */
function withWatchdog(
    projects: readonly TestProjectInlineConfiguration[],
    watchdog: Watchdog,
): TestProjectInlineConfiguration[] {
    return projects.map((project) => {
        if (project.extends === true) {
            return project;
        }
        const plugins = [project.plugins ?? []]
            .flat()
            .filter((plugin) => !isWatchdogPlugin(plugin));

        return { ...project, plugins: [watchdog.plugin(), ...plugins] };
    });
}

/** Report whether a Vite plugin option is a nested watchdog plugin to replace with the root's. */
function isWatchdogPlugin(option: PluginOption): boolean {
    return (
        typeof option === "object" &&
        option !== null &&
        !Array.isArray(option) &&
        "name" in option &&
        option.name === "destack-watchdog"
    );
}

/** Drop a plugin's development server hook. */
async function withoutServer(
    option: PluginOption,
): Promise<Exclude<PluginOption, Promise<unknown>>> {
    // descend into nested and pending options
    const settled = await option;
    if (Array.isArray(settled)) {
        return await Promise.all(settled.map(withoutServer));
    }
    // return disabled options as they are
    else if (settled === false || settled === null || settled === undefined) {
        return settled;
    }

    return { ...settled, configureServer: undefined };
}

/** List a configuration's projects, one per combination of targets, absent for the root alone. */
function configuredProjects(
    declared: readonly ProjectConfiguration[] | undefined,
    tier: TestTier | undefined,
    targets: TestMatrix | undefined,
    setup: Pick<NonNullable<TestProjectInlineConfiguration["test"]>, "globalSetup">,
): TestProjectInlineConfiguration[] | undefined {
    // run each declared project per combination, one extending the root with the root's setup
    if (declared !== undefined) {
        return declared.flatMap((project) =>
            targetProjects(
                project.extends === true
                    ? { ...project, test: { ...setup, ...project.test } }
                    : project,
                targets,
            ),
        );
    }
    // run the whole configuration per combination of its targets, in its tier
    else if (targets !== undefined && tier !== undefined) {
        return targetProjects({ extends: true, tier, test: setup }, targets);
    }
    // run the root alone
    else {
        return undefined;
    }
}

/** Read the tiers a run includes from the environment, every tier when it lists none. */
function selectedTiers(environment: Environment<"process">): ReadonlySet<TestTier> | undefined {
    // read the listed tiers, refusing an unknown one
    const listed = environment.process.variables[TIERS_VARIABLE];
    if (listed === undefined || listed === "") {
        return undefined;
    }
    const tiers = listed.split(",").map((each) => each.trim());
    const unknown = tiers.find((each) => !(each in TEST_TIERS));
    if (unknown !== undefined) {
        throw new TypeError(`${TIERS_VARIABLE} lists unknown tier '${unknown}'`);
    }

    return new Set(tiers.filter((each): each is TestTier => each in TEST_TIERS));
}

/** List a project once per combination of its targets, or the configuration's, named after them. */
function targetProjects(
    project: ProjectConfiguration,
    declared: TestMatrix | undefined,
): TestProjectInlineConfiguration[] {
    // set the tier's options, and return a project without targets as it is
    const { targets: local, tier, ...options } = project;
    const configuration = {
        ...options,
        test: {
            ...options.test,
            ...tierOptions(tier, options.test?.setupFiles),
            provide: { ...options.test?.provide, tier },
        },
    };
    const targets = local ?? declared;
    if (targets === undefined) {
        return [configuration];
    }

    // list every combination of the targets' values
    const combinations = Object.entries(targets).reduce<Record<string, string>[]>(
        (listed, [kind, values]) =>
            listed.flatMap((combination) =>
                values.map((value) => ({ ...combination, [kind]: value })),
            ),
        [{}],
    );

    // run each combination as a project, named after the project and its values
    return combinations.map((combination) => {
        // title it by the project's label and the values, with its color
        const values = Object.values(combination).join(",");
        const named = configuration.test?.name;
        const name =
            named === undefined
                ? values
                : typeof named === "object"
                  ? { ...named, label: `${named.label}:${values}` }
                  : `${named}:${values}`;

        // provide the values to its tests
        return {
            ...configuration,
            test: {
                ...configuration.test,
                name,
                provide: { ...configuration.test?.provide, targets: combination },
            },
        };
    });
}

/** Key cached module transforms by the version they stamp and every definition they read. */
function cachePlugin(
    source: Version,
    resolver: Resolver,
    environment: Environment<"files" | "process">,
): Plugin {
    let fingerprint: string | undefined;

    return {
        name: "destack-module-cache",
        async configResolved() {
            // digest the definitions once, before any transform asks for the key
            fingerprint = `${source} ${await definitions(resolver, environment)}`;
        },
        configureVitest({ defineCacheKeyGenerator }) {
            defineCacheKeyGenerator(() => present(fingerprint, "the definitions' fingerprint"));
        },
    };
}

/** Resolve bare imports of the engine's packages from the engine, as Vite resolves them there. */
function resolverPlugin(resolver: Resolver, environment: Environment<"process">): Plugin {
    return {
        name: "destack-resolver",
        enforce: "pre",
        config(configuration) {
            // take the package's own workspace, as Vite does, then each engine package
            const root = configuration.root ?? environment.process.workingDirectory;
            const allowed = [searchForWorkspaceRoot(root), ...resolver.packages.values()];

            return { server: { fs: { allow: allowed } } };
        },
        async resolveId(source, importer) {
            // leave relative, absolute, virtual and scheme imports, and other packages, to Vite
            const isBare = DependencyName.isBare(source);
            const directory = isBare ? resolver.packages.get(DependencyName.of(source)) : undefined;
            if (importer === undefined || directory === undefined) {
                return null;
            }

            // resolve from the engine package itself, with the conditions Vite applies
            return await this.resolve(source, join(directory, "package.json"), { skipSelf: true });
        },
    };
}

/** Digest the workspace's package definitions and the module transform's sources. */
async function definitions(
    resolver: Resolver,
    environment: Environment<"files" | "process">,
): Promise<string> {
    // take the members of the workspace enclosing the package, else the lone package and the engine's
    const { files } = environment;
    const start = environment.process.workingDirectory;
    const own = await Resolver.members(start, files);
    const listed = own === undefined ? [start, ...resolver.packages.values()] : [...own.values()];

    // read each member's root destack.json and package.json directly without walking source trees
    const packages = (
        await Promise.all(
            listed.map(async (member) => {
                const candidates = [join(member, "destack.json"), join(member, "package.json")];
                const presentFiles = await Promise.all(
                    candidates.map(async (file) => ((await files.exists(file)) ? [file] : [])),
                );

                return presentFiles.flat();
            }),
        )
    ).flat();

    // read the module transform's sources, its Vite plugin's, and the package module they write
    const transform = dirname(fileURLToPath(import.meta.resolve("@destack/package/transform")));
    const vite = dirname(fileURLToPath(import.meta.resolve("@destack/package/vite")));
    const sources = [join(dirname(transform), "definition", "metadata.ts")];
    for (const directory of [transform, vite]) {
        const entries = await files.readDirectory(directory);
        sources.push(
            ...entries
                .filter((entry) => entry.kind === "file" && entry.name.endsWith(".ts"))
                .map((entry) => join(directory, entry.name)),
        );
    }
    const extensions: string[] = [];
    for (const file of packages.filter((path) => basename(path) === "destack.json")) {
        extensions.push(...(await extensionSources(dirname(file), files)));
    }
    const digested = [...packages, ...sources, ...extensions].toSorted();

    // hash each file's path and content
    return Digest.of(fingerprinted(digested, files), environment.crypto);
}

/** Stream each file's path and content, each ending in a zero byte. */
async function* fingerprinted(
    paths: readonly string[],
    files: FileSystem,
): AsyncGenerator<Uint8Array> {
    const encoder = new TextEncoder();
    for (const path of paths) {
        yield encoder.encode(`${path}\0`);
        yield await files.readFile(path);
        yield encoder.encode("\0");
    }
}

/** List the files below a directory, skipping dependencies and hidden folders. */
async function walk(directory: string, files: FileSystem): Promise<string[]> {
    // descend into the directories and take the files, finding none in a missing directory
    const found: string[] = [];
    for (const entry of await entriesOf(directory, files)) {
        const path = join(directory, entry.name);
        const isSkipped = entry.name === "node_modules" || entry.name.startsWith(".");
        if (entry.kind === "directory" && !isSkipped) {
            found.push(...(await walk(path, files)));
        } else if (entry.kind === "file") {
            found.push(path);
        }
    }

    return found;
}

/** List a directory's entries, none for a directory that does not exist. */
async function entriesOf(directory: string, files: FileSystem): Promise<DirectoryEntry[]> {
    return await files.readDirectory(directory).catch((error: unknown) => {
        // read a missing directory as empty
        if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
            return [];
        }
        throw error;
    });
}

/** List the sources of a package's build extension: the modules beside its build export. */
async function extensionSources(directory: string, files: FileSystem): Promise<string[]> {
    // read the build export the package's definition names, if it names one
    const definition = Definition.parse(
        JSON.parse(await files.readTextFile(join(directory, "destack.json"))),
    );
    if (definition.build === undefined) {
        return [];
    }
    const [subpath = ""] = definition.build.split("#", 1);
    const manifest = Manifest.parse(
        JSON.parse(await files.readTextFile(join(directory, "package.json"))),
    );
    const file = manifest.exports?.[subpath];
    if (typeof file !== "string") {
        throw new TypeError(`'${directory}' must export a build module at '${subpath}'`);
    }

    // list the modules of the export's directory, its tests aside
    const root = dirname(join(directory, file));
    const modules = await walk(root, files);

    return modules.filter((path) => /\.tsx?$/u.test(path) && !path.endsWith(".test.ts"));
}

/** Report whether a name is a test tier. */
function isTier(name: string): name is TestTier {
    return name in TEST_TIERS;
}
