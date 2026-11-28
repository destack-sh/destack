import { TelemetryScope } from "@destack/telemetry";
import { join, resolve } from "node:path";
import { Account, account, type StackRelease } from "@destack/account/object";
import type { Session } from "@destack/account/client";
import type { PlatformDefinition } from "@destack/account/server";
import * as stacks from "@platform/stack";
import { PLATFORM_INPUTS } from "@platform/stack";
import { Claim, PackageMount, RetryAfter, SERVER_EXPORT, SpaceMount } from "@destack/object";
import { VIEW_EXPORT } from "@destack/view/declare";
import { InstallationDefinition } from "@destack/stack/declare";
import {
    CompilerPool,
    LocalBuildStore,
    Workspace,
    type WorkspaceUnitOptions,
} from "@destack/build";
import { CLOUD_RUNTIMES } from "@destack/machine/cloudflare";
import type { Clock, Environment, Network } from "@destack/environment";
import {
    DISTRIBUTION_LAYER,
    DISTRIBUTION_MANIFEST,
    DistributionManifest,
    DistributionPlatform,
    PackageName,
} from "@destack/package";
import { type BuildReader, LAYER_INDEX, PackageManifest } from "@destack/package/manifest";
import { Runtime } from "@destack/package/runtime";
import { Digest, found, present, schema, Version } from "@destack/schema";
import { RemoteBuildStore } from "@destack/build/store";
import { createClient } from "@destack/object/client";
import type { MethodInput } from "@destack/object";
import type { packageObject } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import { RequestId } from "@destack/sync";
import { Toolchain } from "@destack/check/toolchain";
import { readReleaseCommit } from "../distribution/distribution.ts";

/** The prefix of a layer written beside the asset layers before it moves under its digest. */
const ASSETS_STAGING = ".staging";

/** The file mapping each platform input to a local checkout, as Nix's `--override-input`. */
const INPUTS_FILE = "inputs.json";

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

/** The checkout's store of first-party releases, which every universe and target shares. */
export const RELEASES_DIRECTORY = "target/releases";

/** How a build publishes its packages: their commit, visibility and further distribution tags. */
export type PublishOptions = Pick<
    MethodInput<typeof packageObject, "publish">,
    "commit" | "visibility" | "tags"
>;

/** How a platform build builds: its releases' version, and whether they build unreleased. */
export interface PlatformBuildOptions {
    /** The version every release has, dev for unreleased builds. */
    readonly version: string;
    /** Where the inputs build from: their pinned commits, or their checkouts as they are. */
    readonly inputs: "pinned" | "checkout";
}

/** The first-party releases a universe's homes run and its forge publishes. */
export class PlatformBuild implements AsyncDisposable {
    /** The store keeping every build and image, locked to this process until disposed. */
    readonly store: LocalBuildStore;
    /** The releases of the stacks' closure and the published packages, by package name. */
    readonly releases: ReadonlyMap<string, BuildReader>;
    /** The image of each release: its build and every build it runs with, by package name. */
    readonly images: ReadonlyMap<string, Digest>;
    /** The version every release has. */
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

        // stamp the units at the version, unreleased ones at dev
        const { version, inputs } = options;
        const unitOptions: WorkspaceUnitOptions = { isUnreleased: !Version.isRelease(version) };

        // read the workspace once at the release's version, and the packages of the stacks, the desktop and the template
        const workspace = await Workspace.open(root, compilers, { version });
        const packages = [
            await workspace.package(join(root, STACK)),
            await workspace.package(join(root, DESKTOP)),
            await workspace.package(join(root, TEMPLATE)),
        ];

        // build and make an image of each unit, a unit the packages share once, the image attaching its graph
        const releases = new Map<string, BuildReader>();
        const images = new Map<string, Digest>();
        const imaged = await Promise.all(
            packages.map((unitPackage) => unitPackage.imageUnits(unitOptions)),
        );
        for (const [name, { build, image }] of imaged.flatMap((units) => [...units])) {
            releases.set(name, await store.contents(build.manifest));
            images.set(name, image);
        }

        // link each input to this build's packages: its builtins as the host's, the rest resolved by name
        const checkouts = await PlatformBuild.#checkouts(root, host);
        const links = await workspace.members();
        const builtins = await Promise.all(
            [...releases]
                .filter(([, reader]) => reader.manifest.role === "builtin")
                .map(([builtin]) => store.image(found(images, builtin))),
        );

        // build each input from its checkout, a release's at its pinned commit
        for (const input of PLATFORM_INPUTS) {
            // find the input's checkout, refusing a release's at another commit
            const { name } = input.package;
            const checkout = checkouts[name];
            if (checkout === undefined) {
                throw new Error(`input '${name}' has no checkout: map it in '${INPUTS_FILE}'`);
            }
            const directory = resolve(root, checkout);
            const commit =
                inputs === "checkout" ? undefined : await readReleaseCommit(directory, host);
            if (commit !== undefined && commit !== input.commit) {
                throw new Error(
                    `input '${name}' is at '${commit}', not its pinned '${input.commit}'`,
                );
            }

            // build the input in its own workspace on this build's packages
            const outside = await Workspace.open(directory, compilers, {
                version,
                links,
                host: builtins,
                resolver: async (dependency) => found(images, dependency.name),
            });
            const unitPackage = await outside.package(join(directory, input.directory));
            const { build, image } = found(await unitPackage.imageUnits(unitOptions), name);
            releases.set(name, await store.contents(build.manifest));
            images.set(name, image);
        }

        // hand the store to the build, which closes it
        opened.move();

        return new PlatformBuild(store, releases, images, version);
    }

    /** Read the local checkouts of the platform's inputs by package name. */
    static async #checkouts(
        root: string,
        host: Environment<"files">,
    ): Promise<Readonly<Record<string, string>>> {
        // read the file, refusing a build without it
        const path = join(root, INPUTS_FILE);
        if (!(await host.files.exists(path))) {
            throw new Error(`the platform's inputs have no checkouts: write '${path}'`);
        }

        return schema
            .record(schema.string(), schema.string())
            .parse(JSON.parse(await host.files.readTextFile(path)));
    }

    /** Publish each image under a tag into its account's forge, after the handles it requires. */
    async publish(
        session: Session,
        universe: string,
        tag: string,
        options: PublishOptions,
    ): Promise<void> {
        // publish in a span, which records the releases once they succeed
        const { environment } = this.store;
        await TelemetryScope.of(import.meta.destack.package, environment.telemetry).span(
            "platform.release.publish",
            { "platform.release.tag": tag },
            async () => {
                // publish each handle's images into its account's forge, after the handles they require
                for (const { handle, names } of PlatformBuild.#runs(this.releases)) {
                    // find the handle's images its forge has yet to release
                    const { registry, home, accountId, url, fetch } = await PlatformBuild.#registry(
                        session,
                        universe,
                        handle,
                        environment,
                    );
                    const { items } = await registry.release.list({
                        spaceId: home,
                        where: { image: { in: names.map((name) => found(this.images, name)) } },
                        limit: names.length,
                    });
                    const released = new Set(items.map((item) => item.image));
                    const unreleased = names.filter(
                        (name) => !released.has(found(this.images, name)),
                    );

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
                                    requestId: RequestId.create(environment),
                                    accountId,
                                    image: found(this.images, name),
                                    tag,
                                    ...options,
                                }),
                            ),
                        );
                    }

                    // point the tags at the images released before, as a push of a pushed image moves its tag
                    const pointing = [tag, ...(options.tags ?? [])];
                    const { items: tagged } = await registry.tag.list({
                        spaceId: home,
                        where: { parentId: { in: items.map((item) => item.parentId) } },
                    });
                    const points = items.flatMap((item) =>
                        pointing
                            .filter(
                                (name) =>
                                    !tagged.some(
                                        (each) =>
                                            each.parentId === item.parentId &&
                                            each.name === name &&
                                            each.version === item.version,
                                    ),
                            )
                            .map((name) => ({ item, name })),
                    );
                    await Promise.all(
                        points.map(({ item, name }) =>
                            registry.package.point({
                                spaceId: home,
                                id: item.parentId,
                                requestId: RequestId.create(environment),
                                name,
                                version: item.version,
                            }),
                        ),
                    );
                }
            },
            { level: "info" },
        );
    }

    /** Ask the platform's forge for the version the next release takes, as the stack's. */
    static async next(
        session: Session,
        universe: string,
        environment: Environment,
    ): Promise<string> {
        const { registry, home } = await PlatformBuild.#registry(
            session,
            universe,
            PackageName.split(STACK).handle,
            environment,
        );
        const { version } = await registry.package.next({ spaceId: home, name: STACK });

        return version;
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
        const accountId = account.identifier(claimed.objectId);
        const home = Account.home(accountId);

        // call the forge at the machine serving the home, as the session bound to the home
        const { clock, network } = environment;
        const mount = await PlatformBuild.#locate(SpaceMount.url(universe, home), network, clock);
        const url = `${mount}${PackageMount.path(registryPackage.id)}`;
        const fetch = session.fetch(registryPackage.id, { partition: home });
        const registry = createClient(registryPackage, { url, fetch }, environment);

        return { registry, home, accountId, url, fetch };
    }

    /** Locate a space's mount at the machine serving it once it is ready, following one move. */
    static async #locate(
        address: string,
        network: Pick<Network, "fetch">,
        clock: Clock,
    ): Promise<string> {
        // ask while the home starts, at its address and at the machine it moves to, under one deadline
        const deadline = clock.now() + SERVE_MILLISECONDS;
        const ask = async (url: string) => {
            // send again while it starts, leaving the answer's body unread
            const send = () => network.fetch(new Request(url, { redirect: "manual" }));
            const response = await RetryAfter.wait(send, clock, deadline);
            await response.body?.cancel();

            return response;
        };
        const response = await ask(address);
        const location = response.headers.get("location");
        const isMoved = response.status === PLACED_STATUS && location !== null;
        const moved = isMoved ? new URL(location, address).href : address;

        // wait until the space is ready at the machine serving it, refusing one that is not
        const ready = await ask(`${moved}/readyz`);
        if (!ready.ok) {
            throw new Error(
                `space '${moved}' is not ready: its readiness answered '${ready.status}'`,
            );
        }

        return moved;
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
            package: PackageManifest.package(reader.manifest),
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
            const { id, name } = PackageManifest.package(manifest);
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
            const { id, name } = PackageManifest.package(manifest);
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
        // write the layer with every runtime's files
        const { files } = this.store.environment;
        if (isLayered) {
            const layer = join(directory, DISTRIBUTION_LAYER);
            await this.store.writeLayer(
                [...this.images.values()],
                Runtime.options,
                layer,
                "linked",
            );
        }

        // write the platform's manifest
        const distribution = { ...this.distribution(platform), isLayered };
        const text = JSON.stringify(DistributionManifest.parse(distribution));
        await files.mkdir(directory, { recursive: true });
        await files.writeTextFile(join(directory, DISTRIBUTION_MANIFEST), text);
    }

    /** List the stacks spaces people create are born with, as their host ships them. */
    stacks(): PlatformDefinition["stacks"] {
        return {
            home: this.following(EXPORTS.home),
            space: this.following(EXPORTS.space),
        };
    }

    /** Follow an export of the stack package as the space's host ships it. */
    following(exported: keyof typeof stacks): StackRelease {
        const stack = present(this.releases.get(STACK), `the release of ${STACK}`);

        return {
            packageId: PackageManifest.package(stack.manifest).id,
            version: { kind: "host" },
            export: exported,
            settings: {},
            routes: {},
        };
    }

    /** Select an export of the stack package's built release with what a home places in it. */
    released(
        exported: keyof typeof stacks,
        placed: Pick<StackRelease, "settings" | "routes">,
    ): StackRelease {
        // select the stack package's built release by its version
        const stack = present(this.releases.get(STACK), `the release of ${STACK}`);
        const { id, version } = PackageManifest.package(stack.manifest);

        return {
            packageId: id,
            version: { kind: "release", version },
            export: exported,
            settings: { ...placed.settings },
            routes: { ...placed.routes },
        };
    }
}
