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
    type InstallationRevisionSpec,
    type ResourceRequirement,
    type Resolution,
    DEPLOYED_CONDITION,
    PLANNED_CONDITION,
} from "@destack/installation/object";
import type { Machine } from "../machine/machine.ts";
import type { Space } from "../space/space.ts";
import type { ReleaseTypes } from "../space/database.ts";
import { BOOTSTRAP_PACKAGES, MAIN_DATABASE } from "@destack/installation/declare";
import { Key, TABLE } from "@destack/db";
import { type BlobStore, BlobUpload, type Snapshot } from "@destack/db/database";
import {
    claimTable,
    DURABLE_PUBLICATION,
    EVERY_SCOPE,
    InstallationBindingSpec,
    type InstallationBindingState,
    InstallationKind,
    InstallationSource,
    ObjectDescription,
    type ObjectQueryInput,
    type ObjectType,
    type Decision,
    type MethodCallOf,
    type Report,
    Shape,
} from "@destack/object";
import {
    type DependencyRelease,
    type graph,
    type PackageBuild,
    PackageId,
    type PackageVersion,
} from "@destack/package";
import { type BuildReader, BuildImage, BuildManifest } from "@destack/package/manifest";
import { Digest, type DigestCrypto, Identifier, present, schema, Version } from "@destack/schema";
import { ObjectReference, replicaKey, Scope, type Subject } from "@destack/sync";
import { channel, packageObject, type Release, release } from "@destack/registry/object";
import { principal } from "@destack/access";
import registryPackage from "@destack/registry/package";
import type { Binder } from "../resource/binding.ts";
import { Account, account, claim, space } from "@destack/account/object";
import { Failure } from "@destack/error";
import { InstallationError } from "@destack/installation/error";

/** The types a space follows a channel by: its package's claim, then the channel and its rows. */
const CHANNEL_TYPES: readonly ObjectType[] = [claim, channel, packageObject, release];

/** What targeting and describing revisions read: space, blobs and the known types. */
export interface RevisionOptions {
    /** The kinds of objects bindings target. */
    readonly binder: Binder;
    /** The space whose builds are read, through to its machine's builds and registries. */
    readonly space: Pick<
        Space,
        | "builds"
        | "database"
        | "machine"
        | "localRoot"
        | "root"
        | "store"
        | "runBuildExport"
        | "pull"
        | "read"
        | "exchange"
        | "isLoadable"
        | "author"
        | "runner"
        | "running"
        | "requested"
        | "requirements"
        | "meet"
        | "releases"
        | "reader"
        | "settings"
    >;
    /** The space's blobs, storing the states its revisions require. */
    readonly blobs: BlobStore;
}

/** A build chosen for an installation, with what its revision records of it. */
export interface ChosenBuild extends SelectedBuild, InstallationRevisionSpec {}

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

    /** Whether its last plan waited for the replica of the channel it follows. */
    get isWaitingForReplica(): boolean {
        return this.row.conditions[DEPLOYED_CONDITION]?.reason === "WaitingForReplica";
    }

    /** Report whether its last plan waited for another engine to run a release. */
    isWaitingForEngine(version: string): boolean {
        const { decision } = Installation.waitingForEngine(version, this.space.machine.destack);
        const planned = this.row.conditions[PLANNED_CONDITION];

        return planned?.reason === decision?.reason && planned?.message === decision?.message;
    }

    /** Report whether its machine's engine runs a release. */
    isRunnable({ engine }: Pick<Release, "engine">): boolean {
        return Version.meets(this.space.machine.destack, engine);
    }

    /** The report while a pinned or followed release waits to be published. */
    get wait(): Report | undefined {
        // read the pinned release or the followed channel of a pending source
        if (!this.isPending) {
            return undefined;
        }
        const { source } = this.row;
        const pinned = InstallationSource.pinned(source);
        const followed = InstallationSource.channel(source);

        // wait for the engine as planned
        const planned = this.row.conditions[PLANNED_CONDITION];
        if (planned?.reason === "WaitingForEngine") {
            return Installation.waiting("WaitingForEngine", planned.message);
        }
        // wait for the pinned release
        else if (pinned !== undefined) {
            return Installation.waitingForRelease(pinned);
        }
        // wait for the followed channel's replica, as the last plan did
        else if (this.isWaitingForReplica && followed !== undefined) {
            return Installation.waitingForReplica(followed);
        }
        // wait for the followed channel's first release
        else if (followed !== undefined) {
            return Installation.waitingForChannel(followed);
        }
        // leave a build or checkout source to its own waits
        else {
            return undefined;
        }
    }

    /** The span attributes of a reconcile step: the space and the installation. */
    get attributes() {
        return { "destack.space.id": this.row.scope, "destack.id": this.row.id };
    }

    /** Shape a followed channel at the universe, with the claim naming its package's publisher. */
    static universeShape(row: Installation, host: Subject): Shape | undefined {
        const name = InstallationSource.channel(row.source);

        return name === undefined
            ? undefined
            : {
                  scope: Scope.universe.id,
                  subject: host,
                  queries: [
                      claim.query({ scope: EVERY_SCOPE, where: { objectId: row.packageId } }),
                      InstallationTarget.#channelQuery(row.packageId, name),
                  ],
              };
    }

    /** Shape a followed channel at its publisher's home, absent while the universe has it. */
    static async homeShape(
        row: Installation,
        host: Subject,
        view: Pick<Snapshot, "read">,
    ): Promise<Shape | undefined> {
        // read the active claim of a followed channel's package
        const { packageId } = row;
        const name = InstallationSource.channel(row.source);
        if (name === undefined) {
            return undefined;
        }
        const claimed = await view.read(claimTable).findFirst({
            where: { objectId: packageId, state: "active" },
        });
        if (claimed === undefined) {
            return undefined;
        }

        // read whether the universe sent the channel
        const found = await view.read(channel.table).findFirst({
            where: { parent: { id: packageId }, name },
        });
        const sent =
            found === undefined
                ? undefined
                : await view.read(replicaKey).findFirst({
                      where: {
                          name: Shape.replicaName(DURABLE_PUBLICATION, host),
                          scope: Scope.universe.id,
                          table: channel.table[TABLE].sqlName,
                          key: Key.name(channel.table, found),
                      },
                  });

        return sent === undefined
            ? {
                  scope: Account.home(account.identifier(claimed.owner)),
                  queries: [InstallationTarget.#channelQuery(packageId, name)],
              }
            : undefined;
    }

    /** Query a package's channel with the package and release its row requires. */
    static #channelQuery(packageId: PackageId, name: string): ObjectQueryInput {
        return channel.query({
            scope: EVERY_SCOPE,
            where: { parent: { id: packageId }, name },
            with: { parent: true, release: true },
        });
    }

    /** Report whether the space read what its source follows, or was refused it. */
    async isSynced(): Promise<boolean> {
        // require each answered, as a refused one sends nothing more
        const { database, machine } = this.space;
        const isAnswered = async (shape: Shape | undefined) =>
            shape === undefined ||
            (await Shape.isReady(database, shape, CHANNEL_TYPES).catch((error: unknown) => {
                if (!Failure.isRefusal(error)) {
                    throw error;
                }

                return true;
            }));

        // require the channel at the universe, then at the publisher's home while the universe lacks it
        const host = principal.machine.reference(Scope.universe.id, machine.id);

        return (
            (await isAnswered(InstallationTarget.universeShape(this.row, host))) &&
            (await isAnswered(
                await InstallationTarget.homeShape(this.row, host, database.snapshot()),
            ))
        );
    }

    /** Read the latest release of its channel from the space's replica. */
    async latestRelease(reader: Pick<Snapshot, "read">): Promise<Release | undefined> {
        // read the channel it follows
        const { source, packageId } = this.row;
        const found =
            source.kind === "channel"
                ? await reader.read(channel.table).findFirst({
                      where: { parent: { id: packageId }, name: source.channel },
                  })
                : undefined;

        // read the release replicated beside it
        return found === undefined
            ? undefined
            : await reader.read(release.table).findFirst({
                  where: { scope: found.scope, id: found.release.id },
              });
    }

    /** Resolve the row its source names. */
    async resolve(reader: Pick<Snapshot, "read">): Promise<{
        /** The installation at the resolved row, absent while unbuilt. */
        readonly target: InstallationTarget | undefined;
        /** The wait for an engine that runs the selected release. */
        readonly waiting: Report | undefined;
    }> {
        // keep a resolved row, resolving a moving source again
        const { source, packageId, scope } = this.row;
        const isMoving = source.kind === "channel" || source.kind === "checkout";
        if (!this.isPending && !isMoving) {
            return { target: this, waiting: undefined };
        }

        // resolve a release
        let version: ObjectReference | undefined;
        let waiting: Report | undefined;
        if (source.kind === "release" || source.kind === "channel") {
            const selected =
                source.kind === "release"
                    ? await this.space.machine.cache.release(packageId, source)
                    : await this.latestRelease(reader);

            // stay on the current release until the engine runs the next
            if (selected !== undefined && !this.isRunnable(selected)) {
                const { destack } = this.space.machine;
                waiting = Installation.waitingForEngine(selected.version, destack);
                version = this.version;
            }
            // take the selected release
            else if (selected !== undefined) {
                version = release.reference(selected.scope, selected.id);
            }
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

        // take it at the resolved row
        const target =
            version === undefined
                ? undefined
                : new InstallationTarget({ ...this.row, version }, this.space);

        return { target, waiting };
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
        call: MethodCallOf<typeof installation, "reconcile">,
        resolved: InstallationTarget | undefined,
        prepared: Pick<Resolution, "isSynced" | "waiting">,
        pending: Record<string, unknown> = {},
    ): Promise<Installation | undefined> {
        // wait while the source names nothing yet
        if (resolved === undefined) {
            const { source } = this.row;
            const pinned = InstallationSource.pinned(source);
            let waiting: Report;
            // wait for an engine that runs the release
            if (prepared.waiting !== null) {
                waiting = { decision: prepared.waiting };
            }
            // wait for a pinned release
            else if (pinned !== undefined) {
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
            // wait for the followed channel's replica, then for its first release
            else {
                const followed = present(InstallationSource.channel(source), "a followed channel");
                waiting = prepared.isSynced
                    ? Installation.waitingForChannel(followed)
                    : Installation.waitingForReplica(followed);
            }
            const fields = { ...pending, ...waiting.fields };
            await call.observe(
                installation,
                this.row,
                { ...waiting, ...(Object.keys(fields).length > 0 ? { fields } : {}) },
                DEPLOYED_CONDITION,
            );

            return undefined;
        }
        // defer recording a newly resolved row into the target observe
        const isMoved = resolved.row.version?.id !== this.row.version?.id;
        if (isMoved) {
            pending["version"] = resolved.version;
        }

        return resolved.row;
    }

    /** Report whether it targets the build its version names, by its space's rows. */
    async isCurrent(reader: Pick<Snapshot, "read">): Promise<boolean> {
        // follow nothing without a targeted build
        const current =
            this.row.desired === null
                ? undefined
                : await InstallationRevision.build(reader, this.row.desired.id);
        if (current === undefined) {
            return false;
        }
        const released = current.source.kind === "release" ? current.source.version : undefined;

        // compare its pinned release directly, or its channel release from the space's replicated row
        if (this.row.source.kind === "release") {
            return this.row.source.version === released;
        } else if (this.row.source.kind === "channel") {
            const local = await readLocalRelease(reader, this.row);

            return local !== undefined && local.version === released;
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
        describing: Pick<RevisionOptions, "blobs">,
    ): Promise<ChosenBuild | undefined> {
        // read the build its targeted revision evaluates
        const revision =
            this.row.desired === null
                ? undefined
                : await reader
                      .read(installationRevision.table)
                      .findFirst({ where: { id: this.row.desired.id } });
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
        if (chosen === undefined || !(await this.space.isLoadable(chosen.image))) {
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

    /** Find the space's recorded build for a release or channel, none before pull. */
    async recordedBuild(
        reader: Pick<Snapshot, "read">,
        builds?: readonly Build[],
    ): Promise<Build | undefined> {
        // resolve the release version locally from the pin or replicated channel row
        const { source, packageId } = this.row;
        const version =
            source.kind === "release"
                ? source.version
                : source.kind === "channel"
                  ? (await this.latestRelease(reader))?.version
                  : undefined;

        return version === undefined
            ? undefined
            : await Build.findRelease(
                  reader,
                  Installation.space(this.row),
                  packageId,
                  version,
                  builds,
              );
    }

    /** Report whether this installation's target build is already loadable on the machine. */
    async isLocallyLoadable(
        reader: Pick<Snapshot, "read">,
        builds?: readonly Build[],
    ): Promise<boolean> {
        // leave removed installations and local build or checkout sources to plan directly
        const { source, packageId } = this.row;
        if (this.row.deletedAt !== null || source.kind === "checkout" || source.kind === "build") {
            return true;
        }
        // check the distribution's release image locally
        if (source.kind === "distribution") {
            const shipped = this.space.machine.distribution.release(packageId);

            return shipped === undefined || (await this.space.isLoadable(shipped.image));
        }
        // allow an unpublished channel or one waiting on an engine when its current build is loadable
        if (source.kind === "channel") {
            const followed = await this.latestRelease(reader);
            if (followed === undefined) {
                return true;
            }
            if (!this.isRunnable(followed)) {
                if (this.row.desired === null) {
                    return true;
                }
                const desired = await InstallationRevision.build(reader, this.row.desired.id);

                return await this.space.isLoadable(desired.image);
            }
        }

        // check the recorded build for a pinned release or runnable channel
        const built = await this.recordedBuild(reader, builds);

        return built !== undefined && (await this.space.isLoadable(Build.image(built)));
    }

    /** Pull the release it follows onto the machine, reporting any engine wait. */
    async pull(
        reader: Pick<Snapshot, "read">,
        releases?: Map<string, Release>,
    ): Promise<{
        /** The pulled release image to record as a space build, null when already local. */
        readonly image: Digest | null;
        /** Whether this pass downloaded an image onto the machine. */
        readonly isPulled: boolean;
        /** The wait for an engine that runs the selected release, null for none. */
        readonly waiting: Decision | null;
    }> {
        // resolve the row its source names and pull a release it follows onto the machine
        const { target: resolved, waiting } = await this.resolve(reader);
        const pulled =
            resolved === undefined
                ? undefined
                : await this.space.machine.scope.span(
                      "destack.installation.pull",
                      this.attributes,
                      () => resolved.#pullRelease(reader, releases),
                  );

        // pull the build it stays on, as the distribution replaces its own
        let didPullCurrent = false;
        if (pulled === undefined && !this.isDistribution && this.row.desired !== null) {
            const desired = await InstallationRevision.build(reader, this.row.desired.id);
            if (desired !== undefined && !(await this.space.isLoadable(desired.image))) {
                await this.space.pull(this.row.packageId, desired.image);
                didPullCurrent = true;
            }
        }

        // report an unpublished pinned release, or keep staying on a running release true while reporting the engine wait
        const unresolved =
            resolved === undefined && waiting === undefined && this.row.source.kind === "release"
                ? Installation.waitingForRelease(this.row.source.version).decision
                : undefined;
        const decision =
            waiting?.decision === undefined
                ? (unresolved ?? null)
                : resolved === undefined
                  ? waiting.decision
                  : { ...waiting.decision, status: "true" as const };

        return {
            image: pulled?.image ?? null,
            isPulled: pulled !== undefined || didPullCurrent,
            waiting: decision,
        };
    }

    /** Pull the release a resolved target follows, none before its package has a release. */
    async #pullRelease(
        reader: Pick<Snapshot, "read">,
        releases?: Map<string, Release>,
    ): Promise<SelectedBuild | undefined> {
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

        // leave a removed installation whose package the distribution no longer ships
        const { cache, distribution } = this.space.machine;
        const isShipped = distribution.release(packageId) !== undefined;
        if (this.isDistribution && installed.deletedAt !== null && !isShipped) {
            return undefined;
        }

        // leave a distribution's release already on the machine
        const shipped = this.isDistribution ? cache.require(packageId) : undefined;
        if (shipped !== undefined && (await this.space.isLoadable(shipped.image))) {
            return undefined;
        }

        // leave a channel's release while it is still the targeted one and the machine holds its image
        const current =
            this.row.desired === null
                ? undefined
                : await InstallationRevision.build(reader, this.row.desired.id);
        const remote =
            shipped === undefined && !this.isPending
                ? await readRelease(reader, this.space.machine, this.row, releases)
                : undefined;
        const followed = installed.source.kind === "channel" ? remote?.version : undefined;
        if (
            followed !== undefined &&
            current?.source.kind === "release" &&
            current.source.version === followed &&
            (await this.space.isLoadable(current.source.image))
        ) {
            return undefined;
        }

        // resolve the distribution's release, or its release or channel's at its registry
        const resolved =
            shipped ??
            (remote === undefined ? undefined : { version: remote.version, image: remote.image });
        if (resolved === undefined) {
            return undefined;
        }

        // pull its image onto the machine, passing the current one only when it is still loadable
        const { image } = resolved;
        const has =
            current?.source.kind === "release" &&
            (await this.space.isLoadable(current.source.image))
                ? [{ kind: "image" as const, digest: current.source.image }]
                : [];
        const pulled = await this.space.pull(packageId, image, has);
        const version = (await this.space.builds.get(pulled.root)).package.version;

        return { image, source: { kind: "release", package: packageId, version, image } };
    }

    /** Describe an image's revision: its dependencies and the states it requires. */
    static async describe(
        image: Digest,
        options: Pick<RevisionOptions, "space" | "blobs">,
    ): Promise<InstallationRevisionSpec> {
        // verify this space holds the image before consulting the isolate-shared revision cache
        const opened = await options.space.builds.image(image);
        const described = await options.space.machine.cache.image(image).revision(async () => {
            // read the image's root and the builds of the installable packages the root requires
            const { scope } = options.space.machine;
            const reader = await options.space.builds.contents(opened.root);
            const requires = await scope.span("destack.installation.describe.requires", {}, () =>
                InstallationTarget.#requires(reader, opened, options.space),
            );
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

            // take the release and declarations the next upgrade plans from
            const { crypto } = options.space.machine.environment;
            const read = await scope.span("destack.installation.describe.declarations", {}, () =>
                reader.declarations(),
            );
            const declarations = await BlobUpload.json(read, crypto);

            // collect the state blobs of main, the resources and the installation bindings as bytes
            const states = new Map<string, BlobUpload>();
            const stored = await scope.span("destack.installation.describe.types", {}, () =>
                releaseTypes(reader, image, options),
            );
            if (stored !== undefined) {
                states.set(MAIN_DATABASE, await BlobUpload.json(stored, crypto));
            }
            for (const [name, file] of Object.entries(reader.manifest.lists.states)) {
                states.set(name, await BlobUpload.bytes(await reader.load(file.path), crypto));
            }
            const bindings = await scope.span("destack.installation.describe.states", {}, () =>
                installationStates(read, BuildManifest.package(reader.manifest), requires, crypto),
            );
            for (const [name, blob] of bindings) {
                states.set(name, blob);
            }

            return {
                dependencies,
                states: [...states],
                release: built.version,
                declarations,
            };
        });

        // store the states and declarations in this space's blob store in one pack
        await options.blobs.put([
            ...described.states.map(([, blob]) => blob),
            described.declarations,
        ]);

        return {
            dependencies: described.dependencies,
            states: Object.fromEntries(described.states.map(([name, blob]) => [name, blob.digest])),
            release: described.release,
            declarations: described.declarations.digest,
        };
    }

    /** List the installable builds an image requires, a protocol's by its implementing server. */
    static async dependencies(
        image: Digest,
        reading: Pick<Space, "builds" | "machine" | "read">,
    ): Promise<PackageBuild[]> {
        // verify this space holds the image before consulting the isolate-shared cache
        const opened = await reading.builds.image(image);

        return await reading.machine.cache.image(image).dependencies(async () => {
            // read the image's root and resolve its installable Destack dependencies from direct links
            const reader = await reading.builds.contents(opened.root);
            const requires = await InstallationTarget.#requires(reader, opened, reading);
            const root = BuildManifest.package(reader.manifest).id;

            return await InstallationTarget.#dependencies(requires, root, reading);
        });
    }

    /** List the builds a space installs for an image's requirements, a protocol's by its server. */
    static async #dependencies(
        requires: Readonly<Record<string, DependencyRelease>>,
        root: PackageId,
        reading: Pick<Space, "machine" | "read">,
    ): Promise<PackageBuild[]> {
        // list the Destack builds other than the space's own packages
        const own = new Set<PackageId>(Object.values(BOOTSTRAP_PACKAGES).map((each) => each.id));
        const destack = Object.values(requires).flatMap((entry) =>
            entry.kind === "destack" && !own.has(entry.package.id)
                ? [{ package: entry.package, manifest: entry.manifest }]
                : [],
        );

        // resolve each required build once on the machine, keeping one build per package
        const resolved = await Promise.all(
            destack.map((built) =>
                reading.machine.cache.dependency(built, () =>
                    reading.read(built.package.id, built.manifest),
                ),
            ),
        );
        // keep one build per package, leaving out the root
        const installable = resolved
            .filter((built) => built !== undefined)
            .filter((built) => built.package.id !== root);

        return [...new Map(installable.map((built) => [built.package.id, built])).values()];
    }

    /** Read the builds of the packages a build requires, from its image's links or the machine. */
    static async #requires(
        reader: BuildReader,
        opened: BuildImage,
        reading: Pick<Space, "builds" | "machine">,
    ): Promise<Record<string, DependencyRelease>> {
        // index the machine's releases by package name and read the root build's direct links
        const { distribution } = reading.machine;
        const links = BuildImage.links(opened, opened.root);
        const releases = new Map(
            [...distribution.releases.values()].map((each) => [each.package.name, each] as const),
        );

        // take each required package's build from its direct link, else from the machine's release
        const required = await Promise.all(
            Object.keys(reader.manifest.requires).map(async (name) => {
                const linked = links[name];
                const distributed = releases.get(name);
                if (linked !== undefined) {
                    const { package: built } = await reading.builds.get(linked);
                    const entry: DependencyRelease =
                        "id" in built
                            ? { kind: "destack", package: built, manifest: linked }
                            : { kind: "npm", package: built, manifest: linked };

                    return [name, entry] as const;
                }
                // read the root build of the machine's release
                else if (distributed !== undefined) {
                    const { root } = await reading.builds.image(distributed.image);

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
        described: InstallationRevisionSpec,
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
        const { image } = options.space.machine.cache.require(packageId);
        const source = current?.source;
        if (source?.kind === "release" && current !== undefined && Build.image(current) === image) {
            return { image, source, build: current.id };
        }
        if (!(await options.space.isLoadable(image))) {
            return undefined;
        }
        const root = (await options.space.builds.image(image)).root;
        const version = (await options.space.builds.get(root)).package.version;

        return { image, source: { kind: "release", package: packageId, version, image } };
    }
    // take a pinned release or followed channel's recorded build locally, without calling the registry
    if (installed.source.kind === "release" || installed.source.kind === "channel") {
        const recorded = await target.recordedBuild(snapshot);

        return recorded === undefined
            ? undefined
            : { image: Build.image(recorded), source: recorded.source, build: recorded.id };
    }
    // take the checkout build its source resolved to
    const { version } = installed;
    const named =
        version?.type !== "build" ? undefined : schema.identifier("build").parse(version.id);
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
    releases?: Map<string, Release>,
): Promise<{ readonly version: string; readonly image: Digest } | undefined> {
    // resolve nothing for a source not published yet
    if (target.isPending) {
        return undefined;
    }

    // read the release it resolved to from the space's copy first, then its registry
    const { version, image } = await readRelease(snapshot, served.machine, target.row, releases);

    return { version, image };
}

/** Describe what a build with stored types requires of its space's main database. */
async function releaseTypes(
    reader: BuildReader,
    image: Digest,
    options: Pick<RevisionOptions, "space">,
): Promise<ReleaseTypes | undefined> {
    // read the package's own types
    const { id } = BuildManifest.package(reader.manifest);
    const own = await ObjectDescription.read(reader);
    if (!own.some((each) => ObjectDescription.isStored(each))) {
        return undefined;
    }

    // add the types of other packages they refer to
    const types = await options.space.machine.cache.referenced(image, own, options.space.builds);

    return { packageId: id, protocols: [...(reader.manifest.protocols ?? [])], types };
}

/** Describe the callee release blob each installation binding of a build requires, by name. */
async function installationStates(
    declarations: readonly graph.Declaration[],
    own: PackageVersion,
    requires: Readonly<Record<string, DependencyRelease>>,
    crypto: DigestCrypto,
): Promise<Map<string, BlobUpload>> {
    // record the callee's version in the image for each installation binding
    const states = new Map<string, BlobUpload>();
    for (const declaration of declarations) {
        if (declaration.provisioned === true && InstallationKind.has(declaration)) {
            const { name, spec } = declaration.description;
            const binding = schema.string().parse(name);
            const callee = InstallationBindingSpec.parse(spec).package;
            const version =
                callee === own.id
                    ? own.version
                    : Object.values(requires).find(
                          (entry) => entry.kind === "destack" && entry.package.id === callee,
                      )?.package.version;
            if (version === undefined) {
                throw InstallationError.of(
                    "DEFINITION_INVALID",
                    `binding of installation '${binding}' is invalid: the build binds it without requiring '${callee}'`,
                );
            }
            const recorded: InstallationBindingState = { release: Version.parse(version) };
            states.set(binding, await BlobUpload.json(recorded, crypto));
        }
    }

    return states;
}

/** Read the release an installation resolved to from the space's replicated rows. */
async function readLocalRelease(
    reader: Pick<Snapshot, "read">,
    row: Pick<Installation, "packageId" | "version">,
): Promise<Release | undefined> {
    // read the resolved release row from the space's local table
    const resolved = present(row.version, `the release of ${row.packageId}`);
    const home = schema.identifier("space").parse(resolved.scope);
    const id = schema.identifier("release").parse(resolved.id);

    return await reader.read(release.table).findFirst({ where: { scope: home, id } });
}

/** Read the release an installation resolved to, preferring the space's replicated copy. */
async function readRelease(
    reader: Pick<Snapshot, "read">,
    machine: Machine,
    row: Pick<Installation, "packageId" | "version">,
    releases?: Map<string, Release>,
): Promise<Release> {
    // reuse a fetch already made in this pass, else read the space's replicated release row
    const resolved = present(row.version, `the release of ${row.packageId}`);
    const home = schema.identifier("space").parse(resolved.scope);
    const id = schema.identifier("release").parse(resolved.id);
    const key = `${home}:${id}`;
    const existing = releases?.get(key);
    if (existing !== undefined) {
        return existing;
    }
    const local = await readLocalRelease(reader, row);
    if (local !== undefined) {
        releases?.set(key, local);

        return local;
    }

    // fall back to the release's registry only when the space lacks the row
    const session = await machine.session();
    const registry = session.client(registryPackage, {
        partition: home,
        url: machine.directory,
    });
    const fetched = await registry.release.get({ scope: home, id });
    releases?.set(key, fetched);

    return fetched;
}
