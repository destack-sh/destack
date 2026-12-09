import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve } from "node:path";
import { type Environment, FileSystemError } from "@destack/environment";
import { BunFileSystem } from "@destack/environment/bun";
import { checkPackage, fixPackage } from "../check/check.ts";
import { configurePackage, linkEngine } from "../check/configuration.ts";
import { formatPackage } from "../check/format.ts";
import { type Manifest, readManifest } from "../check/manifest.ts";
import { runBun, runTool, type ToolResult } from "../check/tool.ts";
import type { CheckResult, Diagnostic } from "../diagnostic/diagnostic.ts";
import { CheckError } from "../error/index.ts";
import { Readme } from "../markdown/index.ts";
import { Toolchain } from "../toolchain/index.ts";
import { Checkout, listChangedModules, Workspace } from "../workspace/index.ts";
import { Digest, schema } from "@destack/schema";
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
        // check formatting, types and the README
        const started = this.environment.clock.now();
        const formatted = Project.#formatDiagnostics(await formatPackage(this.#options(), false));
        const typed = Project.#typescriptDiagnostics(await this.#typecheck(), this.directory);
        const listed = Project.#typescriptDiagnostics(
            await Readme.check(this.directory, this.toolchain, this.environment),
            this.directory,
        );
        const named = await Readme.resolve(this.directory, this.environment);

        // lint every module or the changed ones
        const files =
            options.since === undefined
                ? undefined
                : await listChangedModules(this.directory, options.since, this.environment);
        const linted =
            files?.length === 0 ? [] : (await checkPackage(this.#options(files))).diagnostics;

        // run the package's own check last
        const own = await this.#script("check");

        // record a workspace member's whole check duration for CI's schedule
        const store = await TestStore.open(this.environment);
        const workspace = await Workspace.read(this.directory, this.environment.files);
        if (options.since === undefined && workspace !== undefined) {
            const member = relative(workspace.root, this.directory) || ".";
            await store.check(member, this.environment.clock.now() - started);
        }

        return this.#relative([...formatted, ...typed, ...listed, ...named, ...linted, ...own]);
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
            return await this.#run(options, hasNode, undefined);
        }

        // select the files that have not passed over the package's inputs
        const store = await TestStore.open(this.environment);
        const member = await this.member();
        const inputs = await this.inputs(options);
        const passed = await store.passed(this.directory, member, inputs);
        const named = options.files ?? [];
        const selected =
            named.length === 0
                ? this.files(planned, options)
                : named.map((file) => this.#file(file));
        const missing = selected.filter((file) => !passed.has(file));
        if (missing.length === 0) {
            this.environment.process.stderr.writeSync(
                new TextEncoder().encode(
                    `tests passed before over the same inputs (${inputs.slice(0, 12)})\n`,
                ),
            );

            return 0;
        }

        // run the missing files, then record them once the whole run passed, as unhandled errors belong to no file
        const directory = await this.environment.files.makeTemporaryDirectory(
            BunFileSystem.owned("destack-test-"),
        );
        try {
            const code = await this.#run({ ...options, files: missing }, hasNode, directory);
            if (code === 0) {
                await store.pass(this.directory, member, inputs, await this.#passes(directory));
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

    /** Digest what a test run reads besides its files: packages, lockfile, runtime, options. */
    async inputs(options: TestOptions): Promise<Digest> {
        // list the package and its dependencies
        const { files, process, crypto } = this.environment;
        const workspace = await this.#workspace();
        const directories = workspace
            .dependencies(await this.member())
            .map((each) => join(workspace.root, each));

        // key each package by its checkout's blobs, and the lockfile by its bytes
        const checkout = await Checkout.list(workspace.root, this.environment);
        const packages = await Promise.all(
            directories
                .toSorted((left, right) => left.localeCompare(right))
                .map(async (each) => [
                    relative(workspace.root, each),
                    await checkout.identify(each),
                ]),
        );
        const lockfile = await Digest.of(
            await files.readFile(join(workspace.root, "bun.lock")),
            crypto,
        );
        const linked = await this.#linked(workspace.root);
        const digests = [...packages, ...linked, ["bun.lock", lockfile]];

        // key the run by its tiers, database and test variables, never by its files
        const selection = { tiers: options.tiers ?? DEFAULT_TIERS, database: options.database };
        const variables = Object.entries(process.variables)
            .filter(([name]) => name.startsWith("DESTACK_TEST_"))
            .toSorted(([left], [right]) => left.localeCompare(right));

        return await Digest.json(
            { digests, runtime: process.runtime.revision, selection, variables },
            crypto,
        );
    }

    /** Key each package linked in from outside the workspace, by name. */
    async #linked(root: string): Promise<(readonly [string, Digest | string])[]> {
        // list the installed packages, scoped ones below their scope
        const { files } = this.environment;
        const modules = join(root, "node_modules");
        const entries = (await files.exists(modules)) ? await files.readDirectory(modules) : [];
        const scoped = await Promise.all(
            entries.map(async (entry) =>
                entry.name.startsWith("@") && entry.kind === "directory"
                    ? (await files.readDirectory(join(modules, entry.name))).map((each) => ({
                          ...each,
                          name: `${entry.name}/${each.name}`,
                      }))
                    : [entry],
            ),
        );

        // key the links leading outside the workspace, which its lockfile does not pin
        const keyed = await Promise.all(
            scoped
                .flat()
                .filter((entry) => entry.kind === "symlink")
                .toSorted((left, right) => left.name.localeCompare(right.name))
                .map(async ({ name }) => {
                    // follow the link, keying only a target outside the workspace
                    const target = await files.realPath(join(modules, name));
                    if (!relative(root, target).startsWith("..")) {
                        return [];
                    }

                    // key an installed one by its versioned path, and a checked out one by its blobs
                    if (target.includes("/node_modules/")) {
                        return [[name, target] as const];
                    } else {
                        const checkout = await Checkout.list(target, this.environment, "directory");

                        return [[name, await checkout.identify(target)] as const];
                    }
                }),
        );

        return keyed.flat();
    }

    /** Run the Bun targets, then the Node targets, writing results into a directory if given. */
    async #run(
        options: TestOptions,
        hasNode: boolean,
        results: string | undefined,
    ): Promise<number> {
        // find Vitest, the plan's configuration and the preload among the toolchain's packages
        const from = Toolchain.packageDirectory();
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
              )
            : 0;

        return bun !== 0 ? bun : node;
    }

    /** Read the files a passing run ran in every project and runtime, with their durations. */
    async #passes(directory: string): Promise<Map<string, number>> {
        // sum each file's durations and note any failure, over both runtimes' results
        const { files } = this.environment;
        const durations = new Map<string, number>();
        const failed = new Set<string>();
        for (const name of ["bun.json", "node.json"]) {
            const path = join(directory, name);
            const text = await files.readTextFile(path).catch(FileSystemError.absent);
            if (text !== undefined) {
                const report = VitestReport.parse(JSON.parse(text));
                for (const result of report.testResults) {
                    const file = relative(this.directory, result.name);
                    const milliseconds = result.endTime - result.startTime;
                    durations.set(file, (durations.get(file) ?? 0) + milliseconds);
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

        return durations;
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
    ): Promise<number> {
        // run the selected targets on up to four workers, naming the results file the configuration writes
        const { process } = this.environment;
        const {
            MATRIX_VARIABLE,
            OBSERVE_VARIABLE,
            PROFILE_VARIABLE,
            RESULTS_VARIABLE,
            OPEN_VARIABLE,
            SPACE_VARIABLE,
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
                ...(options.observe === undefined
                    ? {}
                    : { [OBSERVE_VARIABLE]: options.observe.join(",") }),
                ...(options.space === undefined ? {} : { [SPACE_VARIABLE]: options.space }),
                ...(options.isProfiling === true ? { [PROFILE_VARIABLE]: "1" } : {}),
                ...(options.matrix === undefined || options.matrix.length === 0
                    ? {}
                    : { [MATRIX_VARIABLE]: options.matrix.join(";") }),
            },
            stdout: "inherit",
            stderr: "inherit",
        });

        return await child.exited;
    }

    /** Link the engine's packages into an app on the engine. */
    async link(): Promise<void> {
        await linkEngine(this.directory, await this.toolchain.engine(this.environment.files));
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
