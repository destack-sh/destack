import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { type Environment, FileSystemError } from "@destack/environment";
import { BunFileSystem } from "@destack/environment/bun";
import { checkPackage, fixPackage } from "../check/check.ts";
import { configurePackage, linkPackages } from "../check/configuration.ts";
import { formatPackage } from "../check/format.ts";
import { type Manifest, readManifest } from "../check/manifest.ts";
import { runBun, runTool, type ToolResult } from "../check/tool.ts";
import type { CheckResult, Diagnostic } from "../diagnostic/diagnostic.ts";
import { CheckError } from "../error/index.ts";
import { Readme } from "../markdown/index.ts";
import { checkPackageDirectory, Toolchain } from "../toolchain/index.ts";
import { listChangedModules, packageDigests, Workspace } from "../workspace/index.ts";
import { present, schema } from "@destack/schema";
import type { TestPlan, TestTarget } from "@destack/test/plan";
import { TEST_TIERS, TestCode, type TestTier } from "@destack/test/config";
import { TestStore } from "./store.ts";

/** Vitest's JSON report: each test file's outcome and span per project, in epoch milliseconds. */
const VitestReport = schema.looseObject({
    testResults: schema.array(
        schema.looseObject({
            name: schema.string(),
            status: schema.string(),
            startTime: schema.number(),
            endTime: schema.number(),
        }),
    ),
    numPassedTests: schema.number(),
});

/** The totals of Bun's JUnit report, whose first element counts what the pattern left out too. */
const JUNIT_TOTALS = /<testsuites [^>]*\btests="(\d+)"[^>]*\bskipped="(\d+)"/u;

/** The module a package declares its objects, views and mounts in. */
const PACKAGE_DECLARATION = "src/package.ts";

/** The preload that stamps package sources, as every runtime load of a package needs. */
const PACKAGE_PRELOAD = "@destack/package/bun/preload";

/** Describe the package's default export as a host does, writing why an object is invalid. */
const DESCRIBE_SCRIPT = `const { describeObject, describePackage } = await import("@destack/object/inspect");
const { ObjectType } = await import("@destack/object");
const scan = (pattern) => Array.fromAsync(new Bun.Glob(pattern).scan("."));
try {
    // describe the package and its object types
    const handle = (await import("./${PACKAGE_DECLARATION}")).default;
    describePackage(handle);
    Object.values(handle.objects)
        .filter((type) => type instanceof ObjectType)
        .forEach((type) => describeObject(type));

    // require a package's server to list each handler of its object types
    const servers = await Promise.all(
        [...(await scan("src/server.ts")), ...(await scan("src/server/**/*.ts"))].map((path) =>
            Bun.file(path).text(),
        ),
    );
    for (const path of servers.length === 0 ? [] : await scan("src/**/*.handler.ts")) {
        const { object } = (await import("./" + path)).default;
        const isServed = Object.values(handle.objects).some((type) => type.same(object));
        if (isServed && !servers.some((text) => text.includes("/" + path.split("/").at(-1)))) {
            throw new TypeError("server is invalid: must list the handler '" + path + "'");
        }
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}`;

/** The tiers a test run includes by default. */
const DEFAULT_TIERS: readonly TestTier[] = ["unit", "scenario"];

/** How many characters of an invalid report its refusal shows, about one terminal line. */
const REPORT_START_LENGTH = 80;

/** The most test workers a run starts, at two cores each. */
const MOST_WORKERS = 4;

/** The processors of one scenario process: one for the test, one for the servers it runs. */
const SCENARIO_PROCESSORS = 2;

/** Vitest's command for each mode. */
const VITEST_COMMANDS: Readonly<Record<TestMode, readonly string[]>> = {
    run: ["run"],
    list: ["list", "--staticParse=false"],
    watch: ["watch"],
    open: ["watch"],
};

/** What a test run does: run once, list, watch, or stay open. */
export type TestMode = "run" | "list" | "watch" | "open";

/** What a test run selects. */
export interface TestOptions {
    /** The tiers, unit and scenario by default. */
    readonly tiers?: readonly TestTier[];
    /** The test files or folders, every file by default. */
    readonly files?: readonly string[];
    /** The one database to run against, every planned one by default. */
    readonly database?: "sqlite" | "postgresql";
    /** What the run does, run the tests once by default. */
    readonly mode?: TestMode;
    /** Whether to write the snapshots the tests compare against anew. */
    readonly isUpdating?: boolean;
    /** The pattern the tests' full names match, as Playwright's grep. */
    readonly grep?: string;
    /** The observations to read after each step, by file name such as `markup.html`. */
    readonly observe?: readonly string[];
    /** The axes to play each scenario across, as `path=value,value`, none by default. */
    readonly matrix?: readonly string[];
    /** Whether to save CPU profiles of each scenario's start and steps. */
    readonly isProfiling?: boolean;
    /** The space the view scenarios play in, as a ScenarioSpace in JSON, in memory when absent. */
    readonly space?: string;
    /** Optional direct runner for browser scenario targets, avoiding Vitest. */
    readonly browser?: (scenarios: readonly string[] | undefined) => Promise<number>;
}

/** A plain TypeScript diagnostic line. */
const TYPESCRIPT_DIAGNOSTIC = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/u;

/** What records a package's passing tests in the shared CI test store. */
interface TestRecorder {
    /** Record a file that passed, with its duration in milliseconds. */
    readonly file: (file: string, milliseconds: number) => Promise<void>;
    /** Record the setup before some files, in milliseconds. */
    readonly setup: (files: readonly string[], milliseconds: number) => Promise<void>;
}

/** A package the toolchain checks, fixes and tests. */
export class Project {
    /** The package's directory. */
    readonly directory: string;
    /** The package's manifest. */
    readonly manifest: Manifest;
    /** The tools the project runs. */
    readonly toolchain: Toolchain;
    /** The files, processes and machine the tools run on. */
    readonly environment: Environment<"files" | "process" | "host">;

    /** Work on a package with a toolchain. */
    private constructor(
        directory: string,
        manifest: Manifest,
        toolchain: Toolchain,
        environment: Environment<"files" | "process" | "host">,
    ) {
        // keep the package, its manifest, tools and environment
        this.directory = directory;
        this.manifest = manifest;
        this.toolchain = toolchain;
        this.environment = environment;
    }

    /** Open the package in a directory, refusing one without a manifest. */
    static async open(
        directory: string,
        environment: Environment<"files" | "process" | "host">,
        toolchain: Toolchain,
    ): Promise<Project> {
        // read the manifest of the package's real directory
        const absolute = await environment.files.realPath(resolve(directory));
        const manifest = await readManifest(absolute, environment.files);
        if (manifest === undefined) {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                `package '${absolute}' is invalid: missing package.json`,
            );
        }

        return new Project(absolute, manifest, toolchain, environment);
    }

    /** Check formatting, types, the README and lints, then run the package's own check. */
    async check(options: { readonly since?: string } = {}): Promise<CheckResult> {
        // link the engine's packages before the parallel checks resolve them
        const started = this.environment.clock.now();
        await this.link();

        // list changed modules when incremental, then run the independent read-only checks in parallel
        const files =
            options.since === undefined
                ? undefined
                : await listChangedModules(this.directory, options.since, this.environment);
        const [formatResult, typeResult, readmeResult, named, quoted, lintResult, declared] =
            await Promise.all([
                formatPackage(this.#options(), false),
                this.#typecheck(),
                Readme.check(this.directory, this.toolchain, this.environment),
                Readme.resolve(this.directory, this.environment),
                Readme.compare(this.directory, this.environment),
                files?.length === 0
                    ? Promise.resolve({ diagnostics: [] })
                    : checkPackage(this.#options(files)),
                this.#declarations(),
            ]);
        const formatted = Project.#formatDiagnostics(formatResult);
        const typed = Project.#typescriptDiagnostics(typeResult, this.directory);
        const listed = Project.#typescriptDiagnostics(readmeResult, this.directory);
        const linted = lintResult.diagnostics;

        // run the package's own check last
        const own = await this.#script("check");
        const diagnostics = this.#relative([
            ...formatted,
            ...typed,
            ...listed,
            ...named,
            ...quoted,
            ...linted,
            ...declared,
            ...own,
        ]);

        // record a workspace member's whole check duration and outcome for CI's schedule
        const store = await TestStore.open(this.environment);
        const workspace = await Workspace.read(this.directory, this.environment.files);
        if (options.since === undefined && workspace !== undefined) {
            const member = relative(workspace.root, this.directory) || ".";
            const digest =
                diagnostics.diagnostics.length === 0 && store.bucket !== undefined
                    ? await this.digest(workspace, member)
                    : undefined;
            await store.check(member, this.environment.clock.now() - started, digest);
        }

        return diagnostics;
    }

    /** Write the generated settings, format and fix lints, then run the package's own fix. */
    async fix(): Promise<CheckResult> {
        // configure, format and fix
        await this.configure();
        const formatted = await formatPackage(this.#options(), true);
        const fixed = await fixPackage(this.#options());

        // run the package's own fix last
        const own = await this.#script("fix");

        return this.#relative([
            ...Project.#formatDiagnostics(formatted),
            ...fixed.diagnostics,
            ...own,
        ]);
    }

    /** Run the package's tests, skipping files that passed over the same inputs. */
    async test(options: TestOptions = {}): Promise<number> {
        // link the engine's packages, which the tests resolve
        await this.link();

        // plan the tests with the test kit and Vitest
        const { TestPlan } = await import("@destack/test/plan");
        const view = TestPlan.view({
            isOpen: options.mode === "open",
            isMatrix: (options.matrix ?? []).length > 0,
            observe: options.observe ?? [],
        });
        const planned = await TestPlan.of(this.directory, this.environment.files, view);
        const named = this.#named(planned, options);
        options = { ...options, files: named };
        const hasNode = planned.targets.some((target) => target.kind === "node");

        // run listings, updates, benches, filtered, observed and matrix runs and lone packages as asked
        const { isLocked } = await this.#workspace();
        const isRecorded =
            isLocked &&
            (options.mode ?? "run") === "run" &&
            options.isUpdating !== true &&
            options.grep === undefined &&
            options.observe === undefined &&
            (options.matrix ?? []).length === 0 &&
            options.isProfiling !== true &&
            options.tiers?.includes("bench") !== true;

        // run directly on bun test and the optional browser runner, recording outcomes when eligible
        const direct = this.#directTargets(options, planned);
        if (direct !== undefined) {
            const hasView = planned.targets.some(
                (target) =>
                    target.kind === "dom" ||
                    target.kind === "server" ||
                    target.kind === "hydration" ||
                    target.kind === "browser",
            );
            const recorder = isRecorded ? await this.#recorder(planned, options) : undefined;

            return await this.#runDirect(options, direct, hasView, recorder);
        }
        const isMatching = Project.#isMatching(options);
        if (!isRecorded && !isMatching) {
            return await this.#run(options, hasNode, undefined, named.length > 0);
        }

        // run the selected files, then record their durations and setup time once the whole run passed
        const selected = named.length === 0 ? this.files(planned, options) : named;
        const directory = await this.environment.files.makeTemporaryDirectory(
            BunFileSystem.owned("destack-test-"),
        );
        try {
            const started = this.environment.clock.now();
            const code = await this.#run(
                isRecorded ? { ...options, files: selected } : options,
                hasNode,
                directory,
                named.length > 0,
            );
            if (
                code === 0 &&
                isRecorded &&
                (await this.environment.files.exists(join(directory, "bun.json")))
            ) {
                const { durations, firstStarted } = await this.#passes(directory);
                const recorder = await this.#recorder(planned, options);
                await recorder?.setup([...durations.keys()], (firstStarted ?? started) - started);
                for (const [file, milliseconds] of durations) {
                    await recorder?.file(file, milliseconds);
                }
            }

            return code;
        } finally {
            await this.environment.files.remove(directory, { recursive: true, force: true });
        }
    }

    /** Open what records this package's tests in the shared CI test store, absent without one. */
    async #recorder(planned: TestPlan, options: TestOptions): Promise<TestRecorder | undefined> {
        // skip recording when no shared store is configured
        const store = await TestStore.open(this.environment);
        if (store.bucket === undefined) {
            return undefined;
        }

        // cache the outcomes of a run over every database by the package's inputs
        const member = await this.member();
        const workspace = await Workspace.read(this.directory, this.environment.files);
        const digest =
            options.database === undefined && workspace !== undefined
                ? await this.digest(workspace, member)
                : undefined;
        const hasScenarios = planned.targets.some((target) => target.tier === "scenario");

        return {
            file: async (file, milliseconds) =>
                await store.record(member, file, milliseconds, digest),
            setup: async (files, milliseconds) => {
                // measure the setup of scenarios where the package has any
                if (!hasScenarios || files.some((file) => /\.scenario\./u.test(file))) {
                    await store.setup(member, Math.max(0, milliseconds));
                }
            },
        };
    }

    /** List the planned test files in the selected tiers and database. */
    files(planned: TestPlan, options: TestOptions): string[] {
        // keep the targets in the selected tiers and database
        const tiers = options.tiers ?? DEFAULT_TIERS;
        const targets = planned.targets.filter(
            (target) =>
                tiers.includes(target.tier) &&
                (options.database === undefined || target.database === options.database),
        );

        return [...new Set(targets.flatMap((target) => target.files))].toSorted();
    }

    /** Read the package's directory relative to its workspace root, its name in the test store. */
    async member(): Promise<string> {
        const workspace = await this.#workspace();

        return relative(workspace.root, this.directory) || ".";
    }

    /** Compute this package's transitive input digest in its workspace, or undefined when dirty. */
    async digest(workspace: Workspace, member: string): Promise<string | undefined> {
        const members = workspace.members.map((each) => each.directory);
        const digests = await packageDigests(workspace.root, members, this.environment);

        return digests.get(member);
    }

    /** Run the Bun targets, then the Node targets, writing results into a directory if given. */
    async #run(
        options: TestOptions,
        hasNode: boolean,
        results: string | undefined,
        isFiltered: boolean,
    ): Promise<number> {
        // find Vitest, the plan's configuration and the preload among the toolchain's packages
        const from = checkPackageDirectory();
        const vitest = join(this.toolchain.locate(["vitest"], from), "vitest.mjs");
        const test = createRequire(
            join(this.toolchain.locate(["@destack/test"], from), "package.json"),
        );
        const configuration = test.resolve("@destack/test/plan/vitest");
        const preload = test.resolve("@destack/package/bun/preload");

        // run Bun's targets with the preload, then Node's, Bun importing with the development
        //  condition vite resolves tests with
        const bun = await this.#vitest(
            this.environment.process.executable,
            ["--bun", `--preload=${preload}`, "--conditions=development"],
            vitest,
            configuration,
            options,
            "bun",
            results === undefined ? undefined : join(results, "bun.json"),
            isFiltered,
        );
        const node = hasNode
            ? await this.#vitest(
                  "node",
                  [],
                  vitest,
                  configuration,
                  options,
                  "node",
                  results === undefined ? undefined : join(results, "node.json"),
                  isFiltered,
              )
            : undefined;

        return TestCode.join(node === undefined ? [bun] : [bun, node]);
    }

    /** Parse a test runner's report, refusing one that is not JSON with its path and start. */
    static #report(path: string, text: string): unknown {
        try {
            return JSON.parse(text);
        } catch (error) {
            const start = JSON.stringify(text.slice(0, REPORT_START_LENGTH));
            throw CheckError.of("TOOL_BROKEN", `report '${path}' is invalid: starts ${start}`, {
                cause: error,
            });
        }
    }

    /** Read the passing files' durations and the earliest test start time across runtimes. */
    async #passes(directory: string): Promise<{
        readonly durations: Map<string, number>;
        readonly firstStarted: number | undefined;
    }> {
        // sum each file's durations and note any failure, over both runtimes' results
        const { files } = this.environment;
        const durations = new Map<string, number>();
        const failed = new Set<string>();
        let firstStarted: number | undefined;
        for (const name of ["bun.json", "node.json"]) {
            const path = join(directory, name);
            const text = await files.readTextFile(path).catch(FileSystemError.absent);
            if (text !== undefined) {
                const report = VitestReport.parse(Project.#report(path, text));
                for (const result of report.testResults) {
                    const file = relative(this.directory, result.name);
                    const milliseconds = result.endTime - result.startTime;
                    durations.set(file, (durations.get(file) ?? 0) + milliseconds);
                    if (
                        name === "bun.json" &&
                        (firstStarted === undefined || result.startTime < firstStarted)
                    ) {
                        firstStarted = result.startTime;
                    }
                    if (result.status !== "passed") {
                        failed.add(file);
                    }
                }
            }
        }

        // keep the files without a failure
        for (const file of failed) {
            durations.delete(file);
        }

        return { durations, firstStarted };
    }

    /** List the planned files at some paths. */
    #named(planned: TestPlan, options: TestOptions): readonly string[] {
        const files = this.files(planned, options);
        const named = (options.files ?? []).flatMap((path) => {
            // find the file, or the files in the folder
            const from = relative(this.directory, resolve(this.directory, path));
            const found = files.filter(
                (file) => from === "" || file === from || file.startsWith(`${from}${sep}`),
            );
            if (found.length === 0) {
                throw CheckError.of(
                    "CONFIGURATION_INVALID",
                    `path '${path}' is invalid: no selected test is there`,
                );
            }

            return found;
        });

        return [...new Set(named)];
    }

    /** Read the workspace the package belongs to, refusing a package in none. */
    async #workspace(): Promise<Workspace> {
        const workspace = await Workspace.read(this.directory, this.environment.files);
        if (workspace === undefined) {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                `package '${this.directory}' is invalid: outside a workspace`,
            );
        }

        return workspace;
    }

    /** Run Vitest over a runtime's selected targets. */
    async #vitest(
        executable: string,
        flags: readonly string[],
        vitest: string,
        configuration: string,
        options: TestOptions,
        runtime: "bun" | "node",
        results: string | undefined,
        isFiltered: boolean,
    ): Promise<number> {
        // run the selected targets on up to four workers, naming the results file the configuration writes
        const { process } = this.environment;
        const {
            FILES_VARIABLE,
            MATRIX_VARIABLE,
            OBSERVE_VARIABLE,
            PROFILE_VARIABLE,
            RESULTS_VARIABLE,
            OPEN_VARIABLE,
            SPACE_VARIABLE,
            WATCH_VARIABLE,
        } = await import("@destack/test/plan");
        const halved = Math.floor(process.availableParallelism() / 2);
        const workers = Math.max(1, Math.min(MOST_WORKERS, halved));
        const tiers = options.tiers ?? DEFAULT_TIERS;

        // run the tests, of one database's projects when given
        const database =
            options.database === undefined ? [] : ["--project", `*:${options.database}`];
        const command = [
            executable,
            ...flags,
            vitest,
            ...VITEST_COMMANDS[options.mode ?? "run"],
            "--config",
            configuration,
            "--configLoader",
            "native",
            "--passWithNoTests",
            `--maxWorkers=${workers}`,
            ...(options.isUpdating === true ? ["--update"] : []),
            ...(options.grep === undefined ? [] : ["--testNamePattern", options.grep]),
            ...database,
            ...(options.files ?? []),
        ];
        const child = process.spawn(command, {
            workingDirectory: this.directory,
            variables: {
                ...process.variables,
                // run the tests' source at the version this process runs its own at
                DESTACK_VERSION: import.meta.destack.package.version,
                DESTACK_TEST_TIERS: tiers.join(","),
                DESTACK_TEST_RUNTIME: runtime,
                ...(results === undefined ? {} : { [RESULTS_VARIABLE]: results }),
                ...(options.mode === "open" ? { [OPEN_VARIABLE]: "1" } : {}),
                ...(options.mode === "watch" || options.mode === "open"
                    ? { [WATCH_VARIABLE]: "1" }
                    : {}),
                ...(options.observe === undefined
                    ? {}
                    : { [OBSERVE_VARIABLE]: options.observe.join(",") }),
                ...(options.space === undefined ? {} : { [SPACE_VARIABLE]: options.space }),
                ...(options.isProfiling === true ? { [PROFILE_VARIABLE]: "1" } : {}),
                ...(options.matrix === undefined || options.matrix.length === 0
                    ? {}
                    : { [MATRIX_VARIABLE]: options.matrix.join(";") }),
                ...(isFiltered && (options.files?.length ?? 0) > 0
                    ? {
                          [FILES_VARIABLE]: (options.files ?? []).join(","),
                      }
                    : {}),
            },
            stdout: "inherit",
            stderr: "inherit",
        });
        const code = await child.exited;

        // tell a pattern without a test from a passed run
        if (code !== 0 || results === undefined || !Project.#isMatching(options)) {
            return code;
        }
        const text = await this.environment.files.readTextFile(results);
        const { numPassedTests } = VitestReport.parse(Project.#report(results, text));

        return numPassedTests === 0 ? TestCode.unmatched : code;
    }

    /** Report whether a run must have a test that matches its pattern. */
    static #isMatching(options: TestOptions): boolean {
        return options.grep !== undefined && (options.mode ?? "run") === "run";
    }

    /** Return targets eligible for direct Bun + browser execution, else undefined for Vitest. */
    #directTargets(
        options: TestOptions,
        planned: TestPlan,
    ):
        | {
              readonly bun: readonly {
                  readonly tier: TestTarget["tier"];
                  readonly kind: "bun" | "dom" | "server" | "hydration";
                  readonly database: TestTarget["database"];
                  readonly files: readonly string[];
                  readonly setups: readonly string[];
              }[];
              readonly browser: readonly string[];
              readonly isWholePackageBrowser: boolean;
          }
        | undefined {
        // fall back to Vitest for list/open, snapshots, profiling, matrix, observations, space, or StyleX-only packages
        const mode = options.mode ?? "run";
        const hasView = planned.targets.some(
            (target) =>
                target.kind === "dom" ||
                target.kind === "server" ||
                target.kind === "hydration" ||
                target.kind === "browser",
        );
        const isStylexWithoutView =
            !hasView && this.manifest.dependencies?.["@stylexjs/stylex"] !== undefined;
        if (
            (mode !== "run" && mode !== "watch") ||
            options.isUpdating === true ||
            options.isProfiling === true ||
            options.observe !== undefined ||
            (options.matrix ?? []).length > 0 ||
            options.space !== undefined ||
            isStylexWithoutView
        ) {
            return undefined;
        }

        // select matching targets and verify every one runs directly without Vitest
        const tiers = options.tiers ?? DEFAULT_TIERS;
        const requested = options.files ?? [];
        const filterSet = requested.length > 0 ? new Set(requested) : undefined;
        const targets = planned.targets.filter((target) => {
            if (!tiers.includes(target.tier)) {
                return false;
            }
            if (options.database !== undefined && target.database !== options.database) {
                return false;
            }
            if (filterSet === undefined) {
                return true;
            }

            return target.files.some((file) => filterSet.has(file));
        });
        if (targets.length === 0) {
            return undefined;
        }
        const bun: {
            readonly tier: TestTarget["tier"];
            readonly kind: "bun" | "dom" | "server" | "hydration";
            readonly database: TestTarget["database"];
            readonly files: readonly string[];
            readonly setups: readonly string[];
        }[] = [];
        const browserFiles: string[] = [];
        for (const target of targets) {
            // run the requested files in their order, the longest first in a schedule
            const own = new Set(target.files);
            const files =
                filterSet === undefined
                    ? target.files.toSorted()
                    : [...filterSet].filter((file) => own.has(file));
            if (files.length === 0) {
                continue;
            }
            if (target.tier === "scenario" && target.kind === "browser") {
                if (options.browser === undefined || mode !== "run") {
                    return undefined;
                }
                browserFiles.push(...files);
            } else if (
                (target.tier === "unit" || target.tier === "scenario") &&
                (target.kind === "bun" ||
                    target.kind === "dom" ||
                    target.kind === "server" ||
                    target.kind === "hydration")
            ) {
                bun.push({
                    tier: target.tier,
                    kind: target.kind,
                    database: target.database,
                    files,
                    setups: target.setups,
                });
            } else {
                return undefined;
            }
        }
        const browser = [...new Set(browserFiles)].toSorted();
        if (bun.length === 0 && browser.length === 0) {
            return undefined;
        }

        return {
            bun,
            browser,
            isWholePackageBrowser: filterSet === undefined && browser.length > 0,
        };
    }

    /** Run eligible Bun targets concurrently, then any browser scenarios directly. */
    async #runDirect(
        options: TestOptions,
        direct: {
            readonly bun: readonly {
                readonly tier: TestTarget["tier"];
                readonly kind: "bun" | "dom" | "server" | "hydration";
                readonly database: TestTarget["database"];
                readonly files: readonly string[];
                readonly setups: readonly string[];
            }[];
            readonly browser: readonly string[];
            readonly isWholePackageBrowser: boolean;
        },
        hasView: boolean,
        recorder: TestRecorder | undefined,
    ): Promise<number> {
        // count the runs each file has left, as one may run over several databases
        const started = this.environment.clock.now();
        const left = new Map<string, { runs: number; milliseconds: number }>();
        for (const file of [...direct.bun.flatMap(({ files }) => files), ...direct.browser]) {
            const { runs } = left.get(file) ?? { runs: 0 };
            left.set(file, { runs: runs + 1, milliseconds: 0 });
        }

        // record each file once it passed its last run, so a stopped run records the ones before
        const recording: Promise<void>[] = [];
        const pass = (files: readonly string[], runStarted: number) => {
            const milliseconds = (this.environment.clock.now() - runStarted) / files.length;
            for (const file of files) {
                const entry = present(left.get(file), "the runs of a test file");
                entry.runs -= 1;
                entry.milliseconds += milliseconds;
                if (entry.runs === 0 && recorder !== undefined) {
                    recording.push(recorder.file(file, entry.milliseconds));
                }
            }
        };
        const codes: number[] = [];

        // run Bun targets concurrently when independent, capping total workers to MOST_WORKERS
        if (direct.bun.length > 0) {
            const from = checkPackageDirectory();
            const test = createRequire(
                join(this.toolchain.locate(["@destack/test"], from), "package.json"),
            );
            const preload = test.resolve("@destack/package/bun/preload");
            const testPreload = test.resolve("@destack/test/runner/preload");
            const processors = this.environment.process.availableParallelism();
            const isScenario = direct.bun.some(({ tier }) => tier === "scenario");
            const available = isScenario
                ? Math.floor(processors / SCENARIO_PROCESSORS)
                : processors;
            const workers = Math.max(1, Math.min(MOST_WORKERS, available));

            // run each target's global setups serially to avoid shared fixture collisions,
            //  then run all bun test shards across a shared worker pool
            const prepared: {
                readonly target: (typeof direct.bun)[number];
                readonly provided: Readonly<Record<string, unknown>>;
                readonly teardowns: readonly (() => Promise<void> | void)[];
            }[] = [];
            const { files } = this.environment;
            const results = Project.#isMatching(options)
                ? await files.makeTemporaryDirectory(BunFileSystem.owned("destack-test-"))
                : undefined;
            try {
                for (const target of direct.bun) {
                    const setup = await this.#runBunSetups(target);
                    prepared.push({ target, ...setup });
                }
                const runs = prepared.flatMap(({ target, provided }) =>
                    this.#bunRuns(
                        this.environment.process.executable,
                        preload,
                        testPreload,
                        options,
                        target,
                        provided,
                        workers,
                        hasView,
                    ),
                );
                if (recorder !== undefined) {
                    const setup = this.environment.clock.now() - started;
                    recording.push(recorder.setup([...left.keys()], setup));
                }
                let next = 0;
                const runNext = async (): Promise<void> => {
                    while (next < runs.length) {
                        const run = runs[next];
                        const report =
                            results === undefined ? undefined : join(results, `${next}.xml`);
                        next += 1;
                        if (run === undefined) {
                            return;
                        }
                        const runStarted = this.environment.clock.now();
                        const reporting =
                            report === undefined
                                ? []
                                : ["--reporter=junit", `--reporter-outfile=${report}`];
                        const command = [...run.command, ...reporting];
                        const exited = await this.environment.process.spawn(command, {
                            workingDirectory: this.directory,
                            variables: run.variables,
                            stdout: "inherit",
                            stderr: "inherit",
                        }).exited;
                        const isUnmatched =
                            exited === 0 &&
                            report !== undefined &&
                            Project.#isUnmatched(await files.readTextFile(report));
                        codes.push(isUnmatched ? TestCode.unmatched : exited);
                        if (exited === 0) {
                            pass(run.files, runStarted);
                        }
                    }
                };
                await Promise.all(
                    Array.from({ length: Math.min(workers, runs.length) }, () => runNext()),
                );
                await Promise.all(recording);
                const code = TestCode.join(codes);
                if (code !== TestCode.passed && code !== TestCode.unmatched) {
                    return code;
                }
            } finally {
                for (const { teardowns } of prepared.toReversed()) {
                    for (const teardown of teardowns.toReversed()) {
                        await teardown();
                    }
                }
                if (results !== undefined) {
                    await files.remove(results, { recursive: true, force: true });
                }
            }
        }

        // run browser scenarios directly when selected
        if (direct.browser.length > 0 && options.browser !== undefined) {
            const browserStarted = this.environment.clock.now();
            const code = await options.browser(
                direct.isWholePackageBrowser ? undefined : direct.browser,
            );
            if (code === 0) {
                pass(direct.browser, browserStarted);
            }
            await Promise.all(recording);
            codes.push(code);
        }

        return TestCode.join(codes);
    }

    /** Report whether Bun's JUnit report counts no test that ran. */
    static #isUnmatched(report: string): boolean {
        const [, tests, skipped] = present(JUNIT_TOTALS.exec(report), "the totals of a report");

        return tests === skipped;
    }

    /** Run a target's global setups in-process and collect its provided context and teardowns. */
    async #runBunSetups(target: {
        readonly tier: TestTarget["tier"];
        readonly database: TestTarget["database"];
        readonly files: readonly string[];
        readonly setups: readonly string[];
    }): Promise<{
        readonly provided: Readonly<Record<string, unknown>>;
        readonly teardowns: readonly (() => Promise<void> | void)[];
    }> {
        // run global setups in-process and collect provided context values for workers
        const provided: Record<string, unknown> = {
            tier: target.tier,
            targets: { database: target.database },
        };
        const root = this.directory;
        const project = {
            config: { root },
            provide(key: string, value: unknown): void {
                provided[key] = value;
            },
            getProvidedContext(): Readonly<Record<string, unknown>> {
                return provided;
            },
            async globTestFiles(
                filters?: readonly string[],
            ): Promise<{ readonly testFiles: readonly string[] }> {
                const matched =
                    filters === undefined || filters.length === 0
                        ? target.files
                        : target.files.filter((file) =>
                              filters.some((filter) => file.includes(filter)),
                          );

                return { testFiles: matched.map((file) => join(root, file)) };
            },
        };
        const teardowns: (() => Promise<void> | void)[] = [];
        try {
            for (const setup of target.setups) {
                const loaded: unknown = await import(
                    pathToFileURL(join(this.directory, setup)).href
                );
                if (typeof loaded !== "object" || loaded === null) {
                    throw CheckError.of(
                        "CONFIGURATION_INVALID",
                        `setup '${setup}' is invalid: missing default export`,
                    );
                }
                const runSetup: unknown = Reflect.get(loaded, "default");
                if (typeof runSetup !== "function") {
                    throw CheckError.of(
                        "CONFIGURATION_INVALID",
                        `setup '${setup}' is invalid: default export is not a function`,
                    );
                }
                const teardown: unknown = await Reflect.apply(runSetup, undefined, [project]);
                if (typeof teardown === "function") {
                    teardowns.push(() => {
                        const settled: unknown = Reflect.apply(teardown, undefined, []);

                        return settled instanceof Promise
                            ? settled.then(() => undefined)
                            : undefined;
                    });
                }
            }
        } catch (error) {
            for (const teardown of teardowns.toReversed()) {
                await teardown();
            }
            throw error;
        }

        return { provided, teardowns };
    }

    /** Build `bun test` invocations for one target and its prepared setup context. */
    #bunRuns(
        executable: string,
        preload: string,
        testPreload: string,
        options: TestOptions,
        target: {
            readonly tier: TestTarget["tier"];
            readonly kind: "bun" | "dom" | "server" | "hydration";
            readonly database: TestTarget["database"];
            readonly files: readonly string[];
            readonly setups: readonly string[];
        },
        provided: Readonly<Record<string, unknown>>,
        workers: number,
        hasView: boolean,
    ): readonly {
        readonly command: readonly string[];
        readonly variables: Readonly<Record<string, string>>;
        readonly files: readonly string[];
    }[] {
        // resolve view preload and scenario driver modules when needed
        const { process } = this.environment;
        const viewFlags: string[] = [];
        const transformMode = target.kind !== "bun" ? target.kind : hasView ? "bun" : undefined;
        const viewRequire =
            transformMode !== undefined
                ? createRequire(
                      join(
                          this.toolchain.locate(["@destack/view"], this.directory),
                          "package.json",
                      ),
                  )
                : undefined;
        if (transformMode !== undefined && viewRequire !== undefined) {
            viewFlags.push(`--preload=${viewRequire.resolve("@destack/view/test/preload")}`);
            if (transformMode === "dom" || transformMode === "hydration") {
                viewFlags.push("--conditions=browser");
            }
        }
        const hasScenarioModules = target.files.some((file) => /\.scenario\.tsx?$/u.test(file));
        const scenarioDrivers = hasScenarioModules
            ? target.kind === "dom" && viewRequire !== undefined
                ? [viewRequire.resolve("@destack/view/test")]
                : [join(this.directory, "src/test/index.ts")]
            : undefined;

        // split small scenario suites individually to avoid stragglers, and batch larger suites by worker count
        const shardCount =
            options.mode === "watch"
                ? 1
                : target.tier === "scenario" && target.files.length <= workers * 2
                  ? target.files.length
                  : Math.min(workers, Math.max(1, target.files.length));
        const shards = Array.from({ length: shardCount }, (_, shard) =>
            target.files.filter((_file, index) => index % shardCount === shard),
        ).filter((shard) => shard.length > 0);
        const variables = {
            ...process.variables,
            DESTACK_VERSION: import.meta.destack.package.version,
            ...(transformMode === undefined ? {} : { DESTACK_TEST_TRANSFORM_MODE: transformMode }),
            ...(scenarioDrivers === undefined
                ? {}
                : { DESTACK_TEST_SCENARIO_DRIVERS: JSON.stringify(scenarioDrivers) }),
            DESTACK_TEST_CONTEXT: JSON.stringify(provided),
        };
        const timeout = TEST_TIERS[target.tier].hang;

        return shards.map((files) => ({
            command: [
                executable,
                "test",
                `--preload=${preload}`,
                ...viewFlags,
                `--preload=${testPreload}`,
                "--conditions=development",
                `--timeout=${timeout}`,
                ...(options.mode === "watch" ? ["--watch"] : []),
                ...(options.grep === undefined
                    ? []
                    : ["--pass-with-no-tests", "--test-name-pattern", options.grep]),
                ...files.map((file) => (file.startsWith("./") ? file : `./${file}`)),
            ],
            variables,
            files,
        }));
    }

    /** Link the engine's packages and the `link:` devDependencies into an app on the engine. */
    async link(): Promise<void> {
        await linkPackages(this.directory, await this.toolchain.engine(this.environment.files));
    }

    /** Write the settings the toolchain generates for the package. */
    async configure(): Promise<void> {
        await configurePackage(this.directory, this.toolchain, this.environment.files);
    }

    /** Report diagnostics with paths relative to the package. */
    #relative(diagnostics: readonly Diagnostic[]): CheckResult {
        return {
            diagnostics: diagnostics.map((each) => ({
                ...each,
                filename: isAbsolute(each.filename)
                    ? relative(this.directory, each.filename)
                    : each.filename,
            })),
        };
    }

    /** The options of the toolchain's tools for this package. */
    #options(files?: readonly string[]) {
        return {
            directory: this.directory,
            toolchain: this.toolchain,
            environment: this.environment,
            ...(files === undefined ? {} : { files: [...files] }),
        };
    }

    /** Typecheck the package's sources and tests with its generated settings. */
    #typecheck(): Promise<ToolResult> {
        return runBun(
            ["check", "--no-script", "--project", "tsconfig.json", "--no-pretty"],
            "bun check",
            this.directory,
            this.environment,
        );
    }

    /** Describe the package as a host does, refusing an object or a server it cannot run. */
    async #declarations(): Promise<Diagnostic[]> {
        // skip a package that declares nothing
        const declaration = join(this.directory, PACKAGE_DECLARATION);
        if (!(await this.environment.files.exists(declaration))) {
            return [];
        }

        // load and describe it in the package's own runtime
        const { code, stderr } = await runBun(
            ["--conditions=development", "--preload", PACKAGE_PRELOAD, "--eval", DESCRIBE_SCRIPT],
            "describe",
            this.directory,
            this.environment,
        );

        return code === 0
            ? []
            : [
                  {
                      code: "declaration",
                      message: stderr.trim(),
                      severity: "error",
                      filename: PACKAGE_DECLARATION,
                      labels: [],
                  },
              ];
    }

    /** Run the package's own script, failing as one diagnostic. */
    async #script(name: string): Promise<Diagnostic[]> {
        // skip a missing script
        if (this.manifest.scripts?.[name] === undefined) {
            return [];
        }

        // run it, reporting a failure with its output
        const { code, stdout, stderr } = await runTool(name, [], this.directory, this.environment);

        return code === 0
            ? []
            : [
                  {
                      code: `script/${name}`,
                      message: `script '${name}' failed with ${code}: ${(stderr || stdout).trim()}`,
                      severity: "error",
                      filename: "package.json",
                      labels: [],
                  },
              ];
    }

    /** Read the formatter's output as one diagnostic per changed file. */
    static #formatDiagnostics(result: ToolResult): Diagnostic[] {
        // report nothing for formatted files
        if (result.code === 0) {
            return [];
        }

        // read the unformatted files
        const listed = result.stdout
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== "");
        const filenames = listed.length === 0 ? ["."] : listed;

        return filenames.map((filename) => ({
            code: "format",
            message:
                listed.length === 0
                    ? `formatting failed: ${result.stderr.trim()}`
                    : "file is not formatted: run destack fix",
            severity: "error",
            filename,
            labels: [],
        }));
    }

    /** Read TypeScript's output as diagnostics. */
    static #typescriptDiagnostics(result: ToolResult, directory: string): Diagnostic[] {
        // report nothing for a clean program
        if (result.code === 0) {
            return [];
        }

        // read each diagnostic line
        const read = result.stdout.split("\n").flatMap((line): Diagnostic[] => {
            const [, filename, lineNumber, column, severity, code, message] =
                TYPESCRIPT_DIAGNOSTIC.exec(line.trim()) ?? [];
            if (filename === undefined || message === undefined) {
                return [];
            }

            return [
                {
                    code: code ?? "typescript",
                    message,
                    severity: severity === "warning" ? "warning" : "error",
                    filename,
                    labels: [
                        {
                            span: {
                                offset: 0,
                                length: 0,
                                line: Number(lineNumber),
                                column: Number(column),
                            },
                        },
                    ],
                },
            ];
        });

        return read.length > 0
            ? read
            : [
                  {
                      code: "typescript",
                      message: `typecheck failed in '${directory}': ${(result.stderr || result.stdout).trim()}`,
                      severity: "error",
                      filename: "tsconfig.json",
                      labels: [],
                  },
              ];
    }
}
