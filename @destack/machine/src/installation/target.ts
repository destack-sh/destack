import { STATE_ATTRIBUTE } from "@destack/environment";
import {
    Installation,
    installation,
    build,
    Build,
    type BuildSource,
    Binding,
    InstallationRevision,
    installationRevision,
    type RevisionDescription,
    type ResourceRequirement,
    DEPLOY_CONDITION,
} from "@destack/installation/object";
import type { Machine } from "../machine/machine.ts";
import type { Space } from "../space/space.ts";
import { BOOTSTRAP_PACKAGES, MAIN_DATABASE } from "@destack/installation/declare";
import { TABLE, DatabaseState, replicatedState, Table, TableState } from "@destack/db";
import { type BlobStore, BlobUpload, type Snapshot } from "@destack/db/database";
import {
    InstallationBindingSpec,
    type InstallationBindingState,
    InstallationKind,
    InstallationSource,
    ObjectDescription,
    ObjectType,
    PackageDescription,
    SERVER_EXPORT,
    type Decision,
    type MethodContextOf,
    type Report,
} from "@destack/object";
import { type DependencyRelease, type PackageBuild, PackageId } from "@destack/package";
import { type BuildReader, BuildImage, BuildManifest } from "@destack/package/manifest";
import { ResourceDescription } from "@destack/resource";
import {
    Digest,
    type DigestCrypto,
    Identifier,
    type JsonValue,
    present,
    schema,
    Version,
} from "@destack/schema";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { channel, type Release, release } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import type { Binder } from "../resource/binding.ts";
import { space } from "@destack/account/object";
import { InstallationError } from "@destack/installation/error";

/** What targeting and describing revisions read: space, blobs and the known types. */
export interface RevisionOptions {
    /** The kinds of objects bindings target. */
    readonly binder: Binder;
    /** The space whose builds are read, through to its machine's builds and registries. */
    readonly space: Pick<
        Space,
        | "builds"
        | "machine"
        | "root"
        | "pull"
        | "read"
        | "exchange"
        | "isPulled"
        | "author"
        | "runner"
        | "requested"
        | "requirements"
        | "reader"
        | "settings"
    >;
    /** The space's blobs, storing the states its revisions require. */
    readonly blobs: BlobStore;
    /** The types every space knows beside those it serves, which descriptions refer to. */
    readonly known: readonly ObjectType[];
}

/** A build chosen for an installation, with what its revision records of it. */
export interface ChosenBuild extends SelectedBuild, RevisionDescription {}

/** The build a source resolves to: the space's build, its image and its files. */
export interface SelectedBuild {
    /** The space's build, absent for a release its apply records. */
    readonly build?: Identifier<"build">;
    /** The digest of the build's image. */
    readonly image: Digest;
    /** Where the build comes from. */
    readonly source: BuildSource;
}

/** An installation as its space runs it: its source, the row it resolves to, and its build. */
export class InstallationTarget {
    /** The installation. */
    readonly row: Installation;
    /** The space running it, through to its machine's builds and registries. */
    readonly space: RevisionOptions["space"];

    /** Take an installation in the space running it. */
    constructor(installed: Installation, served: RevisionOptions["space"]) {
        this.row = installed;
        this.space = served;
    }

    /** The row its version is, absent for the distribution's release. */
    get version(): ObjectReference | undefined {
        return this.row.version === null ? undefined : this.row.version;
    }

    /** Report whether an installation's build resolves without a build here: a release or a pin. */
    static isPinned(installed: Pick<Installation, "source">): boolean {
        const { source } = installed;

        return source.kind !== "checkout";
    }

    /** Whether it runs the release its machine's distribution ships. */
    get isDistribution(): boolean {
        return InstallationSource.isDistribution(this.row.source);
    }

    /** The decision of a checkout source failing to serve its declarations, absent otherwise. */
    get failed(): Decision | undefined {
        const { source, failure } = this.row;

        return source.kind === "checkout" && failure !== null
            ? { status: "false", reason: "CheckoutFailed", message: failure.message }
            : undefined;
    }

    /** Whether its source resolves to a row it does not run yet. */
    get isPending(): boolean {
        return this.row.version === null && !this.isDistribution;
    }

    /** The span attributes of a reconcile step: the space and the installation. */
    get attributes() {
        return { "destack.space.id": this.row.scope, "destack.id": this.row.id };
    }

    /** Resolve the row its source names: itself once it runs one, none while unbuilt. */
    async resolve(reader: Pick<Snapshot, "read">): Promise<InstallationTarget | undefined> {
        // keep a resolved row, resolving a moving source again
        const { source, packageId, scope } = this.row;
        const isMoving = source.kind === "channel" || source.kind === "checkout";
        if (!this.isPending && !isMoving) {
            return this;
        }

        // resolve a release at the machine, a channel's by the space's replica, a build or a checkout's
        let version: ObjectReference | undefined;
        if (source.kind === "release" || source.kind === "distribution") {
            ({ version } = await this.space.machine.select(packageId, source));
        }
        // take the release the followed channel points at, none before the channel arrives
        else if (source.kind === "channel") {
            const followed = await reader.read(channel.table).findFirst({
                where: { parent: { id: packageId }, name: source.channel },
            });
            version =
                followed === undefined
                    ? undefined
                    : release.reference(followed.scope, followed.release.id);
        }
        // take the named build
        else if (source.kind === "build") {
            version = build.reference(scope, source.build);
        }
        // take the checkout's succeeded build of the declarations its machine serves, none while it fails
        else {
            const latest = this.failed === undefined ? await this.latest(reader) : undefined;
            version = latest?.state === "succeeded" ? build.reference(scope, latest.id) : undefined;
        }
        if (version === undefined) {
            return undefined;
        }

        // take it at the resolved row
        return new InstallationTarget({ ...this.row, version }, this.space);
    }

    /** The checkout build its machine's declarations ask for, absent for another source. */
    get checkout(): Extract<BuildSource, { readonly kind: "checkout" }> | undefined {
        const { source, declarations, packageId } = this.row;

        return source.kind === "checkout" && declarations !== null
            ? { ...source, package: packageId, declarations }
            : undefined;
    }

    /** Find the latest build of the checkout source its machine asks for, absent before one. */
    async latest(reader: Pick<Snapshot, "read">): Promise<Build | undefined> {
        // key the checkout as a development build by the newest toolchain and the mounted layer
        const { checkout } = this;
        if (checkout === undefined) {
            return undefined;
        }
        const keyed = {
            source: checkout,
            outputs: null,
            version: null,
            ...this.space.machine.toolchain,
        };

        return await Build.latest(reader, space.identifier(this.row.scope), keyed);
    }

    /** Record the row its source resolved to, reporting it waiting while unpublished. */
    async select(
        call: MethodContextOf<typeof installation, "reconcile">,
        resolved: InstallationTarget | undefined,
    ): Promise<Installation | undefined> {
        // wait while the source names nothing yet
        if (resolved === undefined) {
            const { source } = this.row;
            const pinned = InstallationSource.pinned(source);
            let waiting: Report;
            // wait for a pinned release
            if (pinned !== undefined) {
                waiting = Installation.waitingForRelease(pinned);
            }
            // fail with its checkout's failure
            else if (this.failed !== undefined) {
                waiting = { decision: this.failed };
            }
            // wait for the checkout's machine to serve its declarations
            else if (source.kind === "checkout" && this.checkout === undefined) {
                waiting = Installation.waiting(
                    "WaitingForMachine",
                    `waiting for machine '${source.machine}' to serve checkout '${source.checkout}'`,
                );
            }
            // build the declarations its checkout's machine serves once, and wait for the build
            else if (source.kind === "checkout") {
                let latest = await this.latest(call);
                if (latest === undefined) {
                    const checkout = present(this.checkout, "a served checkout's source");
                    const created = build.call("create", {
                        spaceId: this.row.scope,
                        source: checkout,
                    });
                    latest = Build.of((await call.mutate(call.self, [created]))[0]);
                }
                const named = `build '${latest.id}' of checkout '${source.checkout}'`;
                waiting =
                    latest.state === "failed"
                        ? {
                              decision: {
                                  status: "false",
                                  reason: "BuildFailed",
                                  message: `${named} failed: ${latest.failure.message}`,
                              },
                          }
                        : Installation.waiting("WaitingForBuild", `waiting for ${named}`);
            }
            // wait for the followed channel's first release
            else {
                const followed = present(InstallationSource.channel(source), "a followed channel");
                waiting = Installation.waitingForChannel(followed);
            }
            await call.observe(installation, this.row, waiting, DEPLOY_CONDITION);

            return undefined;
        }
        // record a newly resolved row
        const isMoved = resolved.row.version?.id !== this.row.version?.id;
        if (isMoved) {
            const fields = { version: resolved.version };
            await call.observe(installation, this.row, { fields }, DEPLOY_CONDITION);
        }

        return resolved.row;
    }

    /** Report whether it targets the build its version names, by its space's rows. */
    async isCurrent(reader: Pick<Snapshot, "read">): Promise<boolean> {
        // follow nothing without a targeted build
        const current =
            this.row.targetRevision === null
                ? undefined
                : await InstallationRevision.build(reader, this.row.targetRevision.id);
        if (current === undefined) {
            return false;
        }
        const released = current.source.kind === "release" ? current.source.version : undefined;

        // compare its pinned or channel release's version at its registry
        if (this.row.source.kind === "release" || this.row.source.kind === "channel") {
            const version = (await readRelease(this.space.machine, this.row)).version;

            return version === released;
        }
        // compare the build the host or a pin selects
        else {
            const selected = await selectBuild(reader, this, undefined);

            return selected?.image === current.image;
        }
    }

    /** Choose the build it runs and describe its revision, none while none is here. */
    async choose(
        reader: Pick<Snapshot, "read">,
        requested: Identifier<"build"> | SelectedBuild | undefined,
        describing: Pick<RevisionOptions, "blobs" | "known">,
    ): Promise<ChosenBuild | undefined> {
        // read the build its targeted revision evaluates
        const revision =
            this.row.targetRevision === null
                ? undefined
                : await reader
                      .read(installationRevision.table)
                      .findFirst({ where: { id: this.row.targetRevision.id } });
        const built =
            revision === undefined
                ? undefined
                : await reader.read(build.table).findFirst({ where: { id: revision.build.id } });
        const current = built === undefined ? undefined : Build.of(built);

        // take the requested build or pulled release, else its version's build, else its targeted one
        const { scope } = this.space.machine;
        const attributes = this.attributes;
        const selected =
            requested === undefined
                ? await scope.span("destack.installation.select", attributes, async (span) => {
                      // record the image it selects
                      const found = await selectBuild(reader, this, current);
                      span.setAttributes(
                          found === undefined ? {} : { "destack.build.image": found.image },
                      );

                      return found;
                  })
                : typeof requested === "string"
                  ? await Build.require(reader, Installation.space(this.row), requested).then(
                        (found) => ({
                            build: found.id,
                            image: found.image,
                            source: found.source,
                        }),
                    )
                  : requested;
        const targeted =
            current === undefined
                ? undefined
                : { build: current.id, image: Build.image(current), source: current.source };
        const chosen = selected ?? targeted;

        // choose none without a build, or with one whose image the machine lacks
        if (chosen === undefined || !(await this.space.isPulled(chosen.image))) {
            return undefined;
        }

        // describe its revision, reusing the targeted one's for the same build
        const described =
            revision !== undefined && revision.build.id === chosen.build
                ? {
                      dependencies: revision.dependencies,
                      states: revision.states,
                      release: revision.release,
                      declarations: revision.declarations,
                  }
                : await scope.span("destack.installation.describe", attributes, () =>
                      InstallationTarget.describe(chosen.image, {
                          space: this.space,
                          ...describing,
                      }),
                  );

        return { ...chosen, ...described };
    }

    /** Pull the release it follows, none before its package has a release. */
    async pull(reader: Pick<Snapshot, "read">): Promise<SelectedBuild | undefined> {
        // leave an installation following a build of the space
        const installed = this.row;
        const { packageId } = installed;
        const { kind } = this.row.source;
        if (
            (kind !== "distribution" && kind !== "release" && kind !== "channel") ||
            this.isPending
        ) {
            return undefined;
        }

        // leave a distribution's release already on the machine
        const shipped = this.isDistribution
            ? this.space.machine.distribution.require(packageId)
            : undefined;
        if (shipped !== undefined && (await this.space.isPulled(shipped.image))) {
            return undefined;
        }

        // leave a channel's release while it is still the targeted one and the machine holds its image
        const current =
            this.row.targetRevision === null
                ? undefined
                : await InstallationRevision.build(reader, this.row.targetRevision.id);
        const followed =
            installed.source.kind === "channel"
                ? (await readRelease(this.space.machine, this.row)).version
                : undefined;
        if (
            followed !== undefined &&
            current?.source.kind === "release" &&
            current.source.version === followed &&
            (await this.space.isPulled(current.source.image))
        ) {
            return undefined;
        }

        // resolve the distribution's release, or its release or channel's at its registry
        const resolved = shipped ?? (await selectedRelease(reader, this, this.space));
        if (resolved === undefined) {
            return undefined;
        }

        // pull its image onto the machine
        const { image } = resolved;
        const pulled = await this.space.pull(packageId, image);
        const version = (await this.space.builds.get(pulled.root)).package.version;

        return { image, source: { kind: "release", package: packageId, version, image } };
    }

    /** Describe an image's revision: its dependencies and the states it requires. */
    static async describe(
        image: Digest,
        options: Pick<RevisionOptions, "space" | "blobs" | "known">,
    ): Promise<RevisionDescription> {
        // read the image's root and the builds of the installable packages the image has
        const { scope } = options.space.machine;
        const opened = await options.space.builds.image(image);
        const reader = await options.space.builds.contents(opened.root);
        const entries = await scope.span("destack.installation.describe.entries", {}, () =>
            BuildImage.entries(opened, (digest) => options.space.builds.get(digest)),
        );
        const requires = await InstallationTarget.#requires(reader, entries, options.space.machine);
        const root = BuildManifest.package(reader.manifest).id;
        const dependencies = await scope.span(
            "destack.installation.describe.dependencies",
            {},
            () => InstallationTarget.#dependencies(requires, root, options.space),
        );

        // log the packages the build requires and the installable ones among them
        const built = reader.manifest.package;
        scope.log.info("destack.installation.described", {
            [STATE_ATTRIBUTE]: `revision ${built.name}@${built.version}`,
            "destack.revision.requires": Object.keys(requires),
            "destack.revision.dependencies": dependencies.map((each) => each.package.name),
        });

        // describe the state each declaration requires: main's tables, an installation's release, a resource's own
        const required = new Map<string, JsonValue>();
        const tables = await scope.span("destack.installation.describe.tables", {}, () =>
            mainState(reader, options),
        );
        if (tables !== undefined) {
            required.set(MAIN_DATABASE, tables);
        }
        const declared = await scope.span("destack.installation.describe.states", {}, () =>
            declaredStates(reader, entries),
        );
        for (const [name, state] of declared) {
            required.set(name, state);
        }

        // take each state as a blob, keyed by its declaration
        const { crypto } = options.space.machine.environment;
        const states = await Promise.all(
            [...required].map(
                async ([name, state]) => [name, await BlobUpload.json(state, crypto)] as const,
            ),
        );

        // take the release and declarations the next upgrade plans from
        const read = await scope.span("destack.installation.describe.declarations", {}, () =>
            reader.declarations(),
        );
        const declarations = await BlobUpload.json(read, crypto);

        // store the states and declarations in one pack
        await options.blobs.put([...states.map(([, blob]) => blob), declarations]);

        return {
            dependencies,
            states: Object.fromEntries(states.map(([name, blob]) => [name, blob.digest])),
            release: built.version,
            declarations: declarations.digest,
        };
    }

    /** List the builds a space installs for an image's requirements, a protocol's by its server. */
    static async #dependencies(
        requires: Readonly<Record<string, DependencyRelease>>,
        root: PackageId,
        reading: Pick<Space, "machine" | "read">,
    ): Promise<PackageBuild[]> {
        // list the Destack builds other than the root's and the space's own packages
        const own = new Set<PackageId>(Object.values(BOOTSTRAP_PACKAGES).map((each) => each.id));
        const destack = Object.values(requires).flatMap((entry) =>
            entry.kind === "destack" && entry.package.id !== root && !own.has(entry.package.id)
                ? [{ package: entry.package, manifest: entry.manifest }]
                : [],
        );

        // read each build's description, types and server export
        const installable = await Promise.all(
            destack.map(async (built) => {
                // read whether it stores types in a space and serves them
                const dependency = await reading.read(built.package.id, built.manifest);
                const declared = await PackageDescription.of(dependency);
                const types = await ObjectDescription.read(dependency);
                const isServing = Object.values(dependency.manifest.outputs).some((output) =>
                    Object.hasOwn(output.exports, SERVER_EXPORT),
                );
                const isStoring =
                    declared !== undefined &&
                    types.some((type) => ObjectDescription.isInSpace(type));

                // take one that serves its types
                if (isStoring && isServing) {
                    return [built];
                }
                // take the build serving a protocol's types
                else if (isStoring) {
                    return [await InstallationTarget.#serving(built.package.id, reading)];
                }
                // skip a library
                else {
                    return [];
                }
            }),
        );

        // keep each build once, as several protocols may share a server
        return [...new Map(installable.flat().map((built) => [built.package.id, built])).values()];
    }

    /** Find the machine's release serving a protocol, failing for one none serves. */
    static async #serving(
        protocol: PackageId,
        reading: Pick<Space, "machine" | "read">,
    ): Promise<PackageBuild> {
        // read each release's description until one implements the protocol
        const { distribution, builds } = reading.machine;
        for (const each of [...distribution.releases.values(), ...distribution.builtins.values()]) {
            const { root } = await builds.image(each.image);
            const described = await PackageDescription.of(
                await reading.read(each.package.id, root),
            );
            if (described?.protocols.includes(protocol) === true) {
                return { package: each.package, manifest: root };
            }
        }

        throw InstallationError.of(
            "DEPENDENCY_BLOCKED",
            `cannot install protocol '${protocol}': no release of this machine serves it`,
        );
    }

    /** Read the builds of the packages a build requires, from its image or the machine. */
    static async #requires(
        reader: BuildReader,
        entries: Readonly<Record<string, DependencyRelease>>,
        machine: Pick<Machine, "builds" | "distribution">,
    ): Promise<Record<string, DependencyRelease>> {
        // index the machine's releases by package name
        const { distribution } = machine;
        const releases = new Map(
            [...distribution.releases.values(), ...distribution.builtins.values()].map(
                (each) => [each.package.name, each] as const,
            ),
        );

        // take each required package's build from the image, else from the machine's release
        const required = await Promise.all(
            Object.keys(reader.manifest.requires).map(async (name) => {
                const entry = entries[name];
                const distributed = releases.get(name);
                if (entry !== undefined) {
                    return [name, entry] as const;
                }
                // read the root build of the machine's release
                else if (distributed !== undefined) {
                    const { root } = await machine.builds.image(distributed.image);

                    return [
                        name,
                        { kind: "destack", package: distributed.package, manifest: root },
                    ] as const;
                }
                // refuse a requirement neither the image nor the machine has
                else {
                    throw InstallationError.of(
                        "DEPENDENCY_BLOCKED",
                        `cannot describe '${reader.manifest.package.name}': requires '${name}', which neither its image nor this machine has`,
                    );
                }
            }),
        );

        return Object.fromEntries(required);
    }

    /** Describe the call that records a build of it as a revision. */
    async revision(
        evaluated: { readonly id: Identifier<"build">; readonly image: Digest },
        described: RevisionDescription,
        bindings: readonly Binding[],
        requirements: readonly ResourceRequirement[],
        crypto: DigestCrypto,
    ) {
        return installationRevision.call("create", {
            ...installationRevision.in(this.row.scope),
            installation: installation.reference(this.row.scope, this.row.id),
            packageId: this.row.packageId,
            build: build.reference(this.row.scope, evaluated.id),
            dependencies: described.dependencies,
            states: described.states,
            release: described.release,
            declarations: described.declarations,
            bindings: [...bindings],
            requirements: [...requirements],
            generation: this.row.generation,
            digest: await InstallationRevision.digest(evaluated.image, bindings, crypto),
        });
    }

    /** Resolve the release or latest it follows to its version and image, none if unpublished. */
    release(
        reader: Pick<Snapshot, "read">,
    ): Promise<{ readonly version: string; readonly image: Digest } | undefined> {
        return selectedRelease(reader, this, this.space);
    }

    /** Read the image it runs, none for a host release the machine lacks. */
    image(digest: Digest): Digest | undefined {
        const { packageId } = this.row;
        const { machine } = this.space;

        return this.isDistribution
            ? machine.distribution.release(packageId)?.image
            : (machine.distribution.builtins.get(packageId)?.image ?? digest);
    }
}

/** Resolve what an installation follows to its build, none until built or pulled. */
async function selectBuild(
    snapshot: Pick<Snapshot, "read">,
    target: InstallationTarget,
    current: Build | undefined,
): Promise<SelectedBuild | undefined> {
    // read its version
    const installed = target.row;
    const row = installed;
    const options = { space: target.space };
    const { packageId } = installed;

    // take the release the machine provides for one following the distribution, reusing its current build
    if (target.isDistribution) {
        const { image } = options.space.machine.distribution.require(packageId);
        const source = current?.source;
        if (source?.kind === "release" && current !== undefined && Build.image(current) === image) {
            return { image, source, build: current.id };
        }
        if (!(await options.space.isPulled(image))) {
            return undefined;
        }
        const root = (await options.space.builds.image(image)).root;
        const version = (await options.space.builds.get(root)).package.version;

        return { image, source: { kind: "release", package: packageId, version, image } };
    }
    // leave a release to its pull, else take the build its source resolved to
    const { version } = installed;
    const named =
        installed.source.kind === "release" || version?.type !== "build"
            ? undefined
            : schema.identifier("build").parse(version.id);
    if (named === undefined) {
        return undefined;
    }
    // take the selected build once it succeeded, refusing one that failed
    else {
        const selected = await Build.get(snapshot, Installation.space(row), named);
        if (selected.state === "failed") {
            const { message } = present(selected.failure, `the failure of build '${selected.id}'`);
            throw InstallationError.of(
                "BUILD_BLOCKED",
                `cannot deploy build '${selected.id}' of '${installed.name}': failed: ${message}`,
            );
        }

        return selected.state === "succeeded"
            ? { image: Build.image(selected), source: selected.source, build: selected.id }
            : undefined;
    }
}

/** Resolve a followed release or latest to its version and image, none while unpublished. */
async function selectedRelease(
    snapshot: Pick<Snapshot, "read">,
    target: InstallationTarget,
    served: Pick<Space, "machine">,
): Promise<{ readonly version: string; readonly image: Digest } | undefined> {
    // resolve nothing for a source not published yet
    if (target.isPending) {
        return undefined;
    }

    // read the release it resolved to at its registry, with its image
    const { version, image } = await readRelease(served.machine, target.row);

    return { version, image };
}

/** The tables a build lists its package's types keep, by dialect, none for one without types. */
const ListedTables = schema.object({
    /** The SQLite table states. */
    sqlite: schema.array(TableState).default([]),
    /** The PostgreSQL table states. */
    postgresql: schema.array(TableState).default([]),
});

/** Read the tables a build keeps in the space's main database, followed ones included. */
async function mainState(
    reader: BuildReader,
    options: Pick<RevisionOptions, "space" | "known">,
): Promise<DatabaseState | undefined> {
    // read the tables its build lists of its own package
    const released = BuildManifest.package(reader.manifest);
    const listed = ListedTables.parse(await reader.tables());
    const isOwn = (state: TableState) => state.package.id === released.id;
    const own = {
        sqlite: listed.sqlite.filter(isOwn),
        postgresql: listed.postgresql.filter(isOwn),
    };

    // take the tables of the protocols it implements, for a package with tables of its own
    const description = await PackageDescription.of(reader);
    const protocols = description?.protocols ?? [];
    const isOwning = own.sqlite.length > 0 || own.postgresql.length > 0;
    const implemented = Table.affected(
        options.known
            .filter((type) => isOwning && protocols.includes(type.package.id))
            .filter((type) => type.storage === "durable" || type.storage === "events")
            .flatMap((type) => type.tables),
    );

    // take the tables of the types it follows, refusing a type this machine does not know
    const followed = (description?.follows ?? []).map((followedType) => {
        // find the type among those this machine knows
        const key = ObjectTypeReference.key(followedType);
        const type = options.known.find(
            (each) => ObjectTypeReference.key(each.typeReference) === key,
        );
        if (type === undefined) {
            throw InstallationError.of(
                "PACKAGE_INVALID",
                `package '${released.name}' is invalid: follows ${followedType.type} objects of '${followedType.packageId}', which this machine does not know`,
            );
        }

        return type;
    });
    const followedTables = Table.affected(followed.flatMap((type) => type.tables));

    // read the tables the space replicates already
    const { storage } = options.space.machine;
    const replicated = new Set([
        ...storage.replicated.map((table) => table[TABLE].sqlName),
        ...storage.main.replicated,
    ]);
    const isReplicated = (state: TableState) => replicated.has(state.table.name);

    // own the protocols' replicated tables, and replicate the followed tables the space lacks
    const described = DatabaseState.of([...implemented], { packages: protocols }).tables;
    const added = [...followedTables].filter((table) => !replicated.has(table[TABLE].sqlName));
    const replicas = DatabaseState.of(added, {
        replicated: new Set(added.map((table) => table[TABLE].sqlName)),
        packages: [...new Set(followed.map((type) => type.package.id))],
    }).tables;

    // list them beside its own, those the space replicates as it stores them, none for a build without tables
    const stored = (state: TableState, dialect: keyof typeof own) =>
        isReplicated(state) ? replicatedState(state, dialect) : state;
    const state = {
        sqlite: [
            ...own.sqlite.map((each) => stored(each, "sqlite")),
            ...described.sqlite.filter(isReplicated),
            ...replicas.sqlite,
        ],
        postgresql: [
            ...own.postgresql.map((each) => stored(each, "postgresql")),
            ...described.postgresql.filter(isReplicated),
            ...replicas.postgresql,
        ],
    };

    return state.sqlite.length === 0 && state.postgresql.length === 0
        ? undefined
        : { tables: state };
}

/** Describe the state each resource declaration of a build requires of its target, by name. */
async function declaredStates(
    reader: BuildReader,
    entries: Readonly<Record<string, DependencyRelease>>,
): Promise<Map<string, JsonValue>> {
    // read the build's resource declarations
    const own = BuildManifest.package(reader.manifest);
    const resources = (await reader.declarations())
        .filter((declaration) => declaration.provisioned === true)
        .map((declaration) => ({
            isInstallation: InstallationKind.has(declaration),
            ...ResourceDescription.catchall(schema.json()).parse(declaration.description),
        }));

    // record an installation's callee release
    const states = new Map<string, JsonValue>();
    for (const { name, isInstallation, spec, ...state } of resources) {
        // record the callee's version in the image
        if (isInstallation) {
            const callee = InstallationBindingSpec.parse(spec).package;
            const version =
                callee === own.id
                    ? own.version
                    : Object.values(entries).find(
                          (entry) => entry.kind === "destack" && entry.package.id === callee,
                      )?.package.version;
            if (version === undefined) {
                throw InstallationError.of(
                    "DEFINITION_INVALID",
                    `binding of installation '${name}' is invalid: the build binds it without requiring '${callee}'`,
                );
            }
            const recorded: InstallationBindingState = { release: Version.parse(version) };
            states.set(name, recorded);
        }
        // take the state another resource requires, none for a stateless one
        else if (Object.keys(state).length > 0) {
            states.set(name, state);
        }
    }

    return states;
}

/** Read the release an installation resolved to, at its registry. */
async function readRelease(
    machine: Machine,
    row: Pick<Installation, "packageId" | "version">,
): Promise<Release> {
    // read the resolved release at its home
    const resolved = present(row.version, `the release of ${row.packageId}`);
    const home = schema.identifier("space").parse(resolved.scope);
    const id = schema.identifier("release").parse(resolved.id);

    // read the release there as the machine
    const session = await machine.session();
    const registry = session.client(registryPackage, { partition: home, url: machine.directory });

    return await registry.release.get({ scope: home, id });
}
