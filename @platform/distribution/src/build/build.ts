import { TelemetryScope } from "@destack/telemetry";
import { join } from "node:path";
import { Account, account, PlacementEndpoint } from "@destack/account/object";
import type { Session } from "@destack/account/client";
import { AccountError } from "@destack/account/error";
import { LATEST_CHANNEL, Claim, PackageMount } from "@destack/object";
import {
    CompilerPool,
    LocalBuildStore,
    Workspace,
    type WorkspacePackage,
    type WorkspaceGraphMode,
    BuildBundle,
    type BuildBundleRuntime,
    BUNDLE_RUNTIMES,
    Linker,
} from "@destack/build";
import type { BundleMode } from "@destack/package/build";
import { BuildError } from "@destack/build/error";
import type { Environment } from "@destack/environment";
import {
    DISTRIBUTION_LAYER,
    DISTRIBUTION_MANIFEST,
    DistributionManifest,
    DistributionPlatform,
    PackageModule,
    PackageName,
    type PackageVersion,
} from "@destack/package";
import {
    BuildImage,
    type BuildReader,
    ImportMap,
    LAYER_INDEX,
    BuildManifest,
} from "@destack/package/manifest";
import { Runtime } from "@destack/package/runtime";
import { Digest, found, present, schema, Uuid, Version } from "@destack/schema";
import { RemoteBuildStore } from "@destack/build/store";
import { ObjectCollection } from "@destack/object/client";
import type { MethodInput } from "@destack/object";
import { packageObject, Release } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import { Toolchain } from "@destack/package/toolchain";
import accountPackage from "@destack/account/package";

/** The prefix of a layer written beside the asset layers before it moves under its digest. */
const ASSETS_STAGING = ".staging";

/** The checkout's store of first-party releases, which every universe and target shares. */
export const RELEASES_DIRECTORY = "target/releases";

/** How a build publishes its packages: their commit and visibility. */
export type PublishOptions = Pick<
    MethodInput<typeof packageObject, "publish">,
    "commit" | "visibility"
>;

/** The handles the platform publishes under: its organization's, then its publisher's. */
export const PLATFORM_HANDLES: readonly string[] = ["destack", "platform"];

/** What a package manifest says of its release: private, or exporting nothing, keeps it out. */
const ReleasedManifest = schema.looseObject({
    /** The package's name, whose handle decides whether the platform releases it. */
    name: schema.string(),
    /** Whether the package stays out of every registry. */
    private: schema.boolean().exactOptional(),
    /** What the package exports, absent for a tool that installs nothing. */
    exports: schema.unknown().exactOptional(),
});

/** A package's latest release on its forge: its version and image digest. */
export interface ReleasedPackage {
    /** The released version. */
    readonly version: string;
    /** The released image digest. */
    readonly image: Digest;
}

/**
 * How a platform build builds: the version every release takes, and its mode.
 *
 * A release may run on any machine, so it links every bundle runtime.
 * A development build runs only on its universe's machines, so it links their platform's targets.
 */
export type PlatformBuildOptions =
    | {
          /** The version every changed or new release takes. */
          readonly version: string;
          /** Build for release. */
          readonly mode: "release";
          /** The bundle runtimes to link, defaulting to every release runtime. */
          readonly runtimes?: readonly BuildBundleRuntime[];
          /** Each package's latest release, whose version unchanged packages reuse. */
          readonly released?: ReadonlyMap<string, ReleasedPackage>;
      }
    | {
          /** The version every release takes, dev for unreleased builds. */
          readonly version: string;
          /** Build in development, as a local universe runs the members. */
          readonly mode: "development";
          /** The platform of the machines running the build. */
          readonly platform: DistributionPlatform;
      };

/** The first-party releases a universe's homes run and its forge publishes. */
export class PlatformBuild implements AsyncDisposable {
    /** The store keeping every build and image, locked to this process until disposed. */
    readonly store: LocalBuildStore;
    /** The releases of the stacks' closure and the published packages, by package name. */
    readonly releases: ReadonlyMap<string, BuildReader>;
    /** The image of each release: its build and every build it runs with, by package name. */
    readonly images: ReadonlyMap<string, Digest>;
    /** The version every release takes. */
    readonly version: string;
    /** Whether the build is for release, or a development build at source versions. */
    readonly mode: BundleMode;
    /** The platform and app bundles of each runtime. */
    readonly bundles: readonly BuildBundle[];
    /** What closes the store, then collects it once a day. */
    readonly #opened: AsyncDisposableStack;

    /** Keep the releases, images and bundles, and what closes the store. */
    private constructor(
        opened: AsyncDisposableStack,
        store: LocalBuildStore,
        releases: ReadonlyMap<string, BuildReader>,
        images: ReadonlyMap<string, Digest>,
        version: string,
        mode: BundleMode,
        bundles: readonly BuildBundle[],
    ) {
        // keep the build's parts
        this.#opened = opened;
        this.store = store;
        this.releases = releases;
        this.images = images;
        this.version = version;
        this.mode = mode;
        this.bundles = bundles;
    }

    /** Build the stacks' closure and a checkout's published packages into its store. */
    static async build(
        root: string,
        host: Environment<"files" | "process" | "host">,
        options: PlatformBuildOptions,
    ): Promise<PlatformBuild> {
        // build in a span, which records the build once it succeeds
        return await TelemetryScope.of(import.meta.destack.package, host.telemetry).span(
            "platform.release.build",
            {},
            () => PlatformBuild.#build(root, host, options),
            { level: "info" },
        );
    }

    /** Build the stacks' closure and a checkout's published packages into its store, unrecorded. */
    static async #build(
        root: string,
        host: Environment<"files" | "process" | "host">,
        options: PlatformBuildOptions,
    ): Promise<PlatformBuild> {
        // open the store and the compilers, closing the store when a build fails, then collecting it
        await using opened = new AsyncDisposableStack();
        const directory = join(root, RELEASES_DIRECTORY);
        opened.defer(() => LocalBuildStore.collect(directory, host));
        const store = opened.use(await LocalBuildStore.open(directory, host));
        await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());

        // build the members in the mode asked
        const { version, mode } = options;

        // read the workspace once at the release's version, and the packages of the services, the desktop and the template
        const workspace = await Workspace.open(root, compilers, { version });
        const packages = await PlatformBuild.#packages(workspace, root, mode, host.files);

        // image each member, with every graph for a release, which publishes each, else the roots'
        const graph = mode === "release" ? "all" : "root";
        const released = options.mode === "release" ? options.released : undefined;
        const { releases, images } = await PlatformBuild.#image(store, packages, graph, released);

        // bundle the platform, then each app, for each runtime the build's machines run
        const runtimes =
            options.mode === "release"
                ? (options.runtimes ?? BUNDLE_RUNTIMES)
                : BuildBundle.runtimes(DistributionPlatform.targets(options.platform));
        const bundles = await new Linker(store).layer([...images.values()], runtimes);

        // hand the store to the build, which closes it
        const owned = opened.move();

        return new PlatformBuild(owned, store, releases, images, version, mode, bundles);
    }

    /** Build an image of each member of the packages, reusing released versions when unchanged. */
    static async #image(
        store: LocalBuildStore,
        packages: readonly WorkspacePackage[],
        graph: WorkspaceGraphMode,
        released?: ReadonlyMap<string, ReleasedPackage>,
        versions?: Readonly<Record<string, string>>,
    ): Promise<{ releases: Map<string, BuildReader>; images: Map<string, Digest> }> {
        // build them at once, then read each root build
        const releases = new Map<string, BuildReader>();
        const images = new Map<string, Digest>();
        const shared = versions === undefined ? {} : { versions };
        const imaged = await Promise.all(packages.map((each) => each.images(shared, graph)));
        for (const [name, { image }] of imaged.flatMap((made) => [...made])) {
            releases.set(name, await store.root(image));
            images.set(name, image);
        }

        // keep unchanged packages at their released versions, so only changed ones publish
        //  and the images it ships are the released ones
        if (released !== undefined && released.size > 0 && versions === undefined) {
            const kept = await PlatformBuild.#unchangedVersions(store, images, released);
            const { log } = TelemetryScope.of(
                import.meta.destack.package,
                store.environment.telemetry,
            );
            const count = Object.keys(kept).length;
            log.info("platform.release.kept", {
                "platform.package.count": images.size,
                "platform.release.count": count,
            });
            if (count > 0) {
                return PlatformBuild.#image(store, packages, graph, released, kept);
            }
        }
        // drop kept packages whose images differ from the released ones, as a dependency took the
        //  new version, until every kept image is its released one
        else if (released !== undefined && versions !== undefined) {
            const exact = Object.entries(versions).filter(
                ([name]) => images.get(name) === released.get(name)?.image,
            );
            if (exact.length < Object.keys(versions).length) {
                const kept = Object.fromEntries(exact);
                const { log } = TelemetryScope.of(
                    import.meta.destack.package,
                    store.environment.telemetry,
                );
                log.info("platform.release.changed", {
                    "destack.package.names": Object.keys(versions).filter(
                        (name) => !(name in kept),
                    ),
                });

                return PlatformBuild.#image(store, packages, graph, released, kept);
            }
        }

        // read each build across the images once
        const builds = new Set<Digest>();
        for (const image of new Set(images.values())) {
            for (const build of BuildImage.builds(await store.image(image))) {
                builds.add(build);
            }
        }

        // refuse two builds of a Destack package, as a machine loads one into its process
        const built = new Map<string, Digest>();
        for (const build of builds) {
            const manifest = await store.get(build);
            const known = BuildManifest.isPackage(manifest)
                ? built.get(manifest.package.name)
                : undefined;
            // refuse a second build of a package
            if (known !== undefined) {
                const message = `platform build is invalid: '${manifest.package.name}' has builds '${known}' and '${build}'`;
                throw BuildError.of("DEPENDENCY_INVALID", message);
            }
            // record the first
            else if (BuildManifest.isPackage(manifest)) {
                built.set(manifest.package.name, build);
            }
        }

        return { releases, images };
    }

    /** Read the packages a workspace releases in a mode: each open Destack member. */
    static async #packages(
        workspace: Workspace,
        root: string,
        mode: BundleMode,
        files: Environment<"files">["files"],
    ): Promise<WorkspacePackage[]> {
        // take every Destack member that is open and exports modules, a private one opting out
        const directories = Object.values(await workspace.members());
        const flags = await Promise.all(
            directories.map((directory) => PlatformBuild.isOpen(directory, files)),
        );
        const open = directories.filter((_, index) => flags[index] === true);

        return await Promise.all(open.map((directory) => workspace.package(directory, mode)));
    }

    /** Report whether a member is an open Destack package under the platform's handles. */
    static async isOpen(directory: string, files: Environment<"files">["files"]): Promise<boolean> {
        // take a Destack member that exports modules, a private one opting out
        const isDestack = await files.exists(join(directory, "destack.json"));
        const text = await files.readTextFile(join(directory, "package.json"));
        const released = ReleasedManifest.parse(JSON.parse(text));
        const isExported = released.private !== true && released.exports !== undefined;

        // take a package under a handle the platform publishes with, leaving out fixtures
        const parsed = PackageName.safeParse(released.name);
        const isPlatform =
            parsed.success && PLATFORM_HANDLES.includes(PackageName.split(parsed.data).handle);

        return isDestack && isExported && isPlatform;
    }

    /** Read every package a checkout releases, with no build. */
    static async releases(
        root: string,
        host: Environment<"files" | "process" | "host">,
    ): Promise<readonly PackageVersion[]> {
        // open the workspace over the release store, starting no compiler
        await using opened = new AsyncDisposableStack();
        const store = opened.use(await LocalBuildStore.open(join(root, RELEASES_DIRECTORY), host));
        await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
        const workspace = await Workspace.open(root, compilers, {});

        // take every member of the released packages' closures once
        const packages = await PlatformBuild.#packages(workspace, root, "release", host.files);
        const members = packages.flatMap((each) => each.members);

        return [
            ...new Map(members.map((member) => [member.name, member.packageJson.package])).values(),
        ];
    }

    /** Publish each image into its account's forge, answering whether it released any. */
    async publish(session: Session, options: PublishOptions): Promise<boolean> {
        // refuse a development build, whose source versions no forge releases
        if (this.mode !== "release") {
            throw new Error(
                "cannot publish a development build: its packages have source versions",
            );
        }

        // publish in a span, which records the releases once they succeed
        const { environment } = this.store;

        return await TelemetryScope.of(import.meta.destack.package, environment.telemetry).span(
            "platform.release.publish",
            {},
            async (span) => {
                // leave the forges as they are while every package's latest release holds its content
                if (await this.#isReleased(session)) {
                    span.setAttribute("platform.release.unchanged", true);

                    return false;
                }

                // publish each handle's images into its account's forge, after the handles they require
                let isPublished = false;
                for (const { handle, names } of PlatformBuild.#runs(this.releases)) {
                    // find the handle's images its forge has yet to release
                    const { registry, home, owner, url, fetch } = await PlatformBuild.#registry(
                        session,
                        handle,
                        environment,
                    );
                    const items = await registry.release.findMany({
                        scope: home,
                        where: { image: { in: names.map((name) => found(this.images, name)) } },
                        limit: names.length,
                    });
                    const released = new Set(items.map((item) => item.image));
                    const unreleased = names.filter(
                        (name) => !released.has(found(this.images, name)),
                    );
                    isPublished ||= unreleased.length > 0;

                    // push those images once below the handle
                    const images = unreleased.map((name) => found(this.images, name));
                    const builds = `${url}${registryPackage.mounts.builds.path}/${handle}/`;
                    await new RemoteBuildStore(builds, fetch).push(this.store, images);
                    PlatformBuild.#log(environment, "platform.images.pushed", handle, {
                        "platform.image.count": images.length,
                    });

                    // publish them in one call, which publishes each after what it requires
                    if (unreleased.length > 0) {
                        await registry.package.publish({
                            spaceId: home,
                            account: owner,
                            images,
                            ...options,
                        });
                        PlatformBuild.#log(environment, "platform.packages.published", handle, {
                            "platform.package.names": unreleased,
                        });
                    }
                }
                span.setAttribute("platform.release.unchanged", !isPublished);

                return isPublished;
            },
            { level: "info" },
        );
    }

    /** Report whether every package's latest release holds its built content, as stored here. */
    async #isReleased(session: Session): Promise<boolean> {
        const { environment } = this.store;
        for (const { handle, names } of PlatformBuild.#runs(this.releases)) {
            // read the release each package's latest channel follows, in two queries
            const { registry, home } = await PlatformBuild.#registry(session, handle, environment);
            const packages = names.map((name) => ({
                name,
                id: BuildManifest.package(found(this.releases, name).manifest).id,
            }));
            const ids = packages.map((each) => each.id);
            const channels = await registry.channel.findMany({
                scope: home,
                where: { parent: { id: { in: ids } }, name: LATEST_CHANNEL },
                limit: ids.length,
            });
            const latest = await registry.release.findMany({
                scope: home,
                where: { id: { in: channels.map((channel) => channel.release.id) } },
                limit: ids.length,
            });
            PlatformBuild.#log(environment, "platform.release.read", handle, {
                "platform.release.count": latest.length,
            });

            // refuse a package without a latest release stored here
            const released = new Map(latest.map((release) => [release.parent.id, release.image]));
            const images = [...released.values()].map((digest) => ({
                kind: "image" as const,
                digest,
            }));
            const isStored = (await this.store.complete(images)).every(Boolean);
            if (released.size !== names.length || !isStored) {
                return false;
            }

            // compare each package's released content with its built content
            const compared = await Promise.all(
                packages.map(async ({ name, id }) => {
                    const held = await this.store.identify(found(released, id));
                    const current = await this.store.identify(found(this.images, name));

                    return held === current;
                }),
            );
            if (!compared.every(Boolean)) {
                return false;
            }
        }

        return true;
    }

    /** Read each package's latest release on its forge, in two batched queries per handle. */
    static async released(
        session: Session,
        environment: Environment,
        packages: readonly PackageVersion[],
    ): Promise<Map<string, ReleasedPackage>> {
        // group the packages by handle, read by id, as an unlisted package lists to none
        const handles = Map.groupBy(packages, (each) => PackageName.split(each.name).handle);
        const read = await Promise.all(
            [...handles].map(async ([handle, owned]) => {
                // read the latest channels, then their releases, logging how many it found
                const { registry, home } = await PlatformBuild.#registry(
                    session,
                    handle,
                    environment,
                );
                const ids = owned.map((each) => each.id);
                const channels = await registry.channel.findMany({
                    scope: home,
                    where: { parent: { id: { in: ids } }, name: LATEST_CHANNEL },
                    limit: ids.length,
                });
                const latest = await registry.release.findMany({
                    scope: home,
                    where: { id: { in: channels.map((channel) => channel.release.id) } },
                    limit: channels.length,
                });
                PlatformBuild.#log(environment, "platform.release.read", handle, {
                    "platform.release.count": latest.length,
                });

                return latest;
            }),
        );

        // name each release by its package
        const names = new Map(packages.map((each) => [each.id, each.name]));

        return new Map(
            read
                .flat()
                .map((release) => [
                    found(names, release.parent.id),
                    { version: release.version, image: release.image },
                ]),
        );
    }

    /** Return the versions of packages whose built image content matches their latest release. */
    static async #unchangedVersions(
        store: LocalBuildStore,
        images: ReadonlyMap<string, Digest>,
        released: ReadonlyMap<string, ReleasedPackage>,
    ): Promise<Record<string, string>> {
        // check which previously released images are present in this store
        const entries = [...images].flatMap(([name, image]) => {
            const previous = released.get(name);

            return previous === undefined ? [] : [{ name, image, previous }];
        });
        if (entries.length === 0) {
            return {};
        }
        const stored = await store.complete(
            entries.map((entry) => ({ kind: "image" as const, digest: entry.previous.image })),
        );

        // compare each stored release's content identity against the newly built image
        const kept = await Promise.all(
            entries.map(async (entry, index) => {
                if (stored[index] !== true) {
                    return undefined;
                }
                const [held, current] = await Promise.all([
                    store.identify(entry.previous.image),
                    store.identify(entry.image),
                ]);

                return held === current
                    ? ([entry.name, entry.previous.version] as const)
                    : undefined;
            }),
        );

        return Object.fromEntries(kept.filter((each) => each !== undefined));
    }

    /** Ask the forges for the version every released package may take next, the highest. */
    static async next(
        session: Session,
        environment: Environment,
        names: readonly string[],
    ): Promise<string> {
        // ask each handle's forge for the next version of each of its packages concurrently
        const handles = Map.groupBy(names, (name) => PackageName.split(name).handle);
        const versions = (
            await Promise.all(
                [...handles].map(async ([handle, named]) => {
                    const { registry, home, owner } = await PlatformBuild.#registry(
                        session,
                        handle,
                        environment,
                    );

                    return Promise.all(
                        named.map(async (name) => {
                            // take this month's first release before the package's first, else ask the package
                            const { local } = PackageName.split(name);
                            const key = Claim.key(packageObject, "name", [owner.id, local]);
                            const claimed = await session.client(accountPackage).claim.owner(key);
                            const packageId =
                                claimed === null
                                    ? undefined
                                    : packageObject.identifier(claimed.objectId);

                            return Release.next(registry, home, packageId, environment.clock.now());
                        }),
                    );
                }),
            )
        ).flat();

        // take the highest, which every one of them may release at
        return present(
            versions.toSorted((left, right) => Version.compare(right, left))[0],
            "a released package",
        );
    }

    /** Open the forge of a handle's account at the machine serving its home, as the session. */
    static async #registry(session: Session, handle: string, environment: Environment) {
        // find the handle's account and its home, which serves its forge
        const accounts = session.client(accountPackage);
        const claimed = await accounts.claim.owner(Claim.key(account, "handle", [handle]));
        if (claimed === null) {
            throw AccountError.of("ACCOUNT_NOT_FOUND", `account '@${handle}' not found`);
        }
        const owner = account.reference(claimed.owner, account.identifier(claimed.objectId));
        const home = Account.home(owner.id);

        // call the forge at the machine serving the home, as the session bound to the home
        const located = await accounts.space.locate({ accountId: owner.id, id: home });
        const url = `${PlacementEndpoint.host(located).url}${PackageMount.path(registryPackage.id)}`;
        const fetch = session.fetch(registryPackage.id, { partition: home });
        const registry = ObjectCollection.http(registryPackage, { url, fetch }, environment);
        PlatformBuild.#log(environment, "platform.forge.located", handle, {
            "destack.space.id": home,
            "url.full": url,
        });

        return { registry, home, owner, url, fetch };
    }

    /** Log a step of a handle's release. */
    static #log(
        environment: Environment,
        name: string,
        handle: string,
        attributes: Record<string, string | number | readonly string[]>,
    ): void {
        const { log } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        log.info(name, { "platform.release.handle": handle, ...attributes });
    }

    /** Group releases by handle, each handle after the handles its releases require. */
    static #runs(
        releases: ReadonlyMap<string, BuildReader>,
    ): { readonly handle: string; readonly names: readonly string[] }[] {
        // group the names by handle, with the other handles each handle's releases require
        const names = new Map<string, string[]>();
        const requires = new Map<string, Set<string>>();
        for (const name of releases.keys()) {
            const { handle } = PackageName.split(name);
            const required = Object.keys(found(releases, name).manifest.requires)
                .filter((dependency) => releases.has(dependency))
                .map((dependency) => PackageName.split(dependency).handle)
                .filter((other) => other !== handle);
            const named = names.get(handle) ?? [];
            const needs = requires.get(handle) ?? new Set<string>();
            named.push(name);
            for (const other of required) {
                needs.add(other);
            }
            names.set(handle, named);
            requires.set(handle, needs);
        }

        // visit each handle's required handles before it, refusing handles that require each other
        const runs: { readonly handle: string; readonly names: readonly string[] }[] = [];
        const visited = new Set<string>();
        const visiting = new Set<string>();
        const visit = (handle: string) => {
            // refuse a handle met again on its own path
            if (visiting.has(handle)) {
                throw new Error(`releases of '@${handle}' require releases that require them back`);
            }
            // add a handle met for the first time after the handles it requires
            else if (!visited.has(handle)) {
                visiting.add(handle);
                for (const other of requires.get(handle) ?? []) {
                    visit(other);
                }
                visiting.delete(handle);
                visited.add(handle);
                runs.push({ handle, names: found(names, handle) });
            }
        };
        for (const handle of names.keys()) {
            visit(handle);
        }

        return runs;
    }

    /** Close the builds' store, releasing its lock, then collect it once a day. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#opened.disposeAsync();
    }

    /** Every release the build keeps, which machines ship and seed their pull caches with. */
    get readers(): readonly BuildReader[] {
        return [...this.releases.values()];
    }

    /** List every release the build keeps with its role and its image on a platform. */
    distribution(platform: DistributionPlatform): DistributionManifest {
        const releases = [...this.releases].map(([name, reader]) => ({
            package: BuildManifest.package(reader.manifest),
            role: reader.manifest.role,
            images: { [platform]: found(this.images, name) },
        }));

        return { releases, isLayered: false };
    }

    /** Map the releases' modules on a runtime into one map, pooling each build once. */
    async imports(runtime: Runtime): Promise<ImportMap> {
        // read each release with an output for the runtime
        const images = new Map<string, BuildImage>();
        for (const [name, reader] of this.releases) {
            if (BuildManifest.outputs(reader.manifest, runtime).length > 0) {
                images.set(name, await this.store.image(found(this.images, name)));
            }
        }

        // map every image below the pool into one map
        const base = `${this.store.pooled}/`;
        const read = (digest: Digest) => this.store.contents(digest);
        const maps = await Promise.all(
            [...images.values()].map((image) => BuildImage.scope(image, runtime, base, read)),
        );
        const map = ImportMap.merge(maps);

        // pool every build the map reaches
        for (const digest of ImportMap.builds(map, base)) {
            await this.store.pool(await this.store.contents(digest));
        }

        return map;
    }

    /** Read each release's package module, by the specifier its modules import it from. */
    async packages(): Promise<Readonly<Record<string, string>>> {
        const modules = await Promise.all(
            [...this.releases.values()].map(async (reader) => {
                // read the release's module of its package
                const specifier = PackageModule.specifier(
                    BuildManifest.package(reader.manifest).id,
                );
                const code = new TextDecoder().decode(await reader.load(PackageModule.path));

                return [specifier, code] as const;
            }),
        );

        return Object.fromEntries(modules);
    }

    /** List the platform bundles and the apps' of some images. */
    #bundled(images: readonly Digest[]): Digest[] {
        return this.bundles
            .filter(
                (bundle) =>
                    bundle.dependencies.length === 0 ||
                    bundle.images.every((image) => images.includes(image)),
            )
            .map((bundle) => bundle.digest);
    }

    /** Write the releases cloud Workers run as assets once per layer, answering its directory. */
    async writeAssets(directory: string): Promise<string> {
        // stage the layer beside the earlier ones
        const { files, crypto, process } = this.store.environment;
        const staging = join(directory, `${ASSETS_STAGING}.${process.id}`);
        const images = [...this.images.values()];

        // start from the last layer, whose files the write keeps, as the end removes it anyway
        await files.mkdir(directory, { recursive: true });
        const last = (await files.readDirectory(directory)).find(
            (entry) => !entry.name.startsWith(ASSETS_STAGING),
        );
        if (last !== undefined) {
            await files.rename(join(directory, last.name), staging);
        }

        // write the layer over it, which writes only its missing files, then remove what it no longer lists
        await this.store.writeLayer(images, this.#bundled(images), staging, "cloud");
        await this.store.pruneLayer(staging);

        // keep it under its index's digest, so a written layer never changes under a watcher
        const index = await files.readTextFile(join(staging, LAYER_INDEX));
        const layer = join(directory, await Digest.of(index, crypto));
        if (await files.exists(layer)) {
            await files.remove(staging, { recursive: true });
        } else {
            await files.rename(staging, layer);
        }

        // remove the other layers, which no Worker started from here reads
        for (const entry of await files.readDirectory(directory)) {
            const path = join(directory, entry.name);
            if (path !== layer) {
                await files.remove(path, { recursive: true, force: true });
            }
        }

        return layer;
    }

    /** Write a distribution's layer of every release and the manifest listing them. */
    async writeDistribution(directory: string, platform: DistributionPlatform): Promise<void> {
        // write the releases' layer over the last one, then remove what it no longer lists
        await this.store.environment.files.mkdir(directory, { recursive: true });
        const shipped = join(directory, DISTRIBUTION_LAYER);
        const images = [...this.releases.keys()].map((name) => found(this.images, name));
        await this.store.writeLayer(images, this.#bundled(images), shipped, "computer");
        await this.store.pruneLayer(shipped);

        // write the manifest beside it
        await this.#writeManifest(directory, platform);
    }

    /** Link a distribution's layer to the store's cached layer of the releases, which it roots. */
    async linkDistribution(directory: string, platform: DistributionPlatform): Promise<void> {
        // link the store's layer of the releases, rooted while the link exists
        await this.store.environment.files.mkdir(directory, { recursive: true });
        const images = [...this.releases.keys()].map((name) => found(this.images, name));
        const shipped = join(directory, DISTRIBUTION_LAYER);
        await this.store.linkLayer(images, this.#bundled(images), shipped);

        // write the manifest beside it
        await this.#writeManifest(directory, platform);
    }

    /** Write a distribution's manifest, renamed into place so readers see it whole. */
    async #writeManifest(directory: string, platform: DistributionPlatform): Promise<void> {
        // serialize the manifest of the releases on the platform
        const { files, random } = this.store.environment;
        const distribution = { ...this.distribution(platform), isLayered: true };
        const text = JSON.stringify(DistributionManifest.parse(distribution));

        // write it under a partial name, then rename it into place
        const manifest = join(directory, DISTRIBUTION_MANIFEST);
        const written = `${manifest}.${Uuid.v4(random)}`;
        await files.writeTextFile(written, text);
        await files.rename(written, manifest);
    }
}
