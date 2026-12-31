import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ViteUserConfig } from "vitest/config";
import type { Environment, FileSystem } from "@destack/environment";
import { PackageDefinition, TestDatabase, type TestSettings } from "@destack/package";
import type { TransformContext } from "@destack/package/build";
import type { PluginOption } from "vite";
import { Resolver } from "@destack/package/resolver";
import { present, schema, Version } from "@destack/schema";
import type { defineConfiguration, ProjectConfiguration } from "../config/config.ts";
import type { TestTier } from "../config/tier.ts";
import { TRANSFORM_VARIABLE } from "../config/variable.ts";

/** The directories a package's tests live in. */
const TEST_DIRECTORIES = ["src", "tests"] as const;

/** The directories whose files are never tests: installed packages and fixtures. */
const IGNORED = new Set(["node_modules", "fixture", "fixtures"]);

/** The global setup a package's tests run once, when the package has one. */
const SETUP = "src/test/setup.ts";

/** The global setup a package's scenario and bench tests run once, when the package has one. */
const SCENARIO_SETUP = "src/test/scenario.setup.ts";

/** A package's test kit, whose drivers play its scenario modules. */
const TEST_KIT = "src/test/index.ts";

/** The module that compiles the views a Bun process loads. */
const VIEW_PRELOAD = "@destack/view/test/preload";

/** The builds and workers a machine places, which Bun loads itself rather than the test server. */
const MACHINE_FILES = /\/destack-machine-[^/]+\/(?:builds|workers)\//u;

/** Non-test TypeScript modules loaded natively by Bun's preloaded module transformer. */
const NATIVE_TYPESCRIPT = /^(?!.*\/@destack\/test\/src\/).*(?<!\.test|\.scenario)\.ts$/u;

/** The package.json fields a plan reads: the development dependencies its tests declare. */
const BuildManifest = schema.looseObject({
    devDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
});

/** The databases a package's tests run against when its definition names none. */
const DEFAULT_DATABASES: TestDatabase[] = ["sqlite"];

/** Where a test runs. */
export type TestKind = "bun" | "node" | "dom" | "browser" | "server" | "hydration";

/** Where view scenarios run. */
export type TestView = "dom" | "browser";

/** The runtime a test run starts: Node for the Node targets, Bun for every other. */
export type TestRuntime = "bun" | "node";

/** One runnable set of a package's test files, in one tier, kind and database. */
export interface TestTarget {
    /** The target's name, such as `unit:dom:sqlite`, which reports and filters use. */
    readonly name: string;
    /** The tier: unit, scenario or bench. */
    readonly tier: TestTier;
    /** Where the tests run. */
    readonly kind: TestKind;
    /** The database the tests run against. */
    readonly database: TestDatabase;
    /** The test files, relative to the package. */
    readonly files: readonly string[];
    /** The global setups, relative to the package. */
    readonly setups: readonly string[];
}

/** The kinds whose tests run with views in a Bun process. */
export type TestViewKind = Exclude<TestKind, "node" | "browser">;

/** How a Bun process compiles the views that its tests import. */
export interface TestViewCompiler {
    /** The module that the process loads first. */
    readonly preload: string;
    /** The variables of the process. */
    readonly variables: Readonly<Record<string, string>>;
}

/** A test file's suffix: its tier and kind, and whether bench plays it too. */
interface TestSuffix {
    /** The suffix that marks it. */
    readonly suffix: RegExp;
    /** How it costs. */
    readonly tier: TestTier;
    /** Where it runs, "view" for the kind a run picks for view scenarios. */
    readonly kind: TestKind | "view";
    /** Whether the bench tier measures it too. */
    readonly isBenched: boolean;
}

/** The test files' suffixes, most specific first. */
const SUFFIXES: readonly TestSuffix[] = [
    {
        suffix: /\.scenario\.test\.tsx$/u,
        tier: "scenario",
        kind: "dom",
        isBenched: false,
    },
    {
        suffix: /\.scenario\.test\.ts$/u,
        tier: "scenario",
        kind: "bun",
        isBenched: false,
    },
    {
        suffix: /\.browser\.scenario\.tsx$/u,
        tier: "scenario",
        kind: "browser",
        isBenched: true,
    },
    { suffix: /\.scenario\.tsx$/u, tier: "scenario", kind: "view", isBenched: true },
    { suffix: /\.scenario\.ts$/u, tier: "scenario", kind: "bun", isBenched: true },
    { suffix: /\.node\.test\.ts$/u, tier: "unit", kind: "node", isBenched: false },
    {
        suffix: /\.server\.test\.tsx?$/u,
        tier: "unit",
        kind: "server",
        isBenched: false,
    },
    {
        suffix: /\.hydration\.test\.tsx$/u,
        tier: "unit",
        kind: "hydration",
        isBenched: false,
    },
    { suffix: /\.test\.tsx$/u, tier: "unit", kind: "dom", isBenched: false },
    { suffix: /\.test\.ts$/u, tier: "unit", kind: "bun", isBenched: false },
];

/** Observations that require a real Chromium browser rather than happy-dom. */
const BROWSER_OBSERVATIONS = new Set([
    "screenshot.png",
    "video.webm",
    "video.mp4",
    "video.gif",
    "trace.zip",
    "strip.png",
    "report.html",
]);

/** Every target of a package's tests, derived from its files and its definition. */
export class TestPlan {
    /** The package's directory. */
    readonly directory: string;
    /** The targets, in a stable order. */
    readonly targets: readonly TestTarget[];
    /** Whether the package runs in Bun alone, so tests resolve with Bun's conditions. */
    readonly isBunOnly: boolean;

    /** Plan a package's targets. */
    private constructor(directory: string, targets: readonly TestTarget[], isBunOnly: boolean) {
        // set the package, its targets and its runtimes
        this.directory = directory;
        this.targets = targets;
        this.isBunOnly = isBunOnly;
    }

    /** Whether the package has tests of views. */
    get hasView(): boolean {
        return this.targets.some(({ kind }) => kind !== "bun" && kind !== "node");
    }

    /** Choose how a Bun process compiles views for tests of a kind, absent without views. */
    compiler(kind: TestViewKind): TestViewCompiler | undefined {
        return kind === "bun" && !this.hasView
            ? undefined
            : { preload: VIEW_PRELOAD, variables: { [TRANSFORM_VARIABLE]: kind } };
    }

    /** Choose Chromium for runs that show view scenarios, else happy-dom. */
    static view(run: {
        readonly isOpen: boolean;
        readonly isMatrix: boolean;
        readonly observe: readonly string[];
    }): TestView {
        return run.isOpen ||
            run.isMatrix ||
            run.observe.some((name) => BROWSER_OBSERVATIONS.has(name))
            ? "browser"
            : "dom";
    }

    /** Plan the tests of the package in a directory from its files and its definition. */
    static async of(directory: string, files: FileSystem, view: TestView): Promise<TestPlan> {
        // read the databases the definition names, SQLite alone by default
        const path = join(directory, "destack.json");
        const definition = PackageDefinition.read(await files.readTextFile(path), path);
        const settings = definition.test ?? { databases: DEFAULT_DATABASES };

        // list the test files and the setups
        const listed = await TestPlan.#list(directory, files);
        const all = (await files.exists(join(directory, SETUP))) ? SETUP : undefined;
        const scenario = (await files.exists(join(directory, SCENARIO_SETUP)))
            ? SCENARIO_SETUP
            : undefined;
        const setups = {
            ...(all === undefined ? {} : { all }),
            ...(scenario === undefined ? {} : { scenario }),
        };

        // read whether the package runs in Bun alone, outside any browser
        const isBunOnly = definition.runtimes?.includes("browser") !== true;

        return new TestPlan(directory, TestPlan.derive(listed, settings, setups, view), isBunOnly);
    }

    /** Derive a package's targets: one per tier, kind and database that has files. */
    static derive(
        listed: readonly string[],
        settings: Readonly<TestSettings>,
        setup: { readonly all?: string; readonly scenario?: string },
        view: TestView,
    ): TestTarget[] {
        // sort each file into its tier and environment, a scenario module into bench too
        const sorted = [...listed].toSorted().flatMap((file) => {
            // find the file's kind, leaving files of no kind out
            const suffix = SUFFIXES.find((each) => each.suffix.test(file));
            if (suffix === undefined) {
                return [];
            }
            const kind = suffix.kind === "view" ? view : suffix.kind;
            const placed = { tier: suffix.tier, kind, file };

            return suffix.isBenched ? [placed, { ...placed, tier: "bench" as const }] : [placed];
        });
        const groups = Map.groupBy(sorted, (each) => `${each.tier}:${each.kind}`);

        // run each group's files per database, a file's override matching an exact file or directory prefix
        const databasesOf = (file: string) =>
            settings.overrides?.find((override) =>
                override.files.some((entry) =>
                    entry.endsWith("/") ? file.startsWith(entry) : entry === file,
                ),
            )?.databases ?? settings.databases;

        return [...groups.values()].flatMap((group): TestTarget[] => {
            // take the group's tier, kind and setups
            const { tier, kind } = present(group[0], "a group's first file");
            const setups = [
                ...(setup.all === undefined ? [] : [setup.all]),
                ...(tier === "unit" || setup.scenario === undefined ? [] : [setup.scenario]),
            ];

            // plan one target per database with files
            return TestDatabase.options.flatMap((database): TestTarget[] => {
                const files = group
                    .filter((each) => databasesOf(each.file).includes(database))
                    .map((each) => each.file);

                return files.length === 0
                    ? []
                    : [
                          {
                              tier,
                              kind,
                              files,
                              setups,
                              name: `${tier}:${kind}:${database}`,
                              database,
                          },
                      ];
            });
        });
    }

    /** Configure Vitest with one project per target of a runtime, as `destack test` runs it. */
    async configuration(
        environment: Environment<"files" | "process">,
        runtime: TestRuntime = "bun",
        options: { readonly isWatch?: boolean } = {},
    ): Promise<ViteUserConfig> {
        // load Vitest, which a plan of targets alone runs without
        const [{ configDefaults }, { defineConfiguration, scenarioPlugin }] = await Promise.all([
            import("vitest/config"),
            import("../config/config.ts"),
        ]);

        // play scenario modules through the test kit's drivers, refusing a package without one
        const hasModules = this.targets.some(
            (target) => target.tier === "bench" && target.kind === "bun",
        );
        const kit = join(this.directory, TEST_KIT);
        if (hasModules && !(await environment.files.exists(kit))) {
            throw new TypeError(
                `package '${this.directory}' plays scenario modules without drivers: export them from ${TEST_KIT}`,
            );
        }

        // resolve the engine's packages at the version the run gives its sources
        const given = present(
            environment.process.variables["DESTACK_VERSION"],
            "the source version",
        );
        const resolver = await Resolver.host(environment.files, Version.parse(given));

        // transform Bun's modules as a build does, for a package whose tests declare @destack/build
        const manifest = BuildManifest.parse(
            JSON.parse(await environment.files.readTextFile(join(this.directory, "package.json"))),
        );
        const build =
            manifest.devDependencies?.["@destack/build"] === undefined
                ? undefined
                : await this.#kit("@destack/build/local", isBuildKit, resolver);
        const context = {
            directory: this.directory,
            runtime: "bun",
            server: true,
            environment,
        } as const;
        const transforms = build === undefined ? [] : await build.loadTransforms(context, resolver);

        // configure each target, resolving a package that runs in Bun alone as Bun does
        const targets = this.targets.filter(
            (target) => (target.kind === "node") === (runtime === "node"),
        );
        const isNative = options.isWatch !== true && transforms.length === 0;
        const preload = fileURLToPath(import.meta.resolve("@destack/package/bun/preload"));
        const execArgv = runtime === "bun" ? [`--preload=${preload}`] : undefined;
        const projects = await Promise.all(
            targets.map((target) =>
                this.#project(target, environment, resolver, isNative, execArgv),
            ),
        );
        const conditions = { conditions: ["bun"], externalConditions: ["bun"] };

        return defineConfiguration(
            {
                root: this.directory,
                ...(this.isBunOnly ? { ssr: { resolve: conditions } } : {}),
                plugins: [...transforms, ...(hasModules ? [scenarioPlugin([kit])] : [])],
                test: {
                    projects,
                    environment: "node",
                    // preload Bun's module transformer in every worker fork regardless of bunfig.toml
                    ...(execArgv === undefined ? {} : { execArgv }),
                    // rerun a watching run on any change to the sources, as pages load modules outside the tests' imports
                    forceRerunTriggers: [...configDefaults.forceRerunTriggers, "**/src/**"],
                },
            },
            environment,
            resolver,
        );
    }

    /** Configure one target: Bun, Node and types extend the plan, renders use the view kit. */
    async #project(
        target: TestTarget,
        environment: Environment<"files" | "process">,
        resolver: Resolver,
        isNative: boolean,
        execArgv: readonly string[] | undefined,
    ): Promise<ProjectConfiguration> {
        // name the target's tests, which its database names further, with its setups
        const { tier, kind: runs, database, files, setups } = target;
        const base = {
            tier,
            targets: { database: [database] as const },
        } as const;
        const test = {
            name: `${tier}:${runs}`,
            ...(setups.length === 0 ? {} : { globalSetup: [...setups] }),
        };

        // run outside a DOM unless rendering, so no transform's plugin chooses an environment instead
        const outside = { ...test, environment: "node" };

        // run Bun tests loading non-test TypeScript natively without Vite transforms or watch, and Node tests as they are
        if (runs === "node") {
            return { extends: true, ...base, test: { ...outside, include: [...files] } };
        } else if (runs === "bun") {
            const external = isNative ? [MACHINE_FILES, NATIVE_TYPESCRIPT] : [MACHINE_FILES];
            const server = { deps: { external } };

            // compile the views that Bun loads
            const compiler = this.compiler(runs);
            const views =
                compiler === undefined || execArgv === undefined
                    ? {}
                    : {
                          env: { ...compiler.variables },
                          execArgv: [
                              ...execArgv,
                              `--preload=${await this.#resolve(compiler.preload, resolver)}`,
                          ],
                      };

            return {
                extends: true,
                ...base,
                test: { ...outside, ...views, include: [...files], server },
            };
        }

        // render through @destack/view, in its DOM, as a server, or hydrating
        const view = await this.#kit("@destack/view/test/config", isViewTestKit, resolver);
        const rendered = view.defineConfiguration(
            {
                tier,
                root: this.directory,
                test: {
                    ...test,
                    include: [...files],
                    // pass Bun's module preload explicitly, as extends: false drops the root execArgv
                    ...(execArgv === undefined ? {} : { execArgv: [...execArgv] }),
                    ...(runs === "server" ? { environment: "node" } : {}),
                },
            },
            environment,
            { isHydrated: runs === "hydration", isBrowser: runs === "browser", resolver },
        );

        return { extends: false, ...base, ...rendered };
    }

    /** Resolve a module of the engine, as the package's tests import it. */
    async #resolve(specifier: string, resolver: Resolver): Promise<string> {
        const resolved = await resolver.resolve(specifier, this.directory);

        return present(resolved, `the engine's '${specifier}'`);
    }

    /** Open a kit of the engine, refusing one lacking what the plan calls. */
    async #kit<Kit>(
        specifier: string,
        isKit: (module: unknown) => module is Kit,
        resolver: Resolver,
    ): Promise<Kit> {
        // import the engine's copy
        const path = await this.#resolve(specifier, resolver);
        const kit: unknown = await import(pathToFileURL(path).href);
        if (!isKit(kit)) {
            throw new TypeError(
                `package '${this.directory}' resolves '${specifier}' without what its tests run through`,
            );
        }

        return kit;
    }

    /** List the files of a package's test directories relative to it, leaving fixtures out. */
    static async #list(directory: string, files: FileSystem): Promise<string[]> {
        // walk each test directory the package has
        const listed: string[] = [];
        for (const name of TEST_DIRECTORIES) {
            if (await files.exists(join(directory, name))) {
                await TestPlan.#walk(directory, name, files, listed);
            }
        }

        return listed;
    }

    /** Add the files below a package directory to a list, skipping ignored directories. */
    static async #walk(
        directory: string,
        path: string,
        files: FileSystem,
        listed: string[],
    ): Promise<void> {
        for (const entry of await files.readDirectory(join(directory, path))) {
            // descend into a directory that can hold tests, and add each file
            const child = join(path, entry.name);
            if (entry.kind === "directory" && !IGNORED.has(entry.name)) {
                await TestPlan.#walk(directory, child, files, listed);
            } else if (entry.kind === "file") {
                listed.push(child);
            }
        }
    }
}

/** What a plan renders tests through: @destack/view's test kit, which depends on this package. */
interface ViewTestKit {
    /** Configure a rendering target's tests. */
    readonly defineConfiguration: (
        configuration: Parameters<typeof defineConfiguration>[0] & { readonly tier: TestTier },
        environment: Environment<"files" | "process">,
        options: {
            readonly isHydrated: boolean;
            readonly isBrowser: boolean;
            readonly resolver: Resolver;
        },
    ) => ViteUserConfig;
}

/** Report whether a module is @destack/view's test kit. */
function isViewTestKit(module: unknown): module is ViewTestKit {
    return (
        typeof module === "object" &&
        module !== null &&
        "defineConfiguration" in module &&
        typeof module.defineConfiguration === "function"
    );
}

/** What a plan transforms Bun's modules with: @destack/build's loader. */
interface BuildKit {
    /** Load the transforms of a package's own build extension and its dependencies'. */
    readonly loadTransforms: (
        context: Omit<TransformContext, "dependencies" | "mode" | "resolver">,
        resolver: Resolver,
    ) => Promise<PluginOption[]>;
}

/** Report whether a module is @destack/build's local kit. */
function isBuildKit(module: unknown): module is BuildKit {
    return (
        typeof module === "object" &&
        module !== null &&
        "loadTransforms" in module &&
        typeof module.loadTransforms === "function"
    );
}
