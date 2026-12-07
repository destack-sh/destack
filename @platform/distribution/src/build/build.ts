import { TelemetryScope } from "@destack/telemetry";
import { join, resolve } from "node:path";
import { Account, account } from "@destack/account/object";
import type { Session } from "@destack/account/client";
import { LATEST_CHANNEL, Claim, PackageMount, RetryAfter, SpaceMount } from "@destack/object";
import {
    CompilerPool,
    type LayerLayout,
    LocalBuildStore,
    Workspace,
    type WorkspacePackage,
    type WorkspaceMemberOptions,
    Bundle,
    Linker,
} from "@destack/build";
import { CLOUD_RUNTIMES } from "@destack/machine/cloudflare";
import { COMPUTER_RUNTIMES } from "@destack/machine/computer";
import type { Clock, Environment, Network } from "@destack/environment";
import {
    DISTRIBUTION_LAYER,
    DISTRIBUTION_MANIFEST,
    DistributionManifest,
    DistributionPlatform,
    PackageModule,
    PackageName,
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
import { NpmTarball } from "@destack/registry/npm";
import registryPackage from "@destack/registry/package";
import { Toolchain } from "@destack/check/toolchain";
import accountPackage from "@destack/account/package";

/** The prefix of a layer written beside the asset layers before it moves under its digest. */
const ASSETS_STAGING = ".staging";

/** The service packages every machine ships, whose closures bring the libraries they use. */
const SERVICES = [
    "@destack/account",
    "@destack/connection",
    "@destack/finance",
    "@destack/forge",
    "@destack/installation",
    "@destack/message",
    "@destack/notification",
    "@destack/observability",
    "@destack/social",
    "@destack/vault",
    "@platform/site",
];

/** The pricing package, whose release declares the features the plans grant. */
const PRICING = "@platform/pricing";

/** The desktop package, whose workspace builds the release of the program computers run. */
const DESKTOP = "@destack/desktop";

/** The template package, which a new package starts from by default. */
const TEMPLATE = "@destack/template-blank";

/**
 * How long a home may take to serve its forge, in milliseconds.
 *
 * A minute for the machine's directory to sync, and half a minute for the home to start.
 */
const SERVE_MILLISECONDS = 90_000;

/** The status a machine answers to move a request to the machine serving its space, RFC 9110. */
const PLACED_STATUS = 307;

/** The checkout's store of first-party releases, which every universe and target shares. */
export const RELEASES_DIRECTORY = "target/releases";

/** How a build publishes its packages: their commit and visibility. */
export type PublishOptions = Pick<
    MethodInput<typeof packageObject, "publish">,
    "commit" | "visibility"
>;

/** What a package manifest says of its release: private, or exporting nothing, keeps it out. */
const ReleasedManifest = schema.looseObject({
    /** Whether the package stays out of every registry. */
    private: schema.boolean().exactOptional(),
    /** What the package exports, absent for a tool that installs nothing. */
    exports: schema.unknown().exactOptional(),
});

/** How a platform build builds: the version every release takes. */
export interface PlatformBuildOptions {
    /** The version every release takes, dev for unreleased builds. */
    readonly version: string;
}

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
    /** The platform's bundle. */
    readonly platform: Bundle;
    /** The apps' bundles by package name. */
    readonly bundles: ReadonlyMap<string, Bundle>;

    /** Keep the releases, images and bundles. */
    private constructor(
        store: LocalBuildStore,
        releases: ReadonlyMap<string, BuildReader>,
        images: ReadonlyMap<string, Digest>,
        version: string,
        platform: Bundle,
        bundles: ReadonlyMap<string, Bundle>,
    ) {
        // keep the build's parts
        this.store = store;
        this.releases = releases;
        this.images = images;
        this.version = version;
        this.platform = platform;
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
        // open the store and the compilers, closing the store when a build fails
        await using opened = new AsyncDisposableStack();
        const store = opened.use(await LocalBuildStore.open(join(root, RELEASES_DIRECTORY), host));
        await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());

        // stamp the members at the version, unreleased ones as source
        const { version } = options;
        const shared: WorkspaceMemberOptions = { isUnreleased: !Version.isRelease(version) };

        // read the workspace once at the release's version, and the packages of the services, the desktop and the template
        const workspace = await Workspace.open(root, compilers, { version });
        const packages = await PlatformBuild.#packages(workspace, root, host.files);

        // image each member
        const { releases, images } = await PlatformBuild.#image(store, packages, shared);

        // bundle the platform, then each app
        const linker = new Linker(store);
        const platform = await linker.link(
            PlatformBuild.#imagesOf(releases, images, (role) => role !== "app"),
            [],
        );
        const bundles = new Map<string, Bundle>();
        for (const [name, reader] of releases) {
            if (Bundle.isApp(reader.manifest)) {
                bundles.set(name, await linker.link([found(images, name)], [platform]));
            }
        }

        // pack each release's npm tarball
        for (const image of images.values()) {
            await NpmTarball.attach(store, image, store.environment);
        }

        // hand the store to the build, which closes it
        opened.move();

        return new PlatformBuild(store, releases, images, version, platform, bundles);
    }

    /** List the images of some roles. */
    static #imagesOf(
        releases: ReadonlyMap<string, BuildReader>,
        images: ReadonlyMap<string, Digest>,
        isTaken: (role: BuildReader["manifest"]["role"]) => boolean,
    ): Digest[] {
        return [...releases]
            .filter(([, reader]) => isTaken(reader.manifest.role))
            .map(([name]) => found(images, name));
    }

    /** Build an image of each member of the packages. */
    static async #image(
        store: LocalBuildStore,
        packages: readonly WorkspacePackage[],
        shared: WorkspaceMemberOptions,
    ): Promise<{ releases: Map<string, BuildReader>; images: Map<string, Digest> }> {
        // build them at once, then read each root build
        const releases = new Map<string, BuildReader>();
        const images = new Map<string, Digest>();
        const imaged = await Promise.all(packages.map((each) => each.images(shared)));
        for (const [name, { image }] of imaged.flatMap((made) => [...made])) {
            releases.set(name, await store.root(image));
            images.set(name, image);
        }

        return { releases, images };
    }

    /** Read the packages a workspace releases: its roots' closures and what apps build on. */
    static async #packages(
        workspace: Workspace,
        root: string,
        files: Environment<"files">["files"],
    ): Promise<WorkspacePackage[]> {
        // take the closures of the services, pricing, the desktop and the template
        const roots = [...SERVICES, PRICING, DESKTOP, TEMPLATE];
        const packages = await Promise.all(
            roots.map((name) => workspace.package(join(root, name))),
        );

        // take every other Destack package of the scope apps build on, the template's, such as a library only apps use
        const { handle: userland } = PackageName.split(TEMPLATE);
        for (const [name, directory] of Object.entries(await workspace.members())) {
            const isDestack = await files.exists(join(directory, "destack.json"));
            const text = await files.readTextFile(join(directory, "package.json"));
            const released = ReleasedManifest.parse(JSON.parse(text));
            const isOpen = released.private !== true && released.exports !== undefined;
            const isOwn =
                PackageName.safeParse(name).success && PackageName.split(name).handle === userland;
            const isMember = resolve(directory) !== resolve(root) && !roots.includes(name);
            if (isDestack && isOpen && isOwn && isMember) {
                packages.push(await workspace.package(directory));
            }
        }

        return packages;
    }

    /** Read the name of every package a checkout releases, with no build. */
    static async releases(
        root: string,
        host: Environment<"files" | "process" | "host">,
    ): Promise<readonly string[]> {
        // open the workspace over the release store, starting no compiler
        await using opened = new AsyncDisposableStack();
        const store = opened.use(await LocalBuildStore.open(join(root, RELEASES_DIRECTORY), host));
        await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
        const workspace = await Workspace.open(root, compilers, {});

        // name every member of the released packages' closures once
        const packages = await PlatformBuild.#packages(workspace, root, host.files);

        return [...new Set(packages.flatMap((each) => each.members.map((member) => member.name)))];
    }

    /** Publish each image into its account's forge, answering whether it released any. */
    async publish(session: Session, universe: string, options: PublishOptions): Promise<boolean> {
        // publish in a span, which records the releases once they succeed
        const { environment } = this.store;
        return await TelemetryScope.of(import.meta.destack.package, environment.telemetry).span(
            "platform.release.publish",
            {},
            async (span) => {
                // leave the forges as they are while every package's latest release holds its content
                if (await this.#isReleased(session, universe)) {
                    span.setAttribute("platform.release.unchanged", true);

                    return false;
                }

                // publish each handle's images into its account's forge, after the handles they require
                let isPublished = false;
                for (const { handle, names } of PlatformBuild.#runs(this.releases)) {
                    // find the handle's images its forge has yet to release
                    const { registry, home, owner, url, fetch } = await PlatformBuild.#registry(
                        session,
                        universe,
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

                    // publish them layer by layer, each layer's at once
                    for (const layer of PlatformBuild.#layers(unreleased, this.releases)) {
                        await Promise.all(
                            layer.map((name) =>
                                registry.package.publish({
                                    spaceId: home,
                                    account: owner,
                                    image: found(this.images, name),
                                    ...options,
                                }),
                            ),
                        );
                        PlatformBuild.#log(environment, "platform.packages.published", handle, {
                            "platform.package.names": layer,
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
    async #isReleased(session: Session, universe: string): Promise<boolean> {
        const { environment } = this.store;
        for (const { handle, names } of PlatformBuild.#runs(this.releases)) {
            // read the release each package's latest channel follows, in two queries
            const { registry, home } = await PlatformBuild.#registry(
                session,
                universe,
                handle,
                environment,
            );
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

    /** Ask the forges for the version every released package may take next, the highest. */
    static async next(
        session: Session,
        universe: string,
        environment: Environment,
        names: readonly string[],
    ): Promise<string> {
        // ask each handle's forge for the next version of each of its packages
        const handles = Map.groupBy(names, (name) => PackageName.split(name).handle);
        const versions: string[] = [];
        for (const [handle, named] of handles) {
            const { registry, home, owner } = await PlatformBuild.#registry(
                session,
                universe,
                handle,
                environment,
            );
            for (const name of named) {
                // take this month's first release before the package's first, else ask the package
                const { local } = PackageName.split(name);
                const key = Claim.key(packageObject, "name", [owner.id, local]);
                const claimed = await session.client(accountPackage).claim.owner(key);
                const packageId =
                    claimed === null ? undefined : packageObject.identifier(claimed.objectId);
                versions.push(
                    await Release.next(registry, home, packageId, environment.clock.now()),
                );
            }
        }

        // take the highest, which every one of them may release at
        return present(
            versions.toSorted((left, right) => Version.compare(right, left))[0],
            "a released package",
        );
    }

    /** Open the forge of a handle's account at the machine serving its home, as the session. */
    static async #registry(
        session: Session,
        universe: string,
        handle: string,
        environment: Environment,
    ) {
        // find the handle's account and its home, which serves its forge
        const accounts = session.client(accountPackage);
        const claimed = await accounts.claim.owner(Claim.key(account, "handle", [handle]));
        if (claimed === null) {
            throw new Error(`no account claims '@${handle}'`);
        }
        const owner = account.reference(claimed.owner, account.identifier(claimed.objectId));
        const home = Account.home(owner.id);

        // call the forge at the machine serving the home, as the session bound to the home
        const { clock, network } = environment;
        const mount = await PlatformBuild.#locate(SpaceMount.url(universe, home), network, clock);
        const url = `${mount}${PackageMount.path(registryPackage.id)}`;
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

    /** Locate a space's mount at the machine serving it, following one move. */
    static async #locate(
        address: string,
        network: Pick<Network, "fetch">,
        clock: Clock,
    ): Promise<string> {
        // ask while the home starts, leaving the answer's body unread
        const deadline = clock.now() + SERVE_MILLISECONDS;
        const send = () => network.fetch(new Request(address, { redirect: "manual" }));
        const response = await RetryAfter.wait(send, clock, deadline);
        await response.body?.cancel();

        // follow a move to the machine serving it
        const location = response.headers.get("location");
        const isMoved = response.status === PLACED_STATUS && location !== null;

        return isMoved ? new URL(location, address).href : address;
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

    /** Order a handle's releases into layers, each after the layers holding what it requires. */
    static #layers(
        names: readonly string[],
        releases: ReadonlyMap<string, BuildReader>,
    ): string[][] {
        // read each release's requirements among the handle's releases
        const pending = new Map(
            names.map((name) => [
                name,
                new Set(
                    Object.keys(found(releases, name).manifest.requires).filter(
                        (required) => required !== name && names.includes(required),
                    ),
                ),
            ]),
        );

        // take every release whose requirements earlier layers hold, refusing a cycle
        const layers: string[][] = [];
        while (pending.size > 0) {
            const layer = [...pending]
                .filter(([, required]) => required.size === 0)
                .map(([name]) => name);
            if (layer.length === 0) {
                throw new Error(
                    `releases '${[...pending.keys()].join("', '")}' require each other`,
                );
            }
            layers.push(layer);
            for (const name of layer) {
                pending.delete(name);
            }
            for (const required of pending.values()) {
                for (const name of layer) {
                    required.delete(name);
                }
            }
        }

        return layers;
    }

    /** Close the builds' store, releasing its lock. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.store[Symbol.asyncDispose]();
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
        // read each release with an output for the runtime, linking the builtins as a machine links them
        const images = new Map<string, BuildImage>();
        for (const [name, reader] of this.releases) {
            if (BuildManifest.outputs(reader.manifest, runtime).length > 0) {
                images.set(name, await this.store.image(found(this.images, name)));
            }
        }
        const linked = new Map(
            [...images].filter(([name]) => found(this.releases, name).manifest.role === "builtin"),
        );

        // map every image below the pool into one map
        const base = `${this.store.pooled}/`;
        const read = (digest: Digest) => this.store.get(digest);
        const maps = await Promise.all(
            [...images.values()].map((image) =>
                BuildImage.scope(image, runtime, base, linked, read),
            ),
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

    /** List the bundles of some images: the platform's, then their apps'. */
    #bundled(images: readonly Digest[]): Digest[] {
        const apps = [...this.bundles.values()].filter((bundle) =>
            bundle.images.every((image) => images.includes(image)),
        );

        return [this.platform.digest, ...apps.map((bundle) => bundle.digest)];
    }

    /** Write the releases cloud Workers run as assets once per layer, answering its directory. */
    async writeAssets(directory: string): Promise<string> {
        // write the layer beside the earlier ones, which a running Worker may watch
        const { files, crypto, process } = this.store.environment;
        const staging = join(directory, `${ASSETS_STAGING}.${process.id}`);
        const images = [...this.images.values()];
        await this.store.writeLayer(
            images,
            this.#bundled(images),
            CLOUD_RUNTIMES,
            staging,
            "packed",
        );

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

    /** Write the manifest of the releases a platform's computers run, and their layer. */
    async writeDistribution(
        directory: string,
        platform: DistributionPlatform,
        layout: LayerLayout,
    ): Promise<void> {
        // create the directory
        const { files, random } = this.store.environment;
        await files.mkdir(directory, { recursive: true });
        const shipped = join(directory, DISTRIBUTION_LAYER);

        // link the store's layer
        if (layout === "linked") {
            const images = [...this.images.values()];
            const layer = await this.store.writeLinkedLayer(
                images,
                this.#bundled(images),
                Runtime.options,
            );
            await this.store.link(layer, shipped);
        }
        // pack the platform's layer
        else {
            const runnable = [...this.releases]
                .filter(([, reader]) => Bundle.isPlatform(reader.manifest))
                .map(([name]) => found(this.images, name));
            await this.store.writeLayer(
                runnable,
                this.#bundled(runnable),
                COMPUTER_RUNTIMES,
                shipped,
                "packed",
            );
        }

        // write the platform's manifest beside it, then rename it into place, so readers see it whole
        const distribution = { ...this.distribution(platform), isLayered: true };
        const text = JSON.stringify(DistributionManifest.parse(distribution));
        const manifest = join(directory, DISTRIBUTION_MANIFEST);
        const written = `${manifest}.${Uuid.v4(random)}`;
        await files.writeTextFile(written, text);
        await files.rename(written, manifest);
    }
}
