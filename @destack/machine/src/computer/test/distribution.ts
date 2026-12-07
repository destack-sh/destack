import { TelemetryScope } from "@destack/telemetry";
import type {} from "@destack/package/import-meta";
import { fixtureGraph } from "@destack/build/test";
import { Account, account } from "@destack/account/object";
import type { Environment } from "@destack/environment";
import { fileURLToPath } from "node:url";
import type { Home } from "@destack/account/object";
import type { ReleaseRegistry } from "@destack/universe";
import { Linker, type LocalBuildStore, Workspace } from "@destack/build";
import { Bundle } from "@destack/build/bundle";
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
} from "@destack/package";
import { BuildReader, BuildImage, BuildManifest } from "@destack/package/manifest";
import { NpmTarball } from "@destack/registry/npm";
import registryPackage from "@destack/registry/package";
import { Digest, found, type Identifier, present, schema, Version } from "@destack/schema";
import { inject, onTestFinished } from "@destack/test";
import { testHost } from "@destack/test/host";
import { COMPUTER_RUNTIMES } from "../computer.ts";
import type { Machine } from "../../machine/index.ts";
import { MachineError } from "../../error/index.ts";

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
        /** The dependency trees the run's computers share, absent without a setup. */
        trees?: string;
    }
}

/** The variable the run's setup writes templates with: its images' digests by name. */
export const BUILDS_VARIABLE = "DESTACK_MACHINE_BUILDS";

/** The run variable with the directory of the layer every computer ships. */
export const LAYER_VARIABLE = "DESTACK_MACHINE_LAYER";

/** The run variable with the images of the packages only scenarios install, by name. */
export const SCENARIOS_VARIABLE = "DESTACK_MACHINE_SCENARIOS";

/** The platform packages a test distribution ships, built from the workspace as releases are. */
export const PLATFORM_PACKAGES = [
    "@destack/vault",
    "@destack/message",
    "@destack/notification",
    "@destack/connection",
    "@destack/social",
    "@destack/observability",
    "@destack/forge",
    "@destack/template-blank",
    "@destack/universe",
] as const;

/** The package the test computers run, whose release a distribution ships as their own. */
export const RUNTIME_PACKAGE = "@destack/machine";

/** The program people's computers run, which a distribution ships beside the runtime. */
export const DESKTOP_PACKAGE = "@destack/desktop";

/** The fixture Home every space installs, which installs the services it depends on. */
export const START_FIXTURE = "start";

/** How long a machine's directory may take to list a new organization: 30 s, a few syncs. */
const DIRECTORY_MILLISECONDS = 30_000;

/** The commit a test publish releases at, the all-zero SHA-1. */
const TEST_COMMIT = "0".repeat(40);

/** How long a region home may take to serve its forge: 30 s, as a fresh home deploys it. */
const FORGE_MILLISECONDS = 30_000;

/** The publisher of a scope's packages: a person managing or publishing for its account. */
export type TestPublisher = Pick<Machine, "fetch">;

/** What a test computer ships: the platform, the fixture Home and other builds. */
export class TestDistribution implements ReleaseRegistry, AsyncDisposable {
    /** The app every space installs at its creation: the fixture Home the distribution ships. */
    readonly home: Home;
    /** The root builds of the bundled releases: the platform's, the Home's and the given ones. */
    readonly builds: readonly BuildReader[];
    /** The manifest of the releases the distribution ships, each with its role. */
    readonly manifest: DistributionManifest;
    /** The platform the manifest has the images of, the host's. */
    readonly platform: DistributionPlatform;
    /** The builds with what they run, as a machine ships them in place. */
    readonly layer: BuildLayer;
    /** The dependency trees the run's computers share, absent while the setup builds its worlds. */
    readonly trees: string | undefined;
    /** The run's build store the server builds read from, open until the distribution closes. */
    readonly #store: LocalBuildStore;

    /** The layers this process writes or wrote, by their releases, each written once. */
    static readonly #distributed = new Map<string, Promise<string>>();

    /** Take the Home, the builds, the bundled releases, their platform, layer and store. */
    private constructor(
        home: Home,
        builds: readonly BuildReader[],
        manifest: DistributionManifest,
        platform: DistributionPlatform,
        layer: BuildLayer,
        trees: string | undefined,
        store: LocalBuildStore,
    ) {
        // set the Home, the builds, the bundled releases, their layer and their store
        this.home = home;
        this.builds = builds;
        this.manifest = manifest;
        this.platform = platform;
        this.layer = layer;
        this.trees = trees;
        this.#store = store;
    }

    /** Ship the run's images of the platform and the fixture Home, and the builds a test adds. */
    static async build(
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
                const home = { packageId: start.id, source: { kind: "distribution" as const } };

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
                    home,
                    builds,
                    { releases, isLayered: true },
                    target,
                    layer,
                    TestDistribution.trees(variables),
                    store,
                );
            },
            { level: "info" },
        );
    }

    /** Make this distribution with a newer release of one package, without its current image. */
    async with(packageId: PackageId, version: string): Promise<TestDistribution> {
        // make the package's release at the version, keeping every other one
        const { platform } = this;
        const releases = await Promise.all(
            this.manifest.releases.map(async (release) => {
                // keep another package's release as it is
                const image = present(
                    release.images[platform],
                    `the image of ${release.package.name}`,
                );
                if (!("id" in release.package) || release.package.id !== packageId) {
                    return { release, image };
                }

                // make this one's image again at the version
                const versioned = await TestDistribution.release(this.#store, image, version);

                return {
                    release: {
                        ...release,
                        package: { ...release.package, version },
                        images: { [platform]: versioned },
                    },
                    image: versioned,
                };
            }),
        );

        // read the roots of its images and write their layer
        const images = releases.map((each) => each.image);
        const builds = await Promise.all(images.map((image) => this.#store.root(image)));
        const layer = await TestDistribution.layer(images, this.#store);
        const manifest = { ...this.manifest, releases: releases.map((each) => each.release) };

        return new TestDistribution(
            this.home,
            builds,
            manifest,
            platform,
            layer,
            this.trees,
            this.#store,
        );
    }

    /** Make another image of a build at another version, with the builds it runs with. */
    static async release(store: LocalBuildStore, image: Digest, version: string): Promise<Digest> {
        // stamp the root build's manifest with the version, keeping its files
        const previous = await store.image(image);
        const root = await store.contents(previous.root);
        const manifest = {
            ...root.manifest,
            package: { ...BuildManifest.package(root.manifest), version },
        };
        const reader = new BuildReader(
            manifest,
            root.stream,
            store.environment.crypto,
            store.lists,
        );
        const released = await TestDistribution.#putIndexed(store, reader);

        // make an image of it in the root's place with the root's links
        const { [previous.root]: links, ...builds } = previous.builds;
        const linked = present(links, `the links of build ${previous.root}`);

        return await store.putImage(BuildImage.of(released, { ...builds, [released]: linked }));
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

    /** Open the layer every computer ships, which the run's setup writes. */
    static async shipped(
        variables: Readonly<Record<string, string>>,
        environment: Environment<"files" | "host">,
    ): Promise<BuildLayer> {
        const written = variables[LAYER_VARIABLE] ?? testHost().process.variables[LAYER_VARIABLE];
        const directory = present(written ?? inject("layer"), "the run's layer");

        return await BuildLayer.open(directory, environment);
    }

    /** Read the dependency trees the run's computers share, none while the setup builds worlds. */
    static trees(variables: Readonly<Record<string, string>> = {}): string | undefined {
        return variables[BUILDS_VARIABLE] === undefined ? inject("trees") : undefined;
    }

    /** Read the images of the packages only scenarios install, which no distribution ships. */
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

    /** Put a build with its fixture graph attached once, as a builder images what it ships. */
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

    /** Install the forge in a home as a person once, as a first publish does, until served. */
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

        // install the forge in the home as the publisher, as a first publish does
        const endpoint = await directory.locate(home, environment.clock.now());
        await TestDistribution.forge(home, publisher, machine);

        // call the forge below its installation in the home as the publisher, bound to the home
        const fetch = publisher.fetch(registryPackage.id, { partition: home });
        const origin = InstallationMount.url(endpoint.url, home, FORGE_INSTALLATION);
        const url = `${origin}${PackageMount.path(registryPackage.id)}`;

        // link the app's bundle
        if (Bundle.isApp(build.manifest)) {
            const platform = await Bundle.platform(machine.builds);
            await new Linker(this.#store).link([image], [platform]);
        }

        // push and publish it
        const builds = `${url}${registryPackage.mounts.builds.path}/${parsed.handle}/`;
        await new RemoteBuildStore(builds, fetch).push(this.#store, [image]);
        await ObjectCollection.http(registryPackage, { url, fetch }, environment).package.publish({
            spaceId: home,
            account: account.reference(Scope.universe.id, account.identifier(accountId)),
            image,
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

        // ship every builtin's and library's image too, as a platform build does
        for (const image of Object.values(built)) {
            const root = await store.get((await store.image(image)).root);
            if (root.role !== "app") {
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
        const directory = await store.environment.scheduler.run(() => writing, { isLong: true });

        return await BuildLayer.open(directory, store.environment);
    }

    /** Write a linked layer of releases and bundles. */
    static async write(releases: readonly Digest[], store: LocalBuildStore): Promise<string> {
        // time each step on the host
        const { span } = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);
        const step = <Result>(name: string, work: () => Promise<Result>) =>
            span(`destack.test.distribution.${name}`, {}, work, { level: "info" });

        // split apps from the platform
        const apps: Digest[] = [];
        const builtins: Digest[] = [];
        for (const image of releases) {
            const root = await store.get((await store.image(image)).root);
            if (Bundle.isApp(root)) {
                apps.push(image);
            } else if (Bundle.isPlatform(root)) {
                builtins.push(image);
            }
        }

        // bundle the platform, then each app
        const bundles = await step("link", async () => {
            if (builtins.length === 0) {
                return [];
            }
            const linker = new Linker(store);
            const platform = await linker.link(builtins, []);
            const linked = [platform.digest];
            for (const app of apps) {
                linked.push((await linker.link([app], [platform])).digest);
            }

            return linked;
        });

        // pack each release's npm tarball
        await step("pack", async () => {
            for (const image of releases) {
                await NpmTarball.attach(store, image, store.environment);
            }
        });

        return await step("layer", () =>
            store.writeLinkedLayer(releases, bundles, COMPUTER_RUNTIMES),
        );
    }

    /** The releases the distribution ships, which a scope runs of a package it installs none of. */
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

    /** Build a platform package from the workspace, found through machine's dependency on it. */
    static platform(
        name: (typeof PLATFORM_PACKAGES)[number],
        workspace: Workspace,
        bundled: Readonly<Record<string, Version>>,
    ): ReturnType<typeof TestDistribution.compile> {
        const directory = fileURLToPath(new URL(`../../../node_modules/${name}/`, import.meta.url));

        return TestDistribution.compile(
            workspace,
            directory,
            import.meta.destack.package.version,
            bundled,
        );
    }

    /** Build the desktop from its workspace directory, as production's distribution ships it. */
    static desktop(
        workspace: Workspace,
        bundled: Readonly<Record<string, Version>>,
    ): ReturnType<typeof TestDistribution.compile> {
        const directory = fileURLToPath(new URL("../../../../desktop/", import.meta.url));

        return TestDistribution.compile(
            workspace,
            directory,
            import.meta.destack.package.version,
            bundled,
        );
    }

    /** Build the package the test computers run, as the distribution ships it. */
    static runtime(
        workspace: Workspace,
        bundled: Readonly<Record<string, Version>>,
    ): ReturnType<typeof TestDistribution.compile> {
        const directory = fileURLToPath(new URL("../../../", import.meta.url));

        return TestDistribution.compile(
            workspace,
            directory,
            import.meta.destack.package.version,
            bundled,
        );
    }

    /** Build an image of every member of a package at a version. */
    static async compile(
        workspace: Workspace,
        directory: string,
        version: Version,
        bundled: Readonly<Record<string, Version>>,
    ): Promise<{ readonly image: Digest; readonly members: ReadonlyMap<string, Digest> }> {
        // build an image of each member at its version
        const opened = await workspace.package(directory);
        const versions = { ...bundled, [opened.root.name]: version };
        const imaged = await opened.images({ versions });
        const members = new Map([...imaged].map(([name, { image }]) => [name, image] as const));

        return { image: found(members, opened.root.name), members };
    }

    /** Close the run's build store. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#store[Symbol.asyncDispose]();
    }
}
