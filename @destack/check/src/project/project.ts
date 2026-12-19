import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve } from "node:path";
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
import { schema } from "@destack/schema";
import type { TestPlan } from "@destack/test/plan";
import type { TestTier } from "@destack/test/config";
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
});

/** The tiers a test run includes by default. */
const DEFAULT_TIERS: readonly TestTier[] = ["unit", "scenario"];

/** How many characters of an invalid report its refusal shows, about one terminal line. */
const REPORT_START_LENGTH = 80;

/** The most test workers a run starts, at two cores each. */
const MOST_WORKERS = 4;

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
    /** The test files, every file by default. */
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
}

/** A plain TypeScript diagnostic line. */
const TYPESCRIPT_DIAGNOSTIC = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/u;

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
        toolchain: Toolchain = Toolchain.workspace(),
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
        const [formatResult, typeResult, readmeResult, named, quoted, lintResult] =
            await Promise.all([
                formatPackage(this.#options(), false),
                this.#typecheck(),
                Readme.check(this.directory, this.toolchain, this.environment),
                Readme.resolve(this.directory, this.environment),
                Readme.compare(this.directory, this.environment),
                files?.length === 0
                    ? Promise.resolve({ diagnostics: [] })
                    : checkPackage(this.#options(files)),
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
        // reuse a live `--open` test session when one is listening for this package
        const attached = await this.#openSession(options);
        if (attached !== undefined) {
            return attached;
        }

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
        if (!isRecorded) {
            return await this.#run(options, hasNode, undefined, (options.files?.length ?? 0) > 0);
        }

        // run the selected files, then record their durations and setup time once the whole run passed
        const store = await TestStore.open(this.environment);
        const member = await this.member();
        const named = options.files ?? [];
        const selected =
            named.length === 0
                ? this.files(planned, options)
                : named.map((file) => this.#file(file));
        const hasScenarios = planned.targets.some((target) => target.tier === "scenario");
        const isScenarioRun = !hasScenarios || selected.some((file) => /\.scenario\./u.test(file));
        const directory = await this.environment.files.makeTemporaryDirectory(
            BunFileSystem.owned("destack-test-"),
        );
        try {
            const started = this.environment.clock.now();
            const code = await this.#run(
                { ...options, files: selected },
                hasNode,
                directory,
                named.length > 0,
            );
            if (code === 0) {
                const { durations, firstStarted } = await this.#passes(directory);
                const setup =
                    isScenarioRun && firstStarted !== undefined
                        ? Math.max(0, firstStarted - started)
                        : undefined;
                const workspace = await Workspace.read(this.directory, this.environment.files);
                const digest =
                    options.database === undefined &&
                    workspace !== undefined &&
                    store.bucket !== undefined
                        ? await this.digest(workspace, member)
                        : undefined;
                await store.record(member, durations, setup, digest);
            }

            return code;
        } finally {
            await this.environment.files.remove(directory, { recursive: true, force: true });
        }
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
        const members = workspace.members.map((each) => relative(workspace.root, each.directory));
        const digests = await packageDigests(workspace.root, members, this.environment);

        return digests.get(member);
    }

    /** Dispatch an eligible run to a live `--open` session over its Unix socket, absent if none. */
    async #openSession(options: TestOptions): Promise<number | undefined> {
        // only attach simple scenario/test runs without mode, bench, matrix, space, profile or update flags
        const isEligible =
            (options.mode ?? "run") === "run" &&
            options.isUpdating !== true &&
            options.isProfiling !== true &&
            options.space === undefined &&
            (options.matrix ?? []).length === 0 &&
            options.tiers?.includes("bench") !== true &&
            options.tiers?.includes("unit") !== true;
        if (!isEligible) {
            return undefined;
        }

        // check whether a live `--open` socket exists for this package
        const { OPEN_SOCKET } = await import("@destack/test/plan");
        const socket = join(this.directory, OPEN_SOCKET);
        if (!(await this.environment.files.exists(socket))) {
            return undefined;
        }

        // send the run request, falling back to a cold run if the socket is stale
        const payload = {
            ...(options.files === undefined ? {} : { files: options.files }),
            ...(options.grep === undefined ? {} : { grep: options.grep }),
            ...(options.observe === undefined ? {} : { observe: options.observe }),
        };
        let response: Response;
        try {
            response = await this.environment.network.fetch(
                new Request("http://localhost/run", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(payload),
                }),
                { unix: socket },
            );
        } catch {
            return undefined;
        }
        if (!response.ok) {
            return undefined;
        }

        // parse and report the warm run's outcome
        const result = schema
            .object({
                ok: schema.boolean(),
                passed: schema.number(),
                failed: schema.number(),
                skipped: schema.number(),
                durationMs: schema.number(),
            })
            .parse(await response.json());
        const seconds = (result.durationMs / 1000).toFixed(2);
        this.environment.process.stderr.writeSync(
            `open session: ${String(result.passed)} passed, ${String(result.failed)} failed, ${String(result.skipped)} skipped in ${seconds} s\n`,
        );

        return result.ok ? 0 : 1;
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
            : 0;

        return bun !== 0 ? bun : node;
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

    /** Read a file argument relative to the package, as the plan lists its files. */
    #file(file: string): string {
        return isAbsolute(file) ? relative(this.directory, file) : file;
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
                          [FILES_VARIABLE]: (options.files ?? [])
                              .map((file) => this.#file(file))
                              .join(","),
                      }
                    : {}),
            },
            stdout: "inherit",
            stderr: "inherit",
        });

        return await child.exited;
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
