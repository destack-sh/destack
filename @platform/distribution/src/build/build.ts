import { TelemetryScope } from "@destack/telemetry";
import { join, resolve } from "node:path";
import { Account, account, type StackRelease } from "@destack/account/object";
import type { Session } from "@destack/account/client";
import type { PlatformDefinition } from "@destack/account/server";
import * as stacks from "@platform/stack";
import {
    CallError,
    Claim,
    PackageMount,
    RetryAfter,
    SERVER_EXPORT,
    SpaceMount,
} from "@destack/object";
import { VIEW_EXPORT } from "@destack/view/declare";
import { InstallationDefinition } from "@destack/stack/declare";
import {
    CompilerPool,
    LocalBuildStore,
    Workspace,
    type WorkspacePackage,
    type WorkspaceMemberOptions,
} from "@destack/build";
import { CLOUD_RUNTIMES } from "@destack/machine/cloudflare";
import type { Clock, Environment, Network } from "@destack/environment";
import {
    DISTRIBUTION_LAYER,
    DISTRIBUTION_MANIFEST,
    DistributionManifest,
    DistributionPlatform,
    PackageName,
    type PackageVersion,
} from "@destack/package";
import { type BuildReader, LAYER_INDEX, BuildManifest } from "@destack/package/manifest";
import { Runtime } from "@destack/package/runtime";
import { Digest, found, present, schema, Version } from "@destack/schema";
import { RemoteBuildStore } from "@destack/build/store";
import { ObjectCollection } from "@destack/object/client";
import type { MethodInput } from "@destack/object";
import { packageObject, Release } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import { Toolchain } from "@destack/check/toolchain";

/** The prefix of a layer written beside the asset layers before it moves under its digest. */
const ASSETS_STAGING = ".staging";

/** The package declaring the platform's stacks, by its directory below the checkout's root. */
const STACK = "@platform/stack";

/** The export declaring the stack of each kind of space people create. */
const EXPORTS = {
    home: "HOME_STACK",
    space: "SPACE_STACK",
} as const satisfies Record<keyof PlatformDefinition["stacks"], keyof typeof stacks>;

/** The export declaring the platform home's stack, the same on every universe. */
const STACK_EXPORTS = ["PLATFORM_STACK"] as const satisfies readonly (keyof typeof stacks)[];

/** A stack definition's installations, by name. */
const INSTALLATIONS = schema.record(schema.string(), InstallationDefinition);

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

/** The package whose version every build records as the toolchain that built it. */
const TOOLCHAIN = "@destack/build";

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

/** How a platform build builds: its changed releases' version, and the releases it retains. */
export interface PlatformBuildOptions {
    /** The version every changed release takes, dev for unreleased builds. */
    readonly version: string;
    /** Find a package's latest release, which the build retains while its content is the same. */
    readonly latest?: (release: PackageVersion) => Promise<PlatformRelease | undefined>;
}

/** A package's latest release: its version and its image. */
export interface PlatformRelease {
    /** The release's version. */
    readonly version: Version;
    /** The release's image. */
    readonly image: Digest;
}

/** The first-party releases a universe's homes run and its forge publishes. */
export class PlatformBuild implements AsyncDisposable {
    /** The store keeping every build and image, locked to this process until disposed. */
    readonly store: LocalBuildStore;
    /** The releases of the stacks' closure and the published packages, by package name. */
    readonly releases: ReadonlyMap<string, BuildReader>;
    /** The image of each release: its build and every build it runs with, by package name. */
    readonly images: ReadonlyMap<string, Digest>;
    /** The version every changed release takes. */
    readonly version: string;

    /** Keep built releases and their images. */
    private constructor(
        store: LocalBuildStore,
        releases: ReadonlyMap<string, BuildReader>,
        images: ReadonlyMap<string, Digest>,
        version: string,
    ) {
        // keep the store, the releases, their images and their version
        this.store = store;
        this.releases = releases;
        this.images = images;
        this.version = version;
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

        // read the workspace once at the release's version, and the packages of the stacks, the desktop and the template
        const workspace = await Workspace.open(root, compilers, { version });
        const packages = await PlatformBuild.#packages(workspace, root, host.files);

        // build an image of each member once at the version, linking apps
        const stamped = await PlatformBuild.#image(store, packages, shared);

        // retain each package's latest release holding the same content, restamping the others at the retained versions
        const retained = await PlatformBuild.#retained(store, stamped, options.latest);
        const versions = Object.fromEntries(
            [...retained].map(([name, release]) => [name, release.version]),
        );
        const changed = packages.filter((each) =>
            each.members.some(({ name }) => !retained.has(name)),
        );
        const restamped = await PlatformBuild.#image(store, changed, { ...shared, versions });

        // refuse a retained release its restamped build differs from
        const drifted = [...restamped.images].filter(
            ([name, image]) => retained.has(name) && found(retained, name).image !== image,
        );
        if (drifted.length > 0) {
            const names = drifted.map(([name]) => name).join("', '");
            throw new Error(
                `releases '${names}' are broken: their restamped images differ from their releases`,
            );
        }

        // take each retained release's image as it is released, and every other's as restamped
        const releases = new Map<string, BuildReader>();
        const images = new Map<string, Digest>();
        for (const name of stamped.images.keys()) {
            const release = retained.get(name);
            // take a retained release's image and root build
            if (release !== undefined) {
                const read = await store.image(release.image);
                images.set(name, release.image);
                releases.set(name, await store.contents(read.root));
            }
            // take a changed one's as restamped
            else {
                images.set(name, found(restamped.images, name));
                releases.set(name, found(restamped.releases, name));
            }
        }

        // hand the store to the build, which closes it
        opened.move();

        return new PlatformBuild(store, releases, images, version);
    }

    /** Build an image of each member of the packages, linking apps. */
    static async #image(
        store: LocalBuildStore,
        packages: readonly WorkspacePackage[],
        shared: WorkspaceMemberOptions,
    ): Promise<{ releases: Map<string, BuildReader>; images: Map<string, Digest> }> {
        // build them at once, then read each root build
        const releases = new Map<string, BuildReader>();
        const images = new Map<string, Digest>();
        const imaged = await Promise.all(packages.map((each) => each.images(shared)));
        for (const [name, { build, image }] of imaged.flatMap((made) => [...made])) {
            releases.set(name, await store.contents(build.manifest));
            images.set(name, image);
        }

        return { releases, images };
    }

    /** Select the latest releases whose images hold the same content as the built ones, by name. */
    static async #retained(
        store: LocalBuildStore,
        built: { releases: ReadonlyMap<string, BuildReader>; images: ReadonlyMap<string, Digest> },
        latest: PlatformBuildOptions["latest"],
    ): Promise<ReadonlyMap<string, PlatformRelease>> {
        // retain none without releases to compare with
        if (latest === undefined) {
            return new Map();
        }

        // compare each image with its package's latest release, unknown while this store lacks it
        const scope = TelemetryScope.of(import.meta.destack.package, store.environment.telemetry);
        const compared = await Promise.all(
            [...built.images].map(async ([name, image]) => {
                // read the latest release, if stored here
                const { manifest } = found(built.releases, name);
                const release = await latest(BuildManifest.package(manifest));
                const [isStored] =
                    release === undefined ? [false] : await store.complete([release.image]);
                if (release === undefined || isStored !== true) {
                    const reason = release === undefined ? "unreleased" : "unstored";
                    scope.log.info("platform.release.changed", {
                        "destack.package.name": name,
                        "platform.release.reason": reason,
                    });

                    return [];
                }

                // retain it while its content is the same
                const held = await store.identify(release.image);
                const current = await store.identify(image);
                if (held !== current) {
                    scope.log.info("platform.release.changed", {
                        "destack.package.name": name,
                        "platform.release.reason": "content",
                    });
                }

                return held === current ? [[name, release] as const] : [];
            }),
        );
        const retained = new Map(compared.flat());

        // retain none once the toolchain changed, as every build records the toolchain's version
        return retained.has(TOOLCHAIN) ? retained : new Map();
    }

    /** Read the packages a workspace releases: its roots' closures and what apps build on. */
    static async #packages(
        workspace: Workspace,
        root: string,
        files: Environment<"files">["files"],
    ): Promise<WorkspacePackage[]> {
        // take the closures of the stacks, the desktop and the template
        const roots = [STACK, DESKTOP, TEMPLATE];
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
                    }
                }
                span.setAttribute("platform.release.unchanged", !isPublished);

                return isPublished;
            },
            { level: "info" },
        );
    }

    /** Find each package's latest release in its account's forge, as the session. */
    static latest(
        session: Session,
        universe: string,
        environment: Environment,
    ): (release: PackageVersion) => Promise<PlatformRelease | undefined> {
        // open each handle's forge once
        const connect = (handle: string) =>
            PlatformBuild.#registry(session, universe, handle, environment);
        const registries = new Map<string, ReturnType<typeof connect>>();
        const open = (handle: string) => {
            const opened = registries.get(handle) ?? connect(handle);
            registries.set(handle, opened);

            return opened;
        };

        return async (release) => {
            // read the package's latest version, none before its first release
            const { registry, home } = await open(PackageName.split(release.name).handle);
            const published = await CallError.found(
                registry.package.get({ scope: home, id: release.id }),
            );
            const version = published?.latest;
            if (version === undefined || version === null) {
                return undefined;
            }

            // read its release
            const latest = await Release.find(registry, home, release.id, version);

            return { version: latest.version, image: latest.image };
        };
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
                const claimed = await session.accounts().claim.owner(key);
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
        const accounts = session.accounts();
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

        return { registry, home, owner, url, fetch };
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

    /** Map each shipped package a machine runs in its process to its server's specifier. */
    serverBundle(): Readonly<Record<string, string>> {
        // refuse a package installed on the host without a server
        const bundled = this.#bundle(SERVER_EXPORT);
        const { inProcess } = PlatformBuild.#installed();
        for (const { manifest } of this.readers) {
            const { id, name } = BuildManifest.package(manifest);
            if (inProcess.has(id) && bundled[name] === undefined) {
                throw new Error(`'${name}' is installed on the host but exports no server`);
            }
        }

        return bundled;
    }

    /** Map each package a machine runs in its process to its renderer's specifier. */
    viewsBundle(): Readonly<Record<string, string>> {
        return this.#bundle(VIEW_EXPORT);
    }

    /** Map each package a machine runs in its process to the specifier of one of its exports. */
    #bundle(subpath: string): Record<string, string> {
        // take the packages the stacks install, each on the host or as a builtin machines link
        const { inProcess, installed } = PlatformBuild.#installed();

        // map each such release exporting the subpath
        const bundled: Record<string, string> = {};
        for (const { manifest } of this.readers) {
            const { id, name } = BuildManifest.package(manifest);
            const isExporting = Object.values(manifest.outputs).some(
                (output) => output.exports[subpath] !== undefined,
            );
            const isInProcess =
                inProcess.has(id) || (installed.has(id) && manifest.role === "builtin");
            if (isExporting && isInProcess) {
                bundled[name] = `${name}${subpath.slice(1)}`;
            }
        }

        return bundled;
    }

    /** Read the packages the platform's stacks install, and those they install on the host. */
    static #installed(): { readonly inProcess: Set<string>; readonly installed: Set<string> } {
        const declared = [...Object.values(EXPORTS), ...STACK_EXPORTS].map((name) => stacks[name]);
        const installations = declared.flatMap((stack) =>
            Object.values(INSTALLATIONS.parse(stack.definition["installations"] ?? {})),
        );

        return {
            inProcess: new Set(
                installations
                    .filter((each) => each.isolation === "host")
                    .map((each) => each.packageId),
            ),
            installed: new Set(installations.map((each) => each.packageId)),
        };
    }

    /** Write the releases cloud Workers run as assets once per layer, answering its directory. */
    async writeAssets(directory: string): Promise<string> {
        // write the layer beside the earlier ones, which a running Worker may watch
        const { files, crypto, process } = this.store.environment;
        const staging = join(directory, `${ASSETS_STAGING}.${process.id}`);
        await this.store.writeLayer([...this.images.values()], CLOUD_RUNTIMES, staging, "packed");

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
        isLayered: boolean,
    ): Promise<void> {
        // link the layer with every runtime's files, written once per release set
        const { files } = this.store.environment;
        await files.mkdir(directory, { recursive: true });
        if (isLayered) {
            const layer = await this.store.writeLinkedLayer(
                [...this.images.values()],
                Runtime.options,
            );
            await this.store.link(layer, join(directory, DISTRIBUTION_LAYER));
        }

        // write the platform's manifest
        const distribution = { ...this.distribution(platform), isLayered };
        const text = JSON.stringify(DistributionManifest.parse(distribution));
        await files.writeTextFile(join(directory, DISTRIBUTION_MANIFEST), text);
    }

    /** List the stacks spaces people create are born with, as their host ships them. */
    stacks(): PlatformDefinition["stacks"] {
        return {
            home: this.following(EXPORTS.home),
            space: this.following(EXPORTS.space),
        };
    }

    /** Follow an export of the stack package as its host ships it, with what a home places. */
    following(
        exported: keyof typeof stacks,
        placed: Pick<StackRelease, "settings" | "routes"> = { settings: {}, routes: {} },
    ): StackRelease {
        const stack = present(this.releases.get(STACK), `the release of ${STACK}`);

        return {
            packageId: BuildManifest.package(stack.manifest).id,
            version: { kind: "release", version: "distribution" },
            export: exported,
            settings: { ...placed.settings },
            routes: { ...placed.routes },
        };
    }
}
