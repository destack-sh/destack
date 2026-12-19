import { TelemetryScope } from "@destack/telemetry";
import { fixtureGraph } from "@destack/build/test";
import { Account, account } from "@destack/account/object";
import type { Environment } from "@destack/environment";
import { fileURLToPath } from "node:url";
import { HOME_INSTALLATION, type Installations } from "@destack/account/object";
import type { ReleaseRegistry } from "@destack/universe";
import {
    BUNDLE_RUNTIMES,
    CompilerPool,
    BuildLinker,
    LocalBuildStore,
    Workspace,
} from "@destack/build";
import { Toolchain } from "@destack/package/toolchain";
import { TestRun } from "@destack/db/test";
import { join } from "node:path";
import { RemoteBuildStore } from "@destack/build/store";
import { ObjectCollection } from "@destack/object/client";
import { Scope } from "@destack/sync";
import { BuildLayer } from "@destack/package/manifest";
import { testStore } from "@destack/build/test";
import forgePackage, { FORGE_INSTALLATION } from "@destack/forge/package";
import installationPackage from "@destack/installation/package";
import { InstallationMount, PackageMount, SpaceMount } from "@destack/object";
import {
    DistributionManifest,
    DistributionPlatform,
    type PackageId,
    PackageName,
    PackageRelease,
    PackageRole,
} from "@destack/package";
import { BuildReader, BuildImage, BuildManifest } from "@destack/package/manifest";
import registryPackage from "@destack/registry/package";
import {
    canonicalize,
    Digest,
    found,
    type Identifier,
    present,
    schema,
    Version,
} from "@destack/schema";
import { inject, onTestFinished, type TestProject } from "@destack/test";
import { Driver, testImageStore } from "@destack/test/scenario";
import type { Scenario } from "@destack/scenario";
import { TestWorld } from "../../test/world.ts";
import { testHost } from "@destack/test/host";
import type { Machine } from "../../machine/index.ts";
import { MachineError } from "../../error/index.ts";
import {
    FIXTURE_RELEASE,
    NEXT_RELEASE,
    SCENARIO_FIXTURES,
    TestFixture,
    WORLD_FIXTURES,
} from "./fixture.ts";

/** The run's provided values the worlds read. */
declare module "vitest" {
    /** The values a run's setup provides to its tests. */
    export interface ProvidedContext {
        /** The manifest digests of the run's builds, by name, absent without a setup. */
        built?: Readonly<Record<string, string>>;
        /** The directory of the layer every computer ships, absent without a setup. */
        layer?: string;
        /** The manifest digests of the packages only scenarios install, by name. */
        scenarios?: Readonly<Record<string, string>>;
        /** Where computers' state directories move after their tests, absent without a setup. */
        trash?: string;
        /** The single scenario a warm child builds, absent outside `TestDistribution.warm`. */
        warmScenario?: string;
        /** The script spawning parallel warm waves, absent outside `TestDistribution.warm`. */
        warmScript?: string;
    }
}

/** The directory in the run's images entry with the dependency trees its computers share. */
const TREES_DIRECTORY = "trees";

/** The variable the run's setup writes templates with: its images' digests by name. */
export const BUILDS_VARIABLE = "DESTACK_MACHINE_BUILDS";

/** The run variable with the directory of the layer every computer ships. */
export const LAYER_VARIABLE = "DESTACK_MACHINE_LAYER";

/** The run variable with the images of the packages only scenarios install, by name. */
export const SCENARIOS_VARIABLE = "DESTACK_MACHINE_SCENARIOS";

/** The commit SHA of a pre-built distribution in the cache directory. */
const DISTRIBUTION_COMMIT_VARIABLE = "DESTACK_WARM_COMMIT";

/** The retention root name for the current commit's warmed distribution images. */
const WARM_ROOT = "destack:test:warm";

/** A distribution's built images, scenario images and layer directory. */
const DistributionBuild = schema.object({
    built: schema.record(schema.string(), Digest),
    scenario: schema.record(schema.string(), Digest),
    layer: schema.string(),
});
/** A distribution's built images, scenario images and layer directory. */
type DistributionBuild = schema.Infer<typeof DistributionBuild>;

/** The platform packages a test distribution ships, built from the workspace as releases are. */
export const PLATFORM_PACKAGES = [
    "@destack/vault",
    "@destack/message",
    "@destack/notification",
    "@destack/connection",
    "@destack/observability",
    "@destack/forge",
    "@destack/template-blank",
    "@destack/universe",
] as const;

/** The package the test computers run, its release shipped by a distribution. */
export const RUNTIME_PACKAGE = "@destack/machine";

/** The program people's computers run, shipped by a distribution beside the runtime. */
export const DESKTOP_PACKAGE = "@destack/desktop";

/** The fixture Home every space installs, with the services it depends on. */
export const START_FIXTURE = "start";

/** How long a machine's directory may take to list a new organization: 30 s, a few syncs. */
const DIRECTORY_MILLISECONDS = 30_000;

/** The commit a test publish releases at, the all-zero SHA-1. */
const TEST_COMMIT = "0".repeat(40);

/** How long a region home may take to serve its forge: 30 s for a fresh home's deploy. */
const FORGE_MILLISECONDS = 30_000;

/** The most bytes `TestDistribution.warm` keeps in the shared build store: 2 GiB (~2.5 commits). */
const WARM_MAX_BYTES = 2 * 1024 * 1024 * 1024;

/** The most scenario image child processes `TestDistribution.warm` runs at once. */
const WARM_CONCURRENCY = 4;

/** The publisher of a scope's packages: a person managing or publishing for its account. */
export type TestPublisher = Pick<Machine, "fetch">;

/** What a test computer ships: the platform, the fixture Home and other builds. */
export class TestDistribution implements ReleaseRegistry, AsyncDisposable {
    /** The packages every space installs at its creation: the fixture Home it ships. */
    readonly installations: Installations;
    /** The root builds of the bundled releases: the platform's, the Home's and the given ones. */
    readonly builds: readonly BuildReader[];
    /** The manifest of the releases the distribution ships, each with its role. */
    readonly manifest: DistributionManifest;
    /** The platform the manifest has the images of, the host's. */
    readonly platform: DistributionPlatform;
    /** The builds with what they run, shipped in place. */
    readonly layer: BuildLayer;
    /** The dependency trees the run's computers and worlds share. */
    readonly trees: string;
    /** The migrated SQLite templates by migration stamp, reused across the run's computers. */
    readonly templates = new Map<string, Promise<Uint8Array>>();
    /** Imported root modules by image and specifier, reused across the run's computers. */
    readonly modules = new Map<string, Promise<unknown>>();
    /** The run's build store the server builds read from, open until the distribution closes. */
    readonly #store: LocalBuildStore;

    /** The layers this process writes or wrote, by their releases, each written once. */
    static readonly #distributed = new Map<string, Promise<string>>();

    /** Take the installations, builds, bundled releases, their platform, layer and store. */
    private constructor(
        installations: Installations,
        builds: readonly BuildReader[],
        manifest: DistributionManifest,
        platform: DistributionPlatform,
        layer: BuildLayer,
        trees: string,
        store: LocalBuildStore,
    ) {
        // set the installations, the builds, the bundled releases, their layer and their store
        this.installations = installations;
        this.builds = builds;
        this.manifest = manifest;
        this.platform = platform;
        this.layer = layer;
        this.trees = trees;
        this.#store = store;
    }

    /** Set up a test run: build the distribution's images and layer, then the run's images. */
    static setup(
        module: URL,
        options: {
            /** The package's own fixtures, by name and directory. */
            readonly fixtures?: Readonly<Record<string, string>>;
            /** Build an image the tests restore, outside any test's timeout. */
            readonly images?: readonly ((run: TestRun) => Promise<unknown>)[];
            /** The machine scenarios whose images the tests start from, built before they run. */
            readonly scenarios?: readonly Scenario[];
        } = {},
    ): (project: TestProject) => Promise<() => Promise<void>> {
        const { fixtures = {}, images = [], scenarios = [] } = options;

        return async (project) => {
            // build the images and the layer
            const host = testHost();
            const { log } = TelemetryScope.of(import.meta.destack.package, host.telemetry);
            const { built, scenario, layer } = await TestDistribution.#build(fixtures);

            // hand them to the tests and to the worlds
            project.provide("built", built);
            project.provide("layer", layer);
            project.provide("scenarios", scenario);
            const variables = {
                [BUILDS_VARIABLE]: canonicalize(built),
                [LAYER_VARIABLE]: layer,
                [SCENARIOS_VARIABLE]: canonicalize(scenario),
            };

            // log the images
            for (const [name, image] of Object.entries(built)) {
                log.debug("destack.test.image.opened", {
                    "destack.package.name": name,
                    "destack.image": image,
                });
            }
            log.info("destack.test.builds.opened", {
                "destack.test.builds": await Digest.json(built, host.crypto),
            });

            // set the run up with its images, skipping image callbacks in scenario warm children
            const { warmScenario, warmScript } = project.getProvidedContext();
            const release = await TestDistribution.#phase("run", () =>
                TestRun.setup(module, {
                    variables,
                    images: warmScenario === undefined ? images : [],
                })(project),
            );

            // move the computers' state directories into one trash, removed with the run
            const { files } = host;
            const trash = await files.makeTemporaryDirectory("destack-machine-trash-");
            project.provide("trash", trash);

            // build the scenarios' images outside the tests' timeouts, except for an override's files
            const restored = (await TestRun.isOverride(project))
                ? []
                : warmScenario !== undefined
                  ? scenarios.filter((each) => each.name === warmScenario)
                  : await TestDistribution.#selectScenarios(project, scenarios, host);
            await TestDistribution.#phase("scenarios", async () => {
                // fan out independent scenario waves across child processes during warm runs
                if (warmScript !== undefined && restored.length > 1) {
                    await TestDistribution.#warmWaves(
                        restored,
                        warmScript,
                        project.config.root,
                        host,
                    );
                }
                // otherwise build the scenarios one at a time, root first, since a step limit counts the whole process
                else {
                    for (const each of restored) {
                        await Driver.image(each, TestWorld);
                    }
                }
            });

            return async () => {
                await release();
                await files.remove(trash, { recursive: true, force: true });
            };
        };
    }

    /** Select scenarios referenced by explicitly filtered test files. */
    static async #selectScenarios(
        project: TestProject,
        scenarios: readonly Scenario[],
        host: Environment<"files" | "process">,
    ): Promise<readonly Scenario[]> {
        // prebuild every scenario when no specific test files were filtered
        if (scenarios.length <= 1) {
            return scenarios;
        }
        const filters = host.process.arguments.filter((argument) =>
            /\.(test|scenario)\.[cm]?[jt]sx?$/u.test(argument),
        );
        if (filters.length === 0) {
            return scenarios;
        }

        // read the filtered files and select the root scenario plus any scenario a file mentions
        const { testFiles } = await project.globTestFiles(filters);
        if (testFiles.length === 0) {
            return scenarios;
        }
        const sources = await Promise.all(testFiles.map((file) => host.files.readTextFile(file)));
        const combined = sources.join("\n");

        return scenarios.filter((each, index) => index === 0 || combined.includes(each.name));
    }

    /** Build scenario images wave by wave across parallel child processes. */
    static async #warmWaves(
        scenarios: readonly Scenario[],
        script: string,
        workingDirectory: string,
        host: Environment<"process">,
    ): Promise<void> {
        // group scenarios into topological waves by their parent scenario
        const all = new Set(scenarios);
        const built = new Set<Scenario>();
        let remaining = [...scenarios];
        while (remaining.length > 0) {
            const ready = remaining.filter(
                (each) => each.from === undefined || built.has(each.from) || !all.has(each.from),
            );
            const wave = ready.length > 0 ? ready : remaining;
            // build a single-scenario wave in process without spawning a child
            if (wave.length === 1) {
                const [only] = wave;
                if (only !== undefined) {
                    await Driver.image(only, TestWorld);
                }
            }
            // otherwise spawn bounded child processes so each scenario keeps its own CPU budget
            else {
                let next = 0;
                const worker = async () => {
                    while (next < wave.length) {
                        const scenario = wave[next++];
                        if (scenario === undefined) {
                            break;
                        }
                        const result = await host.process.run(
                            [
                                host.process.executable,
                                "--conditions=development",
                                "--preload",
                                "@destack/package/bun/preload",
                                script,
                                "--scenario",
                                scenario.name,
                                "--no-collect",
                            ],
                            { workingDirectory },
                        );
                        if (result.code !== 0) {
                            const detail = new TextDecoder().decode(result.stderr).trim();
                            throw new Error(
                                `warming scenario '${scenario.name}' failed with code '${String(result.code)}': ${detail}`,
                            );
                        }
                    }
                };
                const count = Math.min(WARM_CONCURRENCY, wave.length);
                await Promise.all(Array.from({ length: count }, () => worker()));
            }
            for (const each of wave) {
                built.add(each);
            }
            remaining = remaining.filter((each) => !built.has(each));
        }
    }

    /** Warm the build store, layer, and test images once before CI shards fan out. */
    static async warm(
        setup?: (project: TestProject) => Promise<() => Promise<void>>,
        packageRoot?: string,
    ): Promise<void> {
        // parse optional warm flags for phased parallel warming in CI
        const host = testHost();
        const flags = host.process.arguments;
        const isBase = flags.includes("--base");
        const isCollectOnly = flags.includes("--collect");
        const isCollecting = !flags.includes("--no-collect");
        const scenarioIndex = flags.indexOf("--scenario");
        const warmScenario = scenarioIndex >= 0 ? flags[scenarioIndex + 1] : undefined;
        const warmScript = warmScenario === undefined ? host.process.script : undefined;

        // warm only the base distribution build when asked
        if (isBase) {
            await TestDistribution.#build({});

            return;
        }

        // warm the full setup or only the distribution's package builds and layer
        if (!isCollectOnly && setup !== undefined) {
            const root = packageRoot ?? fileURLToPath(new URL("../../../", import.meta.url));
            const provided: Record<string, unknown> = {
                targets: { database: "sqlite" },
                tier: "scenario",
                ...(warmScenario === undefined ? {} : { warmScenario }),
                ...(warmScript === undefined ? {} : { warmScript }),
            };
            const project = {
                config: { root },
                provide: (key: string, value: unknown) => {
                    provided[key] = value;
                },
                getProvidedContext: () => provided,
            };
            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- warm project satisfies TestDistribution.setup's context reads
            const release = await setup(project as unknown as TestProject);
            await release();
        }
        // otherwise warm only the distribution's package builds and layer
        else if (!isCollectOnly) {
            await TestDistribution.#build({});
        }

        // retain the current commit's warmed images, then evict stale commits' builds
        if (isCollecting && (await TestDistribution.#retainWarm(host))) {
            await LocalBuildStore.collect(await LocalBuildStore.userRoot(host), host, {
                maxBytes: WARM_MAX_BYTES,
                isForced: true,
            });
        }
    }

    /** Retain every image in the current commit's warmed distributions and drop stale records. */
    static async #retainWarm(host: Environment<"files" | "process" | "host">): Promise<boolean> {
        // skip when no commit is warmed or no distribution records were written
        const commit = host.process.variables[DISTRIBUTION_COMMIT_VARIABLE];
        if (commit === undefined || commit === "") {
            return false;
        }
        const directory = join(await host.files.cacheDirectory(), "distribution");
        if (!(await host.files.exists(directory))) {
            return false;
        }

        // keep only this commit's distribution records and collect every image digest they name
        const prefix = `${commit}-`;
        const retained = new Set<Digest>();
        for (const entry of await host.files.readDirectory(directory)) {
            const path = join(directory, entry.name);
            if (!entry.name.startsWith(prefix)) {
                await host.files.remove(path, { force: true });
                continue;
            }
            const parsed = DistributionBuild.parse(JSON.parse(await host.files.readTextFile(path)));
            for (const image of Object.values(parsed.built)) {
                retained.add(image);
            }
            for (const image of Object.values(parsed.scenario)) {
                retained.add(image);
            }
        }

        // retain those images under one root so collection keeps the current commit
        await using store = await testStore(host);
        await store.retain(WARM_ROOT, retained);

        return true;
    }

    /** Open the run's images of the platform and the fixture Home, and the builds a test adds. */
    static async open(
        host: Environment<"files" | "process" | "host">,
        variables: Readonly<Record<string, string>> = {},
    ): Promise<TestDistribution> {
        // measure the build on the host
        const scope = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);

        return await scope.span(
            "destack.test.distribution.build",
            {},
            async () => {
                // read the run's images in its store
                await using opened = new AsyncDisposableStack();
                const store = opened.use(await testStore(host));
                const built = TestDistribution.built(variables);
                const imageOf = (name: string) =>
                    present(built[name], `the run's image of ${name}`);
                const read = async (name: string) => store.root(imageOf(name));

                // install the fixture Home the distribution ships in every space
                const start = BuildManifest.package((await read(START_FIXTURE)).manifest);
                const installations: Installations = [
                    {
                        name: HOME_INSTALLATION,
                        packageId: start.id,
                        source: { kind: "distribution" },
                    },
                ];

                // ship the computers' own release, the platform's packages and the fixture Home
                const bundled = await TestDistribution.bundled(store, built, []);
                const target = DistributionPlatform.of(host.host);
                const releases = await Promise.all(
                    bundled.map(async (image) => {
                        const root = await store.get((await store.image(image)).root);

                        return {
                            package: BuildManifest.package(root),
                            role: root.role,
                            images: { [target]: image },
                        };
                    }),
                );
                const layer = await TestDistribution.shipped(variables, store.environment);

                // read the root of every bundled release
                const builds = await Promise.all(bundled.map((image) => store.root(image)));

                // hand the store to the distribution
                opened.move();

                return new TestDistribution(
                    installations,
                    builds,
                    { releases, isLayered: true },
                    target,
                    layer,
                    await TestDistribution.trees(),
                    store,
                );
            },
            { level: "info" },
        );
    }

    /** Make this distribution with a newer release of one package no other release builds over. */
    async with(packageId: PackageId, version: string): Promise<TestDistribution> {
        // refuse a package another release builds over
        const { platform } = this;
        const imageOf = (release: DistributionManifest["releases"][number]) =>
            present(release.images[platform], `the image of ${release.package.name}`);
        const target = this.manifest.releases.find(
            (release) => "id" in release.package && release.package.id === packageId,
        );
        const current = present(target, `the release of ${packageId}`);
        const { root } = await this.#store.image(imageOf(current));
        for (const release of this.manifest.releases.filter((each) => each !== current)) {
            const { builds } = await this.#store.image(imageOf(release));
            if (root in builds) {
                throw new TypeError(
                    `package '${current.package.name}' is invalid: '${release.package.name}' builds over the package`,
                );
            }
        }

        // make the package's release at the version, with every other release unchanged
        const releases = await Promise.all(
            this.manifest.releases.map(async (release) => {
                // keep another package's release as it is
                if (!("id" in release.package) || release.package.id !== packageId) {
                    return release;
                }

                // make this one's image again at the version
                const versioned = await TestDistribution.release(
                    this.#store,
                    imageOf(release),
                    version,
                );

                return {
                    ...release,
                    package: { ...release.package, version },
                    images: { [platform]: versioned },
                };
            }),
        );

        return await this.#releasing(releases);
    }

    /** Make this distribution ship one more image as its package's release. */
    async shipping(image: Digest): Promise<TestDistribution> {
        // add the image's release to the others
        const root = await this.#store.get((await this.#store.image(image)).root);
        const release = {
            package: BuildManifest.package(root),
            role: root.role,
            images: { [this.platform]: image },
        };

        return await this.#releasing([...this.manifest.releases, release]);
    }

    /** Make a distribution of these releases over this one's store, writing their layer. */
    async #releasing(releases: DistributionManifest["releases"]): Promise<TestDistribution> {
        // read the roots of their images and write their layer
        const { platform } = this;
        const images = releases.map((release) =>
            present(release.images[platform], `the image of ${release.package.name}`),
        );
        const builds = await Promise.all(images.map((image) => this.#store.root(image)));
        const layer = await TestDistribution.layer(images, this.#store);
        const manifest = { ...this.manifest, releases };

        return new TestDistribution(
            this.installations,
            builds,
            manifest,
            platform,
            layer,
            this.trees,
            this.#store,
        );
    }

    /** Read a cached distribution build for one commit and fixture map, if its layer exists. */
    static async #cachedBuild(
        commit: string,
        fixtures: Readonly<Record<string, string>>,
    ): Promise<{ readonly path: string; readonly build: DistributionBuild | undefined }> {
        // key the cached build by commit and sorted fixture entries
        const host = testHost();
        const entries = Object.entries(fixtures).toSorted(([one], [other]) =>
            one.localeCompare(other),
        );
        const key = await Digest.json({ commit, fixtures: entries }, host.crypto);
        const path = join(
            await host.files.cacheDirectory(),
            "distribution",
            `${commit}-${key}.json`,
        );
        if (await host.files.exists(path)) {
            const cached = DistributionBuild.parse(JSON.parse(await host.files.readTextFile(path)));
            if (await host.files.exists(cached.layer)) {
                return { path, build: cached };
            }
        }

        return { path, build: undefined };
    }

    /** Build the shipped packages and the fixtures, then write the layer. */
    static async #build(fixtures: Readonly<Record<string, string>>): Promise<DistributionBuild> {
        // reuse the cached distribution build when running on the warmed commit
        const host = testHost();
        const commit = host.process.variables[DISTRIBUTION_COMMIT_VARIABLE];
        const isCommit = commit !== undefined && commit !== "";
        const cached = isCommit ? await TestDistribution.#cachedBuild(commit, fixtures) : undefined;
        if (cached?.build !== undefined) {
            return cached.build;
        }
        const cachePath = cached?.path;

        // reuse the base distribution build when only extra package fixtures need compiling
        const extras = Object.entries(fixtures);
        const base =
            isCommit && extras.length > 0
                ? (await TestDistribution.#cachedBuild(commit, {})).build
                : undefined;

        // open the workspace over the run's store
        const { span } = TelemetryScope.of(import.meta.destack.package, host.telemetry);
        await using store = await testStore();
        await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
        const workspace = await Workspace.open(
            fileURLToPath(new URL("../../../", import.meta.url)),
            compilers,
        );

        // stamp every shipped build alike: a member several packages reach is one build
        const { version: release } = import.meta.destack.package;
        const start = await workspace.package(new TestFixture(START_FIXTURE).directory, "release");
        const bundled = Object.fromEntries(
            [RUNTIME_PACKAGE, DESKTOP_PACKAGE, ...PLATFORM_PACKAGES, start.root.name].map(
                (name) => [name, release] as const,
            ),
        );
        const compile = (name: string, directory: string, version: Version) =>
            span("destack.test.setup.package", { "destack.package.name": name }, () =>
                TestDistribution.compile(workspace, directory, version, bundled),
            );

        // compile only the extra fixtures when the base distribution and layer are already cached
        if (base !== undefined) {
            const scenario: Record<string, Digest> = { ...base.scenario };
            await TestDistribution.#phase("build", () =>
                Promise.all(
                    extras.map(async ([name, directory]) => {
                        scenario[name] = (await compile(name, directory, FIXTURE_RELEASE)).image;
                    }),
                ),
            );
            const result: DistributionBuild = {
                built: base.built,
                scenario,
                layer: base.layer,
            };
            if (cachePath !== undefined) {
                await host.files.mkdir(join(cachePath, ".."), { recursive: true });
                await host.files.writeTextFile(cachePath, JSON.stringify(result));
            }

            return result;
        }

        // list the packages the distribution ships, at this version with their members
        const shipped = [
            [RUNTIME_PACKAGE, fileURLToPath(new URL("../../../", import.meta.url))],
            [DESKTOP_PACKAGE, fileURLToPath(new URL("../../../../desktop/", import.meta.url))],
            ...PLATFORM_PACKAGES.map(
                (name) =>
                    [
                        name,
                        fileURLToPath(new URL(`../../../node_modules/${name}/`, import.meta.url)),
                    ] as const,
            ),
            [START_FIXTURE, new TestFixture(START_FIXTURE).directory],
        ] as const;

        // list the fixtures worlds and scenarios install, at the fixture release
        const worlds = WORLD_FIXTURES.map(
            (name) => [name, new TestFixture(name).directory] as const,
        );
        const scenarios = [
            ...SCENARIO_FIXTURES.map((name) => [name, new TestFixture(name).directory] as const),
            ...extras,
        ];

        // build an image of each package at once
        const built: Record<string, Digest> = {};
        const scenario: Record<string, Digest> = {};
        await TestDistribution.#phase("build", () =>
            Promise.all([
                ...shipped.map(async ([name, directory]) => {
                    // keep the image and its members', refusing two images of one member
                    const { image, members } = await compile(name, directory, release);
                    built[name] = image;
                    for (const [member, memberImage] of members) {
                        const recorded = built[member];
                        if (recorded !== undefined && recorded !== memberImage) {
                            throw new TypeError(
                                `member '${member}' is invalid: has images '${recorded}' and '${memberImage}'`,
                            );
                        }
                        built[member] = memberImage;
                    }
                }),
                ...worlds.map(async ([name, directory]) => {
                    built[name] = (await compile(name, directory, FIXTURE_RELEASE)).image;
                }),
                ...scenarios.map(async ([name, directory]) => {
                    scenario[name] = (await compile(name, directory, FIXTURE_RELEASE)).image;
                }),
            ]),
        );

        // make an image of the next release that fixture updates install
        built[NEXT_RELEASE.name] = await TestDistribution.#phase("release", () =>
            TestDistribution.release(
                store,
                present(built[NEXT_RELEASE.fixture], `the run's image of ${NEXT_RELEASE.fixture}`),
                NEXT_RELEASE.version,
            ),
        );

        // write the layer every computer ships
        const layer = await TestDistribution.#phase("layer", async () =>
            TestDistribution.write(await TestDistribution.bundled(store, built, []), store),
        );

        // record the distribution build for sibling CI shards running on the same commit
        const result: DistributionBuild = { built, scenario, layer };
        if (cachePath !== undefined) {
            await host.files.mkdir(join(cachePath, ".."), { recursive: true });
            await host.files.writeTextFile(cachePath, JSON.stringify(result));
        }

        return result;
    }

    /** Measure one phase of a run's setup as an info span. */
    static #phase<Result>(name: string, work: () => Promise<Result>): Promise<Result> {
        const { span } = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);

        return span(`destack.test.setup.${name}`, {}, work, { level: "info" });
    }

    /** Make another image of a build at another version, with the builds it runs with. */
    static async release(store: LocalBuildStore, image: Digest, version: string): Promise<Digest> {
        // stamp the root build's manifest with the version, keeping its files
        const previous = await store.image(image);
        const root = await store.contents(previous.root);
        const reader = root.rewrite(
            (manifest) => ({
                ...manifest,
                package: { ...BuildManifest.package(manifest), version },
            }),
            store.lists,
        );
        const released = await TestDistribution.#putIndexed(store, reader);

        // make an image of it in the root's place
        return await store.putImage(BuildImage.reroot(previous, released));
    }

    /** Open a fixture package's build in the run's store for a lifetime, the test's by default. */
    static async fixture(
        fixture: string,
        environment?: Environment<"files" | "process" | "host">,
        defer: (cleanup: () => Promise<void>) => void = onTestFinished,
    ): Promise<BuildReader> {
        // open the store for
        const image = TestDistribution.imageOf(fixture);
        const store = await testStore(environment);
        defer(() => store[Symbol.asyncDispose]());

        return await store.root(image);
    }

    /** Read the digests of the run's images by name: the platform and the fixtures. */
    static built(
        variables: Readonly<Record<string, string>> = {},
    ): Readonly<Record<string, Digest>> {
        const written = variables[BUILDS_VARIABLE] ?? testHost().process.variables[BUILDS_VARIABLE];
        const built: unknown =
            written === undefined ? (inject("built") ?? {}) : JSON.parse(written);

        return schema.record(schema.string(), Digest).parse(built);
    }

    /** Open the layer every computer ships, written by the run's setup. */
    static async shipped(
        variables: Readonly<Record<string, string>>,
        environment: Environment<"files" | "host">,
    ): Promise<BuildLayer> {
        const written = variables[LAYER_VARIABLE] ?? testHost().process.variables[LAYER_VARIABLE];
        const directory = present(written ?? inject("layer"), "the run's layer");

        return await BuildLayer.open(directory, environment);
    }

    /** Read the dependency trees the run's computers and worlds share, beside the run's images. */
    static async trees(): Promise<string> {
        // make them once at their real path, for builds to link into
        const { files } = testHost();
        const trees = join((await testImageStore()).directory, TREES_DIRECTORY);
        await files.mkdir(trees, { recursive: true });

        return await files.realPath(trees);
    }

    /** Read the images of the packages only scenarios install, absent from distributions. */
    static scenarios(
        variables: Readonly<Record<string, string>> = {},
    ): Readonly<Record<string, Digest>> {
        const written = variables[SCENARIOS_VARIABLE];
        const scenarios: unknown =
            written === undefined ? (inject("scenarios") ?? {}) : JSON.parse(written);

        return schema.record(schema.string(), Digest).parse(scenarios);
    }

    /** Read the run's image of a fixture package. */
    static imageOf(fixture: string): Digest {
        return present(
            TestDistribution.built()[fixture] ?? TestDistribution.scenarios()[fixture],
            `the run's image of ${fixture}`,
        );
    }

    /** Put a build with its fixture graph attached once. */
    static async #putIndexed(store: LocalBuildStore, reader: BuildReader): Promise<Digest> {
        const digest = await store.put(reader);
        if (!(await store.isIndexed(digest))) {
            await store.attachGraph(digest, await fixtureGraph(reader));
        }

        return digest;
    }

    /** Store a build in an image with the builds it runs with, answering the image's digest. */
    async image(build: BuildReader, builds: readonly BuildReader[] = []): Promise<Digest> {
        // store each build by its package
        const digests: Record<string, Digest> = {};
        for (const each of builds) {
            digests[each.manifest.package.name] = await TestDistribution.#putIndexed(
                this.#store,
                each,
            );
        }
        const root = await TestDistribution.#putIndexed(this.#store, build);

        // make an image of them hoisted
        const image = await BuildImage.hoisted(root, digests, (digest) => this.#store.get(digest));

        return await this.#store.putImage(image);
    }

    /** Install the forge in a home as a person once, until served. */
    static async forge(
        home: Identifier<"space">,
        person: TestPublisher,
        machine: Machine,
    ): Promise<void> {
        // find the forge in the home as the person
        const { directory, environment } = machine;
        const endpoint = await directory.locate(home, environment.clock.now());
        const stacks = ObjectCollection.http(
            installationPackage,
            {
                url: `${SpaceMount.url(endpoint.url, home)}${PackageMount.path(installationPackage.id)}`,
                fetch: person.fetch(installationPackage.id, { partition: home }),
            },
            environment,
        );
        const [installed] = await stacks.installation.findMany({
            scope: home,
            where: { name: FORGE_INSTALLATION },
        });

        // install the machine's release when missing
        if (installed === undefined) {
            await stacks.installation.create({
                scope: home,
                packageId: forgePackage.id,
                name: FORGE_INSTALLATION,
                source: { kind: "distribution" },
                trust: "untrusted",
            });
        }

        // wait until the home serves its forge
        const space = await machine.space(home);
        await space.waitServed(FORGE_INSTALLATION, environment.clock.timeout(FORGE_MILLISECONDS));
    }

    /** Publish an image in the run's store into its root package's forge as its publisher. */
    async publish(image: Digest, publisher: TestPublisher, machine: Machine): Promise<Digest> {
        // read the image's root build
        const { directory, environment } = machine;
        const build = await this.#store.root(image);

        // wait until the machine's replica of the directory has the account of the package's scope
        const { name } = BuildManifest.package(build.manifest);
        const parsed = PackageName.split(name);
        const isListed = async () => (await directory.account(parsed.handle)) !== undefined;
        const listing = environment.clock.timeout(DIRECTORY_MILLISECONDS);
        await machine.database.log.waitUntil(isListed, listing);

        // find the account and the home of its region
        const accountId = present(await directory.account(parsed.handle), `@${parsed.handle}`);
        const located = Account.home(accountId);
        const home = schema.identifier("space").parse(located);

        // install the forge in the home as the publisher
        const endpoint = await directory.locate(home, environment.clock.now());
        await TestDistribution.forge(home, publisher, machine);

        // call the forge below its installation in the home as the publisher, bound to the home
        const fetch = publisher.fetch(registryPackage.id, { partition: home });
        const origin = InstallationMount.url(endpoint.url, home, FORGE_INSTALLATION);
        const url = `${origin}${PackageMount.path(registryPackage.id)}`;

        // link the app's bundles
        await new BuildLinker(this.#store, "release").app(image, machine.builds);

        // push and publish it
        const builds = `${url}${registryPackage.mounts.builds.path}/${parsed.handle}/`;
        await new RemoteBuildStore(builds, fetch).push(this.#store, [image]);
        await ObjectCollection.http(registryPackage, { url, fetch }, environment).package.publish({
            spaceId: home,
            account: account.reference(Scope.universe.id, account.identifier(accountId)),
            images: [image],
            commit: TEST_COMMIT,
        });

        return image;
    }

    /** List the run's images a distribution ships: the platform, the Home, builtins and more. */
    static async bundled(
        store: Pick<LocalBuildStore, "get" | "image">,
        built: Readonly<Record<string, Digest>>,
        given: readonly Digest[],
    ): Promise<Digest[]> {
        // take the named packages' images and the given ones
        const imageOf = (name: string) => present(built[name], `the run's image of ${name}`);
        const named = [RUNTIME_PACKAGE, ...PLATFORM_PACKAGES, DESKTOP_PACKAGE, START_FIXTURE];
        const images = [...named.map((name) => imageOf(name)), ...given];

        // ship every builtin's and library's image too
        for (const image of Object.values(built)) {
            const root = await store.get((await store.image(image)).root);
            if (PackageRole.isEngine(root.role)) {
                images.push(image);
            }
        }

        return [...new Set(images)];
    }

    /** Write a layer of release images once per process as a distribution does, and open it. */
    static async layer(releases: readonly Digest[], store: LocalBuildStore): Promise<BuildLayer> {
        // write it once per process on the host's store, one long operation of the world whether written before or not
        const key = JSON.stringify(releases);
        const writing =
            TestDistribution.#distributed.get(key) ??
            (async () => {
                await using host = await testStore();

                return await TestDistribution.write(releases, host);
            })();
        TestDistribution.#distributed.set(key, writing);

        // wait in a span of the world's trace
        const { span } = TelemetryScope.of(
            import.meta.destack.package,
            store.environment.telemetry,
        );
        const directory = await span("destack.test.distribution.write", {}, () =>
            store.environment.scheduler.run(() => writing, { isLong: true }),
        );

        return await BuildLayer.open(directory, store.environment);
    }

    /** Cache the layer of releases and bundles in the store. */
    static async write(releases: readonly Digest[], store: LocalBuildStore): Promise<string> {
        // time each step on the host
        const { span } = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);
        const step = <Result>(name: string, work: () => Promise<Result>) =>
            span(`destack.test.distribution.${name}`, {}, work, { level: "info" });

        // bundle the platform, then each app, for every runtime as a release
        const bundles = await step("link", async () =>
            (await new BuildLinker(store, "release").layer(releases, BUNDLE_RUNTIMES)).map(
                (bundle) => bundle.digest,
            ),
        );

        return await step("layer", () => store.cacheLayer(releases, bundles));
    }

    /** The releases the distribution ships. */
    get distribution(): readonly PackageRelease[] {
        return DistributionManifest.releases(this.manifest, this.platform);
    }

    /** Open a bundled release of a package by its version, refusing one the distribution lacks. */
    async open(packageId: PackageId, release: string): Promise<BuildReader> {
        const bundled = this.builds.find(({ manifest }) => {
            const built = manifest.package;

            return "id" in built && built.id === packageId && built.version === release;
        });
        if (bundled === undefined) {
            throw MachineError.of(
                "PACKAGE_NOT_FOUND",
                `release '${release}' of this package on the test computer not found`,
            );
        }

        return bundled;
    }

    /** Build an image of every member of a package at a version. */
    static async compile(
        workspace: Workspace,
        directory: string,
        version: Version,
        bundled: Readonly<Record<string, Version>>,
    ): Promise<{ readonly image: Digest; readonly members: ReadonlyMap<string, Digest> }> {
        // build an image of each member at its version
        const opened = await workspace.package(directory, "release");
        const versions = { ...bundled, [opened.root.name]: version };
        const imaged = await opened.images({ versions }, "root");
        const members = new Map([...imaged].map(([name, { image }]) => [name, image] as const));

        return { image: found(members, opened.root.name), members };
    }

    /** Close the run's build store. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#store[Symbol.asyncDispose]();
    }
}
