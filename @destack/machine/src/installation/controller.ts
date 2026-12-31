import {
    DEPLOYED_CONDITION,
    DEPLOY_CONTROLLER,
    PLANNED_CONDITION,
    PLAN_CONTROLLER,
    PULLED_CONDITION,
    installation,
    Build,
    Deployment,
    deployment,
    InstallationRevision,
    installationRevision,
    type InstallationRevisionSpec,
    instance,
    Installation,
    type InstallationImage,
    type InstallationInputs,
    InstallationWait,
    type PackageRequirement,
    type ResourceRequirement,
    InstallationPresentation,
} from "@destack/installation/object";
import * as stackObject from "@destack/installation/object";
import { type ChosenBuild, InstallationTarget } from "./target.ts";
import { account, placement, space } from "@destack/account/object";
import { channel } from "@destack/registry/object";
import { principal } from "@destack/access";
import { STATE_ATTRIBUTE } from "@destack/environment";
import {
    claimTable,
    DURABLE_PUBLICATION,
    ObjectController,
    type Decision,
    type FeatureReference,
    type ObjectReconciliation,
    ObjectType,
    Report,
    type RowShape,
    Shape,
    InstallationBindingSpec,
    InstallationKind,
    type MethodCall,
    type MethodCallOf,
    HANDLER_KIND,
    OBJECT_KIND,
    PACKAGE_KIND,
    PackageDescription,
    RelationGraph,
    SYNCED,
    AWAITING_APPROVAL,
} from "@destack/object";
import { KNOWN_TYPES } from "@destack/installation/stack";
import { ObjectTypeReference, replicaKey, Scope, type Subject } from "@destack/sync";
import { Setting } from "@destack/setting";
import { SettingValue } from "@destack/setting/object";
import { DeclarationReference } from "@destack/package/declare";
import { Condition, DatabaseKind, TABLE } from "@destack/db";
import { ENGINE_TYPES, ReleaseTypes } from "../space/database.ts";
import type { Reconciliation, Snapshot, Watch } from "@destack/db/database";
import { type ObjectStore } from "@destack/object/server";
import { grantRequest, ResourceState } from "@destack/object";
import { setting } from "@destack/setting/object";
import { Entitlement } from "@destack/finance/object";
import { Database, database } from "@destack/installation/object";
import type { Space } from "../space/space.ts";
import type { Binder } from "../resource/binding.ts";
import {
    HOST_SANDBOX,
    Sandbox,
    DeclarationName,
    DirectoryGrant,
    graph,
    PackageDefinition,
    PackageId,
    type DependencyRelease,
} from "@destack/package";
import { type BuildReader, BuildImage, BuildManifest } from "@destack/package/manifest";
import { HOST_RUNTIME } from "@destack/package/runtime";
import { Address, Plan, ResourceDescription, Upgrade, Vocabulary } from "@destack/resource";
import {
    canonicalize,
    Digest,
    type DigestCrypto,
    type Identifier,
    nth,
    present,
    schema,
    Version,
} from "@destack/schema";
import type { FamilyError } from "@destack/error";
import { InstallationError, type InstallationReason } from "@destack/installation/error";
import { ResourceError, UnreachablePlan } from "@destack/resource/error";
import { Rollout } from "./rollout.ts";
import { Failure } from "@destack/error";
import type { TelemetryScope } from "@destack/telemetry";
import type { PlanWait } from "@destack/object/server";
import { BOOTSTRAP_PACKAGES, MAIN_DATABASE } from "@destack/installation/declare";
import { InstallationAccess } from "./access.ts";
import type { InstallationOptions } from "./installation.ts";

/** Match installations following a release channel. */
const CHANNEL_INSTALLATIONS = () => ({ "source.kind": "channel" });

/** The description of a declaration of a kind other than resource: its name and specification. */
const OtherDescription = schema.object({ name: DeclarationName }).catchall(schema.json());

/** What a revision deploys: its build, workloads, replaced deployments and requirements. */
interface DeploymentPlan {
    /** The revision's image. */
    readonly image: Digest;
    /** The revision's build. */
    readonly build: BuildReader;
    /** The workloads the machine runs. */
    readonly workloads: readonly BuildWorkload[];
    /** The workloads deployed anew. */
    readonly fresh: readonly BuildWorkload[];
    /** The active deployments the fresh ones replace. */
    readonly replaced: readonly Deployment[];
    /** The declarations the installation's workloads bind. */
    readonly requirements: readonly ResourceRequirement[];
    /** The package its build declares: requests and capabilities, absent for workloads alone. */
    readonly description: PackageDescription | undefined;
}

/** The releases a deployment plan runs and calls. */
interface Releases {
    /** The release the build serves and the oldest caller release its package serves. */
    readonly served: Awaited<ReturnType<typeof servedRelease>>;
}

/** One workload of a build's server output. */
interface BuildWorkload {
    /** The output with it. */
    readonly output: string;
    /** The package-local workload name. */
    readonly name: string;
    /** The output's runtime, or the machine's process for a server the store runs. */
    readonly runtime: typeof HOST_RUNTIME;
    /** The workload's description, with the sandbox it runs with. */
    readonly description: (typeof deployment.table.$inferSelect)["description"];
    /** The directories its `fs` capability runs with, none without the capability. */
    readonly directories: readonly DirectoryGrant[];
}

/** The inputs a deploy applies, each of which makes it stale once it moves. */
const INSTALLATION_INPUTS = ["machine", "image", "features", "requirements"] as const;

/** What makes a live installation's deploy stale. */
type Staleness =
    | (typeof INSTALLATION_INPUTS)[number]
    | "deleted"
    | "unapplied"
    | "unpulled"
    | "generation"
    | "entitlement";

/** What an installation's grant waits for: the packages it requires or takes types from. */
interface Ungranted {
    /** The wait from its deploy condition. */
    readonly message: string;
    /** The packages it requires that the space does not serve yet. */
    readonly required: readonly PackageId[];
    /** The packages of the types it grants that the space does not know yet. */
    readonly granted: readonly PackageId[];
}

/** A call pulling, planning or deploying an installation. */
type InstallationCall =
    | MethodCallOf<typeof installation, "pull">
    | MethodCallOf<typeof installation, "reconcile">
    | MethodCallOf<typeof installation, "deploy">;

/** Why an application refuses to deploy a build, the lasting failure its Synced records. */
type Refusal = FamilyError<InstallationReason>;

/** One snapshot of a space's installations, desired revisions and builds for a reconcile pass. */
export interface InstallationState {
    /** The snapshot these rows were read from. */
    readonly snapshot: Pick<Snapshot, "read">;
    /** Every installation row in the space. */
    readonly rows: readonly Installation[];
    /** The targeted revisions of those installations, by identifier. */
    readonly revisions: ReadonlyMap<string, InstallationRevision>;
    /** The builds those revisions target, by identifier. */
    readonly builds: ReadonlyMap<string, Build>;
}

/** The controller of an installation: it follows the installation's releases and deploys them. */
export class InstallationController {
    /** The application's installation. */
    readonly #target: Installation;
    /** What the machine follows releases and deploys with. */
    readonly #options: InstallationOptions;

    /** Reconcile or deploy an installation with the machine's options. */
    constructor(target: Installation, options: InstallationOptions) {
        this.#target = target;
        this.#options = options;
    }

    /** Run a step of the installation's reconcile in a span of its space and installation. */
    #span<Result>(step: string, work: () => Promise<Result>): Promise<Result> {
        return this.#options.space.machine.scope.span(
            `destack.installation.${step}`,
            new InstallationTarget(this.#target, this.#options.space).attributes,
            work,
        );
    }

    /** Target the revision of the build it runs, or answer its wait for an approval. */
    async reconcile(
        call: InstallationCall,
        requested: Identifier<"build"> | undefined,
        pending: Record<string, unknown> = {},
    ): Promise<Report | undefined> {
        return await this.#span("target", () => this.target(call, requested, pending));
    }

    /** Establish its revision's types and deploy it. */
    async deploy(call: InstallationCall): Promise<void> {
        // read the targeted revision and its build once for establish and deploy
        const target = this.#target;
        const revision =
            target.desired === null
                ? undefined
                : await call
                      .read(installationRevision.table)
                      .findFirst({ where: { id: target.desired.id } });
        const image =
            target.deletedAt === null && revision !== undefined
                ? (
                      await Build.require(
                          { read: (table) => call.read(table) },
                          revision.scope,
                          revision.build.id,
                      )
                  ).image
                : undefined;

        // establish the types its revision declares, before a server of the space serves them
        const isUnserved =
            image !== undefined && revision !== undefined && target.current?.id !== revision.id;
        await this.#span("establish", async () => {
            const images =
                isUnserved && (await this.#options.space.isLoadable(image)) ? [image] : [];
            await InstallationController.#establishImages(call, images, this.#options);
        });

        // deploy the revision it targets now
        await this.#span("deploy", () => this.#deployRevision(call, revision, image));
    }

    /** Follow each installation's channel: at the universe, else at its publisher's home. */
    static channelShapes(host: Subject): readonly RowShape[] {
        return [
            // follow the channel and its package's claim at the universe as the host
            Shape.per(installation, {
                parameters: async () => undefined,
                where: CHANNEL_INSTALLATIONS,
                shape: async (row) => InstallationTarget.universeShape(row, host),
            }),
            // follow a channel the universe lacks at the publisher's home
            Shape.per(installation, {
                parameters: async () => undefined,
                reads: [claimTable, channel.table, replicaKey],
                where: CHANNEL_INSTALLATIONS,
                shape: async (row, _parameters, view) =>
                    await InstallationTarget.homeShape(row, host, view),
            }),
        ];
    }

    /** List the watches that wake a primary space's reconcile pass. */
    static watches(served: Space, binder: Binder): Watch[] {
        const sameSpace = { on: { scope: "scope" } };

        return [
            // installations of this space: spec, target, applied state, approvals and removal
            {
                table: installation.table,
                fields: [
                    "generation",
                    "deletedAt",
                    "desiredId",
                    "currentId",
                    `conditions.${PULLED_CONDITION}`,
                    `conditions.${PLANNED_CONDITION}`,
                    `conditions.${DEPLOYED_CONDITION}`,
                    "approvedPlan",
                ],
                ...sameSpace,
            },
            // deployments of this space as workloads start, drain or retire
            {
                table: deployment.table,
                fields: ["status", "installationRevisionId"],
                ...sameSpace,
            },
            // grant requests for installation rollouts in this space
            { table: grantRequest.table, fields: ["state"], ...sameSpace },
            // every bindable resource in this space, including databases
            ...binder.watches().map((watch) => ({ ...watch, ...sameSpace })),
            // channels and builds that installations follow
            { table: channel.table, fields: ["releaseId"], isListing: true },
            // the replicas those channels and their packages' claims arrive in
            ...[
                principal.machine.reference(Scope.universe.id, served.machine.id),
                undefined,
            ].flatMap((subject) => Shape.watches(DURABLE_PUBLICATION, subject)),
            {
                table: stackObject.build.table,
                where: { state: { in: ["succeeded", "failed"] } },
                fields: ["state"],
                ...sameSpace,
            },
            // space row, placement, settings and account entitlements
            {
                table: space.table,
                fields: ["scope"],
                where: { id: served.id },
                on: { scope: "id" },
            },
            {
                table: placement.table,
                fields: ["machineId", "targetId", "status", "epoch"],
                where: { spaceId: served.id },
                on: { scope: "spaceId" },
            },
            { table: setting.table, fields: ["value"], ...sameSpace },
            ...Entitlement.watches.map(({ on: _on, ...watch }) => ({ ...watch, isListing: true })),
        ].map((watch) => ({ ...watch, isObserving: true }));
    }

    /** List the watches that wake per-installation pulls when followed channels move. */
    static pullWatches(served: Space): Watch[] {
        return [
            {
                table: Scope.table,
                fields: ["suspendedAt"],
                where: { scope: served.id },
                isListing: true,
            },
            { table: channel.table, fields: ["releaseId"], isListing: true },
            ...[
                principal.machine.reference(Scope.universe.id, served.machine.id),
                undefined,
            ].flatMap((subject) => Shape.watches(DURABLE_PUBLICATION, subject)),
        ].map((watch) => ({ ...watch, isObserving: true }));
    }

    /** Pull one installation's target build onto the machine and mark it pulled. */
    static async pull(
        served: Space,
        store: ObjectStore,
        row: Installation,
        reconciliation: Reconciliation,
    ): Promise<void> {
        // leave a suspended space alone
        const snapshot = store.database.snapshot();
        const scope = await snapshot.read(Scope.table).findFirst({ where: { scope: served.id } });
        if (scope !== undefined && scope.suspendedAt !== null) {
            return;
        }

        // skip when this generation is already marked pulled and its target build is locally loadable
        const pulled = row.conditions[PULLED_CONDITION];
        const target = new InstallationTarget(row, served);
        if (
            pulled?.observedGeneration === row.generation &&
            pulled.status === "true" &&
            (await target.isLocallyLoadable(snapshot))
        ) {
            return;
        }

        // run the installation's pull mutation, recording any lasting refusal on PULLED_CONDITION alone
        const context = ObjectController.context(
            store,
            installation,
            PULLED_CONDITION,
            [],
            reconciliation,
        );
        try {
            const [result] = await context.mutate([
                installation.call("pull", installation.target(row)),
            ]);
            if (result.isPulled) {
                await store.wake("destack.space.reconcile", { scope: served.id });
            }
        } catch (error) {
            const failure = await InstallationController.fail(
                error,
                row,
                context,
                served.machine.scope,
            );
            if (failure !== undefined) {
                throw failure;
            }
        }
    }

    /** Read every installation, desired revision and build of a space in three queries. */
    static async readState(
        store: ObjectStore,
        spaceId: Identifier<"space">,
    ): Promise<InstallationState> {
        // read the space's installations, targeted revisions and builds once
        const snapshot = store.database.snapshot();
        const rows = await snapshot
            .read(installation.table)
            .findMany({ where: { scope: spaceId } });
        const revisionIds = rows.flatMap((row) => (row.desired === null ? [] : [row.desired.id]));
        const revisions = new Map(
            revisionIds.length === 0
                ? []
                : (
                      await snapshot
                          .read(installationRevision.table)
                          .findMany({ where: { id: { in: revisionIds } } })
                  ).map((revision) => [revision.id, revision] as const),
        );
        const buildIds = [...new Set([...revisions.values()].map((revision) => revision.build.id))];
        const builds = new Map(
            buildIds.length === 0
                ? []
                : (
                      await snapshot
                          .read(stackObject.build.table)
                          .findMany({ where: { id: { in: buildIds } } })
                  ).map((built) => [built.id, Build.of(built)] as const),
        );

        return { snapshot, rows, revisions, builds };
    }

    /** Plan the included installations in a space whose target or bindings moved. */
    static async plan(
        served: Space,
        store: ObjectStore,
        binder: Binder,
        reconciliation: Reconciliation,
        isIncluded: (row: Installation) => boolean,
        state?: InstallationState,
    ): Promise<{
        readonly isChanged: boolean;
        readonly error: Error | undefined;
        readonly state: InstallationState;
    }> {
        // reuse the pre-read installations, desired revisions and builds
        const current = state ?? (await InstallationController.readState(store, served.id));
        const { snapshot, rows, revisions, builds } = current;

        // collect every installation whose target, settings or bindings moved
        let firstError: Error | undefined;
        const pending: Installation[] = [];
        for (const row of rows.filter(isIncluded)) {
            try {
                const isStale = await InstallationController.#isPlanStale(
                    served,
                    binder,
                    snapshot,
                    row,
                    revisions,
                    builds,
                );
                if (isStale) {
                    pending.push(row);
                }
            } catch (error) {
                // leave out one whose build does not read, trying it again on the backoff
                reconciliation.signal.throwIfAborted();
                firstError ??= error instanceof Error ? error : new Error(String(error));
            }
        }
        if (pending.length === 0) {
            return { isChanged: false, error: firstError, state: current };
        }

        // plan only rows whose target build is already loadable on the machine, leaving others to pull
        const needsReleaseBuild = pending.some(
            (row) =>
                row.deletedAt === null &&
                (row.source.kind === "release" || row.source.kind === "channel"),
        );
        const liveBuilds = needsReleaseBuild
            ? (
                  await snapshot.read(stackObject.build.table).findMany({
                      where: { scope: served.id, state: "succeeded", expiredAt: { isNull: true } },
                  })
              ).map((built) => Build.of(built))
            : undefined;
        const ready: Installation[] = [];
        for (const row of pending) {
            if (
                row.deletedAt !== null ||
                (await new InstallationTarget(row, served).isLocallyLoadable(snapshot, liveBuilds))
            ) {
                ready.push(row);
            }
        }
        if (ready.length === 0) {
            return { isChanged: false, error: firstError, state: current };
        }

        // plan live loadable installations in one mutation, falling back per row if any fails
        const live = ready.filter((row) => row.deletedAt === null);
        const isBatched =
            live.length > 1 &&
            (await InstallationController.#planBatch(served, store, live, reconciliation));

        // plan the rest one at a time
        const rest = isBatched ? ready.filter((row) => row.deletedAt !== null) : ready;
        for (const row of rest) {
            const context = ObjectController.context(
                store,
                installation,
                PLANNED_CONDITION,
                [row],
                reconciliation,
            );
            const failure = await InstallationController.#planOne(served, row, context);
            if (failure !== undefined) {
                firstError ??= failure;
            }
        }

        // re-read once after planning to check whether any desired revision or plan finalizer moved
        const afterState = await InstallationController.readState(store, served.id);
        const afterById = new Map(afterState.rows.map((each) => [each.id, each]));
        const isChanged = ready.some((row) => {
            const after = afterById.get(row.id);

            return (
                after === undefined ||
                after.desired?.id !== row.desired?.id ||
                after.released.includes(PLAN_CONTROLLER) !== row.released.includes(PLAN_CONTROLLER)
            );
        });

        return { isChanged, error: firstError, state: afterState };
    }

    /** Plan several installations in one mutation, returning false to fall back per row. */
    static async #planBatch(
        served: Space,
        store: ObjectStore,
        targets: readonly Installation[],
        reconciliation: Reconciliation,
    ): Promise<boolean> {
        // reconcile every installation
        const calls = targets.map((target) =>
            installation.call("reconcile", installation.target(target)),
        );
        const context = ObjectController.context(
            store,
            installation,
            PLANNED_CONDITION,
            targets,
            reconciliation,
        );
        try {
            await served.machine.scope.span(
                "destack.installation.plan",
                { "destack.space.id": served.id, "destack.installation.count": targets.length },
                () => context.mutate(calls),
            );

            return true;
        } catch {
            return false;
        }
    }

    /** Plan one installation, recording its plan or lasting failure, and answer a transient one. */
    static async #planOne(
        served: Space,
        target: Installation,
        reconciliation: ObjectReconciliation,
    ): Promise<Error | undefined> {
        // target its revision and record the plan in one mutation
        const { scope: telemetry } = served.machine;
        const { attributes } = new InstallationTarget(target, served);
        try {
            await telemetry.span("destack.installation.plan", attributes, () =>
                reconciliation.mutate([
                    installation.call("reconcile", installation.target(target)),
                ]),
            );

            // read main for an uninstall deleting its data
            if (target.deletedAt !== null) {
                const snapshot = reconciliation.store.database.snapshot();
                const scope = schema.identifier("space").parse(target.scope);
                const main =
                    target.reclaim === "delete"
                        ? await Database.mainMaybe(snapshot, scope)
                        : undefined;

                // wait until main no longer needs its tables
                if (
                    main !== undefined &&
                    (await InstallationController.#isNeeded(main, target, snapshot, reconciliation))
                ) {
                    return undefined;
                }

                // purge its data when asked, then release the uninstall
                await reconciliation.mutate([
                    ...(main !== undefined
                        ? [
                              database.call("purge", {
                                  ...database.target(main),
                                  packageId: target.packageId,
                              }),
                          ]
                        : []),
                    installation.call("finalize", {
                        ...installation.target(target),
                        finalizer: PLAN_CONTROLLER,
                    }),
                ]);
            }

            return undefined;
        } catch (error) {
            return await InstallationController.fail(error, target, reconciliation, telemetry);
        }
    }

    /** Report whether main's states still have a package's tables. */
    static async #isNeeded(
        main: Database,
        target: Installation,
        snapshot: Pick<Snapshot, "read">,
        reconciliation: ObjectReconciliation,
    ): Promise<boolean> {
        // find the package or an implementation of it in main's states
        const states = await Database.states(snapshot, main);
        const read = await Promise.all(
            states.map((state) => reconciliation.store.blobs.readJson(state.state, ReleaseTypes)),
        );

        return read.some(({ packageId, protocols }) =>
            [packageId, ...protocols].includes(target.packageId),
        );
    }

    /** Report whether an installation's plan is stale. */
    static async #isPlanStale(
        served: Space,
        binder: Binder,
        snapshot: Pick<Snapshot, "read">,
        row: Installation,
        revisions: ReadonlyMap<string, InstallationRevision>,
        builds: ReadonlyMap<string, Build>,
    ): Promise<boolean> {
        // skip an installation whose plan finalizer already released
        if (row.released.includes(PLAN_CONTROLLER)) {
            return false;
        }

        // plan a deleting installation so its plan finalizer releases
        if (row.deletedAt !== null) {
            return true;
        }

        // plan an installation whose generation moved since its last plan
        const planned = row.conditions[PLANNED_CONDITION];
        if (planned === undefined || planned.observedGeneration !== row.generation) {
            return true;
        }

        // check moving sources even after a prior plan or failure
        const isWaitingForEngine = planned.reason === "WaitingForEngine";
        if (row.source.kind === "channel") {
            const target = new InstallationTarget(row, served);
            const followed = await target.latestRelease(snapshot);
            if (
                followed !== undefined &&
                (isWaitingForEngine
                    ? !target.isWaitingForEngine(followed.version)
                    : followed.id !== row.version?.id)
            ) {
                return true;
            }

            // plan again once the replica arrived without the channel
            if (followed === undefined && target.isWaitingForReplica && (await target.isSynced())) {
                return true;
            }
        }
        // plan a waiting pinned release on another engine
        else if (row.source.kind === "release") {
            const target = new InstallationTarget(row, served);
            if (isWaitingForEngine && !target.isWaitingForEngine(row.source.version)) {
                return true;
            }
        }
        // check checkout builds and checkout failures
        else if (row.source.kind === "checkout") {
            const target = new InstallationTarget(row, served);
            if (
                target.failed !== undefined &&
                row.conditions[DEPLOYED_CONDITION]?.reason !== target.failed.reason
            ) {
                return true;
            }
            const latest = target.failed === undefined ? await target.latest(snapshot) : undefined;
            if (
                latest !== undefined &&
                latest.state === "succeeded" &&
                latest.id !== row.version?.id
            ) {
                return true;
            } else if (
                latest !== undefined &&
                latest.state === "failed" &&
                row.conditions[DEPLOYED_CONDITION]?.reason !== "BuildFailed"
            ) {
                return true;
            } else if (target.checkout !== undefined && latest === undefined) {
                return true;
            }
        }
        // check pinned builds once they finish
        else if (row.source.kind === "build") {
            const built = await snapshot
                .read(stackObject.build.table)
                .findFirst({ where: { scope: served.id, id: row.source.build } });
            if (
                built !== undefined &&
                (built.state === "succeeded" || built.state === "failed") &&
                (row.version?.id !== row.source.build || row.desired === null)
            ) {
                return true;
            }
        }

        // plan a waiting update, which another approval, entitlement or package may release
        if (row.plan !== null) {
            return true;
        }

        // leave a lasting plan failure at this generation until its spec or source moves
        if (planned.status === "false") {
            return false;
        }

        // plan a live installation without a targeted revision yet, skipping releases still waiting
        if (row.desired === null) {
            return (
                row.source.kind === "distribution" ||
                (row.source.kind === "release" &&
                    !isWaitingForEngine &&
                    row.conditions[DEPLOYED_CONDITION]?.reason !== "WaitingForRelease")
            );
        }

        // read the targeted revision and its build from the batched maps
        const revision = revisions.get(row.desired.id);
        if (revision === undefined) {
            return true;
        }
        const built = builds.get(revision.build.id);
        if (built === undefined) {
            return true;
        }

        // plan a distribution installation whose machine release moved
        const image = Build.image(built);
        if (row.source.kind === "distribution") {
            const shipped = served.machine.distribution.release(row.packageId);
            if (shipped !== undefined && image !== shipped.image) {
                return true;
            }
        }

        // plan an installation whose release or channel build is not pulled on this machine yet
        if (!(await served.isLoadable(image))) {
            return row.source.kind === "release" || row.source.kind === "channel";
        }

        // plan when required space settings or bindings changed
        const reader = await served.root(row.packageId, image);
        const required = await served.machine.cache
            .image(image)
            .requiredSettings(async () =>
                Setting.list(await reader.declarations()).filter(
                    (declared) =>
                        declared.definition.scope === "space" && "required" in declared.definition,
                ),
            );
        if (required.length > 0) {
            const unset = await SettingValue.missing(snapshot, required, {
                scope: row.scope,
                installation: row.id,
            });
            if (unset.length > 0) {
                return true;
            }
        }
        const declarations = await reader.declarations();

        return !(await binder.isCurrent(snapshot, row, revision, declarations));
    }

    /** Install the packages a space's installations require, and remove those nothing requires. */
    static async resolveSpace(
        served: Space,
        store: ObjectStore,
        reconciliation: Reconciliation,
        state?: InstallationState,
    ): Promise<boolean> {
        // derive live installations and their targeted requirements from the shared snapshot
        const spaceState = state ?? (await InstallationController.readState(store, served.id));
        const installed = spaceState.rows.filter((row) => row.deletedAt === null);
        const own = new Set<PackageId>(Object.values(BOOTSTRAP_PACKAGES).map((each) => each.id));
        const requirements: PackageRequirement[] = [];
        for (const row of installed) {
            const revision =
                row.desired === null ? undefined : spaceState.revisions.get(row.desired.id);
            if (revision !== undefined) {
                const required = Installation.requires(row, revision);
                requirements.push(...required.filter((each) => !own.has(each.package.id)));
            }
        }
        const resolved = Installation.resolve(installed, requirements);

        // skip removing automatic installations while any live one has no desired revision yet
        const isSettled = installed.every((row) => row.desired !== null);
        const unrequired = isSettled ? resolved.unrequired : [];
        if (resolved.missing.length + unrequired.length === 0) {
            return false;
        }

        // expand missing distribution packages transitively so one mutation installs the whole closure
        const { distribution } = served.machine;
        const known = new Set<PackageId>([
            ...installed.map((row) => row.packageId),
            ...resolved.missing.map((requirement) => requirement.package.id),
        ]);
        const missing = [...resolved.missing];
        for (let index = 0; index < missing.length; index += 1) {
            const current = nth(missing, index);
            const shipped = distribution.release(current.package.id);
            if (shipped === undefined || !(await served.isLoadable(shipped.image))) {
                continue;
            }
            const dependencies = await InstallationTarget.dependencies(shipped.image, served);
            for (const dependency of dependencies) {
                if (!known.has(dependency.package.id)) {
                    known.add(dependency.package.id);
                    missing.push({ by: current.by, package: dependency.package });
                }
            }
        }

        // install the missing: the distribution's release of a package it has, else the requiring build's
        const installs = missing.map((requirement) => {
            const { id, name, version } = requirement.package;
            const source =
                distribution.release(id) === undefined
                    ? ({ kind: "release", version } as const)
                    : ({ kind: "distribution" } as const);

            return installation.call("create", {
                ...installation.in(served.id),
                packageId: id,
                name: name.slice(name.lastIndexOf("/") + 1),
                source,
                kind: "automatic",
                trust: source.kind === "distribution" ? "trusted" : "untrusted",
            });
        });
        const removals = unrequired.map((row) =>
            installation.call("delete", installation.target(row)),
        );

        // log what the space installs and removes as a change of its state, then apply both in one mutation
        served.machine.scope.log.info("destack.installation.resolved", {
            [STATE_ATTRIBUTE]: `space ${served.id}`,
            "destack.installation.requirements": requirements.map(
                (each) => `${each.by.name} requires ${each.package.name}`,
            ),
            "destack.installation.missing": missing.map((each) => each.package.name),
            "destack.installation.unrequired": unrequired.map((each) => each.name),
        });
        const context = ObjectController.context(
            store,
            installation,
            undefined,
            installed,
            reconciliation,
        );
        await context.mutate([...installs, ...removals]);

        return true;
    }

    /** Deploy the included ready, stale installations in a space until no more become ready. */
    static async deploy(
        served: Space,
        store: ObjectStore,
        binder: Binder,
        reconciliation: Reconciliation,
        isIncluded: (row: Installation) => boolean,
        state?: InstallationState,
    ): Promise<{
        readonly error: Error | undefined;
        readonly rows: readonly Installation[];
        readonly main: Database | undefined;
    }> {
        // declare the tables main replicates once applied before deploying, reusing the main row
        let currentMain = await binder.declareReplicas(store, served.id);
        let firstError: Error | undefined;
        const failed = new Set<string>();
        const tried = new Set<string>();
        let currentRows: readonly Installation[] = state?.rows ?? [];
        let nextState: InstallationState | undefined = state;

        // deploy ready installations in waves so dependencies unblocking siblings finish in one pass
        for (let pass = 0; pass < 16; pass += 1) {
            const passState =
                nextState ?? (await InstallationController.readState(store, served.id));
            nextState = undefined;
            const { snapshot, rows, revisions, builds } = passState;
            currentRows = rows;
            const main = currentMain;
            const mainStates = main === undefined ? [] : await Database.states(snapshot, main);
            const settledMain = new Set(
                mainStates.filter((each) => each.status !== "pending").map((each) => each.state),
            );
            const isMainAutoMigrating =
                main !== undefined && main.plan === null && ResourceState.isPending(mainStates);
            const desiredRevisions = isMainAutoMigrating ? revisions : undefined;

            // resolve the releases of every required package from the already-loaded installations
            const requiredPackages = [
                ...new Set(
                    rows.flatMap((row) =>
                        row.inputs === null
                            ? []
                            : Object.keys(row.inputs.requirements).map((id) => PackageId.parse(id)),
                    ),
                ),
            ];
            const releases = await InstallationController.#releasesOf(
                served,
                snapshot,
                rows,
                revisions,
                requiredPackages,
            );
            const ready: { readonly row: Installation; readonly stale: readonly Staleness[] }[] =
                [];
            for (const row of rows.filter(isIncluded)) {
                const mainState =
                    row.current === null && row.desired !== null
                        ? desiredRevisions?.get(row.desired.id)?.states[MAIN_DATABASE]
                        : undefined;
                if (
                    failed.has(row.id) ||
                    tried.has(row.id) ||
                    !Installation.isPlanned(row) ||
                    row.released.includes(DEPLOY_CONTROLLER) ||
                    (mainState !== undefined && !settledMain.has(mainState)) ||
                    (await InstallationController.#isWaiting(store, binder, row))
                ) {
                    continue;
                }
                const stale = await InstallationController.#stale(
                    served,
                    snapshot,
                    row,
                    revisions,
                    builds,
                    releases,
                );
                if (stale.length > 0) {
                    ready.push({ row, stale });
                }
            }
            if (ready.length === 0) {
                break;
            }

            // deploy the whole wave in one mutation when multiple are ready, falling back per row on error
            const isBatched =
                ready.length > 1 &&
                (await InstallationController.#deployBatch(served, store, ready, reconciliation));
            if (!isBatched) {
                for (const { row, stale } of ready) {
                    const attributes = { "destack.installation.stale": stale.join(",") };
                    try {
                        await served.machine.scope.span(
                            "destack.space.apply.deploy",
                            attributes,
                            () =>
                                InstallationController.#deployOne(
                                    served,
                                    store,
                                    row,
                                    reconciliation,
                                ),
                        );
                    } catch (error) {
                        failed.add(row.id);
                        firstError ??= error instanceof Error ? error : new Error(String(error));
                    }
                }
            }

            // check which installations progressed and carry the fresh state into the next pass
            const afterState = await InstallationController.readState(store, served.id);
            const afterRows = afterState.rows;
            currentRows = afterRows;
            currentMain = await Database.mainMaybe(afterState.snapshot, served.id);
            nextState = afterState;
            const afterById = new Map(afterRows.map((each) => [each.id, each]));
            let isProgressed = false;
            for (const { row } of ready) {
                if (failed.has(row.id)) {
                    continue;
                }
                const after = afterById.get(row.id);
                const condition = after?.conditions[DEPLOYED_CONDITION];
                if (condition?.reason === "WaitingForImage") {
                    failed.add(row.id);
                    firstError ??= InstallationError.of(
                        "BUILD_UNAVAILABLE",
                        `installation '${row.name}' is unavailable: ${condition.message}`,
                    );
                    continue;
                }
                const isUpdated =
                    after === undefined ||
                    after.current?.id !== row.current?.id ||
                    after.released.includes(DEPLOY_CONTROLLER) !==
                        row.released.includes(DEPLOY_CONTROLLER) ||
                    canonicalize(after.inputs) !== canonicalize(row.inputs);
                if (isUpdated) {
                    isProgressed = true;
                } else {
                    tried.add(row.id);
                }
            }
            if (isProgressed) {
                tried.clear();
            } else {
                break;
            }
        }

        return { error: firstError, rows: currentRows, main: currentMain };
    }

    /** Resolve the release each required package runs from already-loaded installations. */
    static async #releasesOf(
        served: Space,
        snapshot: Pick<Snapshot, "read">,
        rows: readonly Installation[],
        revisions: ReadonlyMap<string, InstallationRevision>,
        packageIds: readonly PackageId[],
    ): Promise<Record<string, string | null>> {
        // answer empty without querying
        if (packageIds.length === 0) {
            return {};
        }

        // fetch only applied revision identifiers not already in the desired-revisions map
        const live = rows.filter((row) => row.deletedAt === null);
        const byPackage = new Map(live.map((row) => [row.packageId, row]));
        const missingIds = packageIds.flatMap((packageId) => {
            const row = byPackage.get(packageId);
            const running = row === undefined ? null : (Installation.revision(row) ?? row.desired);

            return running !== null && !revisions.has(running.id) ? [running.id] : [];
        });
        const fetched =
            missingIds.length === 0
                ? new Map<string, InstallationRevision>()
                : new Map(
                      (
                          await snapshot
                              .read(installationRevision.table)
                              .findMany({ where: { scope: served.id, id: { in: missingIds } } })
                      ).map((revision) => [revision.id, revision] as const),
                  );

        // take an installation's applied release, else the release it pins, else the distribution's
        return Object.fromEntries(
            packageIds.map((packageId) => {
                // find the package's installation and the release it runs or pins
                const row = byPackage.get(packageId);
                const pinned = row?.source.kind === "release" ? row.source.version : undefined;
                const running =
                    row === undefined ? null : (Installation.revision(row) ?? row.desired);

                // take the distribution's release for a distribution package
                const isDistributed = row === undefined || row.source.kind === "distribution";
                const distributed = isDistributed
                    ? served.machine.distribution.release(packageId)?.package.version
                    : undefined;
                const release =
                    (running === null
                        ? undefined
                        : (revisions.get(running.id) ?? fetched.get(running.id))?.release) ??
                    pinned ??
                    distributed;

                return [packageId, release ?? null];
            }),
        );
    }

    /** Deploy a wave of installations in one mutation, returning false to fall back per row. */
    static async #deployBatch(
        served: Space,
        store: ObjectStore,
        ready: readonly { readonly row: Installation; readonly stale: readonly Staleness[] }[],
        reconciliation: Reconciliation,
    ): Promise<boolean> {
        // batch all deploy calls into one transaction under a single deploy span
        const targets = ready.map((entry) => entry.row);
        const stale = [...new Set(ready.flatMap((entry) => entry.stale))];
        const context = ObjectController.context(
            store,
            installation,
            DEPLOYED_CONDITION,
            targets,
            reconciliation,
        );
        try {
            await served.machine.scope.span(
                "destack.space.apply.deploy",
                {
                    "destack.installation.stale": stale.join(","),
                    "destack.installation.count": targets.length,
                },
                () =>
                    context.mutate(
                        targets.map((row) => installation.call("deploy", installation.target(row))),
                    ),
            );

            return true;
        } catch {
            return false;
        }
    }

    /** Deploy one planned installation, recording lasting failures. */
    static async #deployOne(
        served: Space,
        store: ObjectStore,
        row: Installation,
        reconciliation: Reconciliation,
    ): Promise<void> {
        // deploy it, recording lasting failures and rethrowing transient ones
        const context = ObjectController.context(
            store,
            installation,
            DEPLOYED_CONDITION,
            [row],
            reconciliation,
        );
        try {
            await context.mutate([installation.call("deploy", installation.target(row))]);
        } catch (error) {
            const failure = await InstallationController.fail(
                error,
                row,
                context,
                served.machine.scope,
            );
            if (failure !== undefined) {
                throw failure;
            }
        }
    }

    /** Report whether a deploy still waits for rows unchanged since it recorded the wait. */
    static async #isWaiting(
        store: ObjectStore,
        binder: Binder,
        row: Installation,
    ): Promise<boolean> {
        // take a wait or a binding refusal observed at the installation's current generation
        const observed = row.conditions[DEPLOYED_CONDITION];
        if (
            observed?.status === "false" &&
            observed.reason === "BINDING_BLOCKED" &&
            observed.observedGeneration === row.generation &&
            row.deletedAt === null
        ) {
            return true;
        }
        const isRowWait =
            observed?.reason === "WaitingForResources" || observed?.reason === "WaitingForSpace";
        if (row.waits === null || !isRowWait || observed.observedGeneration !== row.generation) {
            return false;
        }

        // keep waiting while a waited table has no row meeting its wait's condition
        const tables = [installation.table, ...binder.watches().map((watch) => watch.table)];
        const snapshot = store.database.snapshot();
        for (const wait of row.waits) {
            const table = present(
                tables.find((each) => each[TABLE].sqlName === wait.table),
                `the waited table ${wait.table}`,
            );
            const changed = await snapshot.read(table).findFirst({ where: wait.condition });
            if (changed === undefined) {
                return true;
            }
        }

        return false;
    }

    /** List what makes a live installation's deploy stale, none while it runs its target. */
    static async #stale(
        served: Space,
        snapshot: Pick<Snapshot, "read">,
        row: Installation,
        revisions: InstallationState["revisions"],
        builds: InstallationState["builds"],
        releases: Readonly<Record<string, string | null>>,
    ): Promise<readonly Staleness[]> {
        // require it live and applied at its latest change, on an image the machine has
        const applied = row.inputs;
        if (row.deletedAt !== null) {
            return ["deleted"];
        } else if (applied === null) {
            return ["unapplied"];
        } else if (!(await served.isLoadable(applied.image.digest))) {
            return ["unpulled"];
        } else if (!Installation.isApplied(row)) {
            return ["generation"];
        }

        // read the image of the revision it targets, retargeted by a moving source
        const revision = present(
            revisions.get(present(row.desired, `the target of ${row.name}`).id),
            `the revision ${row.name} targets`,
        );
        const built = present(
            builds.get(revision.build.id),
            `the build ${revision.build.id} of ${row.name}`,
        );
        const image = present(built.image, `the image of build ${revision.build.id}`);

        // compare what it would apply against now, input by input
        const inputs = InstallationController.#current(served, applied, image, releases);
        const changed = INSTALLATION_INPUTS.filter(
            (key) => canonicalize(inputs[key]) !== canonicalize(applied[key]),
        );

        // check the features stay entitled on a machine enforcing them
        const isEntitled =
            !inputs.machine.isEnforcingEntitlements ||
            (await InstallationController.#isEntitled(served, snapshot, inputs.features));

        return isEntitled ? changed : [...changed, "entitlement"];
    }

    /** Read what applied inputs would be now: the target's image, features and requirements. */
    static #current(
        served: Pick<Space, "machine">,
        applied: InstallationInputs,
        image: Digest,
        releases: Readonly<Record<string, string | null>>,
    ): InstallationInputs {
        const requirements = Object.fromEntries(
            Object.keys(applied.requirements).map((id) => [id, releases[id] ?? null]),
        );

        return {
            machine: served.machine.describe(),
            image: InstallationController.#image(served, image),
            features: applied.features,
            requirements,
        };
    }

    /** Describe what an image reads of the machine's distribution. */
    static #image(served: Pick<Space, "machine">, image: Digest): InstallationImage {
        return { digest: image, isShipped: served.machine.distribution.images.has(image) };
    }

    /** Report whether the space's account is entitled to every feature by its plan now. */
    static async #isEntitled(
        served: Space,
        snapshot: Pick<Snapshot, "read">,
        features: readonly FeatureReference[],
    ): Promise<boolean> {
        // pass no features without reading the plan
        if (features.length === 0) {
            return true;
        }

        // decide each feature by the account's plan
        const placed = present(
            await snapshot.read(space.table).findFirst({ where: { id: served.id } }),
            `the space ${served.id}`,
        );
        const plan = Entitlement.of(
            served.database,
            account.identifier(placed.scope),
            Scope.universe.id,
        );
        const now = served.machine.clock.now();
        for (const feature of features) {
            const decision = await plan.decide({ kind: "feature", feature }, now);
            if (decision.status !== "true") {
                return false;
            }
        }

        return true;
    }

    /** Record a lasting failure of a plan or deploy, and answer a transient one to retry. */
    static async fail(
        error: unknown,
        target: Installation,
        reconciliation: ObjectReconciliation,
        scope: TelemetryScope,
    ): Promise<Error | undefined> {
        // rethrow what is no error
        if (!(error instanceof Error)) {
            throw error;
        }

        // answer a failure a retry may resolve, or its caller cancelled
        if (!Failure.isRefusal(error)) {
            return error;
        }

        // leave an installation changed since to its next pass
        const left = await reconciliation.database
            .snapshot()
            .read(installation.table)
            .findFirst({ where: { id: target.id } });
        const current = present(left, `the installation ${target.id}`);
        const isChanged =
            current.generation !== target.generation || current.desired?.id !== target.desired?.id;
        if (isChanged) {
            return undefined;
        }

        // record a lasting one until the installation's next change, and report a new one
        const report = ObjectController.failed(Failure.of(error));
        const recorded = await reconciliation.observe(installation, current, report);
        if (recorded !== current) {
            scope.captureException(error, { isEscaped: true });
        }

        return undefined;
    }

    /** Establish the policies of the types some pulled images declare. */
    static async #establishImages(
        call: InstallationCall,
        images: readonly Digest[],
        options: InstallationOptions,
    ): Promise<void> {
        // declare each image's types once what they refer to outside it is known, leaving the others to wait
        const { machine } = options.space;
        const { store } = call.execution;
        const known = new Map(
            RelationGraph.known(store.relations.objects, KNOWN_TYPES).map(
                (each) => [ObjectTypeReference.key(each.typeReference), each] as const,
            ),
        );
        const resolve = (reference: ObjectTypeReference) =>
            known.get(ObjectTypeReference.key(reference));
        const types: ObjectType[] = [];
        for (let pending = images; pending.length > 0;) {
            const declared = await Promise.all(
                pending.map((image) => machine.cache.types(image, resolve)),
            );
            const ready = pending.filter((_image, index) => declared[index] !== undefined);
            if (ready.length === 0) {
                break;
            }
            for (const each of declared.flatMap((list) => list ?? [])) {
                types.push(each);
                known.set(ObjectTypeReference.key(each.typeReference), each);
            }
            pending = pending.filter((image) => !ready.includes(image));
        }
        const { scope } = machine;
        await scope.span("destack.installation.establish.compile", {}, async () => {
            store.establish(types.map((type) => type.policy));
        });
    }

    /** Target the revision of the build it runs, or answer the approval it waits for. */
    async target(
        call: InstallationCall,
        requested: Identifier<"build"> | undefined,
        pending: Record<string, unknown> = {},
    ): Promise<Report | undefined> {
        // choose the build a live installation runs: the requested one, else its version's
        const target = this.#target;
        const selected = new InstallationTarget(target, this.#options.space);
        const reader: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };
        const chosen =
            target.deletedAt === null
                ? await this.#span("choose", () =>
                      selected.choose(reader, requested, this.#options),
                  )
                : undefined;

        // refuse a build the installation cannot run
        if (chosen !== undefined) {
            await this.requireDeployable(call, chosen.image);
        }

        // leave a targeted revision of the chosen build whose bindings still stand
        const targeted =
            target.desired === null
                ? undefined
                : await call
                      .read(installationRevision.table)
                      .findFirst({ where: { id: target.desired.id } });
        const isCurrent = chosen !== undefined && (await this.#isCurrent(reader, targeted, chosen));

        // wait for the approval of another build, going on with the last one that may run
        const waiting =
            chosen === undefined || isCurrent
                ? undefined
                : await this.#span("upgrade", () => this.#waitForApproval(call, chosen));
        const next = waiting === undefined ? chosen : await this.#findApproved(call, targeted);
        const isTargeted =
            waiting === undefined
                ? isCurrent
                : next !== undefined && (await this.#isCurrent(reader, targeted, next));

        // record a chosen release as the space's build and revise the installation at it
        let fields = pending;
        if (next !== undefined && !isTargeted) {
            const built = next.build ?? (await this.record(call, next.image)).id;
            const revision = await this.#span("revise", () =>
                this.revise(call, {
                    build: built,
                    dependencies: next.dependencies,
                    states: next.states,
                    release: next.release,
                    declarations: next.declarations,
                }),
            );

            // target the revision without the last one's waits and deploy decision
            if (revision.id !== target.desired?.id) {
                const hosted = selected.isDistribution ? { hostImage: next.image } : {};
                const desired = installationRevision.reference(target.scope, revision.id);
                const deployed = Installation.revision(target);
                fields = { ...fields, desired, deployed, waits: null, ...hosted };
            }
        }

        // clear the plan of a former wait
        if (waiting === undefined && chosen !== undefined && target.plan !== null) {
            fields = { ...fields, plan: null, approvedPlan: null };
        }

        // observe the revision it targets next, or flush the other fields
        if (Object.keys(fields).length > 0) {
            const moving =
                "desired" in fields
                    ? Installation.waiting("WaitingForMachine", "deploying its revision")
                    : {};
            await call.observe(
                installation,
                call.target,
                { ...moving, fields },
                DEPLOYED_CONDITION,
            );
        }

        return waiting;
    }

    /** Report whether a targeted revision runs a build, at bindings that still stand. */
    async #isCurrent(
        reader: Pick<Snapshot, "read">,
        targeted: InstallationRevision | undefined,
        chosen: Pick<ChosenBuild, "build" | "image">,
    ): Promise<boolean> {
        // compare the build first
        if (targeted === undefined || targeted.build.id !== chosen.build) {
            return false;
        }

        // compare the bindings of its declarations without downloading inside the write transaction
        return await this.#span("current", async () => {
            // read what the build declares from local storage alone
            const root = await this.#options.space.localRoot(chosen.image);
            if (root === undefined) {
                return false;
            }
            const declarations = await root.declarations();

            return this.#options.binder.isCurrent(reader, this.#target, targeted, declarations);
        });
    }

    /** Find the targeted build, none once this machine no longer has it. */
    async #findApproved(
        call: InstallationCall,
        targeted: InstallationRevision | undefined,
    ): Promise<Omit<ChosenBuild, "source"> | undefined> {
        // leave a missing revision, or a build this machine no longer has
        if (targeted === undefined) {
            return undefined;
        }
        const { image } = await Build.require(
            call,
            Installation.space(this.#target),
            targeted.build.id,
        );
        const isLoadable = await this.#options.space.isLoadable(image);

        return isLoadable ? { ...targeted, build: targeted.build.id, image } : undefined;
    }

    /** Refuse a build of another package, or one whose required space settings are unset. */
    async requireDeployable(call: InstallationCall, digest: Digest): Promise<void> {
        // require a build of the installation's package
        const target = this.#target;
        const image = await this.#options.space.builds.image(digest);
        const reader = await this.#options.space.builds.contents(image.root);
        const built = BuildManifest.package(reader.manifest);
        if (built.id !== target.packageId) {
            throw InstallationError.of(
                "PACKAGE_INVALID",
                `build is invalid: of '${built.name}', which '${target.name}' does not install`,
            );
        }

        // require each space setting without a default it declares
        const placed = { scope: target.scope, installation: target.id };
        for (const declared of Setting.list(await reader.declarations())) {
            const { definition } = declared;
            if (definition.scope === "space" && "required" in definition) {
                await SettingValue.resolve(call, declared, placed);
            }
        }
    }

    /** Record a release of its package on the machine as the space's build, by its image. */
    async record(
        call: InstallationCall,
        image: Digest,
    ): Promise<{ readonly id: Identifier<"build"> }> {
        // read the version the image's root package records
        const { builds } = this.#options.space;
        const { version } = (await builds.get((await builds.image(image)).root)).package;
        const release = { package: this.#target.packageId, version, image };

        // create its build, else take its live one
        const reader: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };

        return Build.release(
            reader,
            (calls) => call.mutate(call.self, calls),
            Installation.space(this.#target),
            release,
        );
    }

    /** Revise the installation: a build at its bindings, retaining each revision once. */
    async revise(
        call: MethodCall,
        input: InstallationRevisionSpec & {
            readonly build: Identifier<"build">;
        },
    ): Promise<InstallationRevision> {
        // bind an application's requirements, creating and following the installation's own resources
        const target = this.#target;
        const built = await Build.require(
            { read: (table) => call.read(table) },
            Installation.space(target),
            input.build,
        );
        const reader = await this.#options.space.root(target.packageId, built.image);
        const description = await PackageDescription.of(reader);
        const { stranded } = this.#selectWorkloads(built.image, reader, description);
        const isRefused =
            (await this.#describeRefusal(built.image, reader, stranded, description)) !==
                undefined || (await this.#describeDatabases(reader)) !== undefined;

        // bind a refused build's selected targets alone: it creates nothing
        const { bindings: selected } = target;
        const declared = await this.#readRequirements(reader, []);
        const unprovided = this.#options.binder.unprovided(declared);
        const requirements = declared.filter(
            (requirement) =>
                !this.#isUnaddressed(requirement) &&
                !unprovided.includes(requirement.kind) &&
                (!isRefused || selected[requirement.package.id]?.[requirement.name] !== undefined),
        );
        const bindings = await this.#options.binder.bind(
            call,
            target,
            requirements,
            await this.#running(call),
        );

        // retain the revision once per digest
        const [retained] = await call.mutate(call.self, [
            await new InstallationTarget(target, this.#options.space).revision(
                { id: built.id, image: built.image },
                input,
                bindings,
                declared,
                call.environment.crypto,
            ),
        ]);

        // read the whole row, without the field guards
        const revision = await call
            .read(installationRevision.table)
            .findFirst({ where: { id: retained.id } });

        return present(revision, `revision ${retained.id}`);
    }

    /** Declare the revision's and live deployments' requirements, answering a deferred wait. */
    async #redeclare(
        call: MethodCall,
        revision: InstallationRevision,
        live?: readonly Deployment[],
    ): Promise<PlanWait | undefined> {
        return await this.#options.binder.declare(
            call,
            this.#target,
            {
                requirements: revision.requirements,
                running: await this.#running(call, live),
            },
            revision.bindings,
        );
    }

    /** Read the requirements of the revisions the installation's live deployments still run. */
    async #running(call: MethodCall, live?: readonly Deployment[]): Promise<ResourceRequirement[]> {
        // skip reading deployments for a fresh installation that has never deployed
        const target = this.#target;
        if (live === undefined && target.current === null && target.desired === null) {
            return [];
        }

        // read the revisions the live deployments run
        const deployments =
            live ??
            (await call.read(deployment).findMany({
                where: { ...Deployment.live(), installation: { id: target.id } },
            }));
        if (deployments.length === 0) {
            return [];
        }
        const running = await call.read(installationRevision).findMany({
            where: {
                id: { in: [...new Set(deployments.map((entry) => entry.installationRevision.id))] },
            },
        });

        return running.flatMap((revision) => revision.requirements);
    }

    /** Deploy the revision of an enabled application, and drain a suspended one. */
    async #deployRevision(
        call: InstallationCall,
        revision: InstallationRevision | undefined,
        image: Digest | undefined,
    ): Promise<void> {
        // read the live deployments of the installation
        const target = this.#target;
        const live = await call.read(deployment).findMany({
            where: {
                ...Deployment.live(),
                installation: { id: target.id },
            },
        });

        // retire a deleted application's declarations, keeping it running until its own code finalized its records
        const isDeleted = target.deletedAt !== null;
        if (isDeleted && revision !== undefined) {
            const requirements = revision.requirements;
            await this.#options.binder.retire(
                call,
                target,
                [...requirements, ...(await this.#running(call, live))],
                revision.bindings,
            );
            if (await this.#options.binder.isFinalizing(call, target)) {
                await this.#relate(call);
                await call.observe(
                    installation,
                    target,
                    Installation.waitingForFinalizers(target.name),
                    DEPLOYED_CONDITION,
                );

                return;
            }
        }

        // drain every deployment of a deleted or suspended application or of one targeting no revision
        if (isDeleted || target.status !== "enabled" || revision === undefined) {
            const active = live.filter((entry) => entry.status === "active");
            await call.mutate(
                call.self,
                active.map((entry) => Deployment.drain(entry)),
            );

            // release a deleted application once none of its deployments runs
            if (isDeleted && live.length === 0) {
                await this.#relate(call);
                await this.#finalize(call);
                await call.mutate(call.self, [
                    installation.call("finalize", {
                        ...installation.target(target),
                        finalizer: DEPLOY_CONTROLLER,
                    }),
                ]);

                return;
            }
        }
        // deploy the revision until each workload runs from the output the machine chooses
        else {
            await this.#deploy(call, revision, live, present(image, `the image of ${target.name}`));
        }

        // relate the application as consumer of exactly what its live deployments' revisions bind
        await this.#span("bind", () => this.#relate(call, revision));
    }

    /** Release a drained application's resources, delete its deployments and drop its grants. */
    async #finalize(call: InstallationCall): Promise<void> {
        // retire every record it declares, and let go of the retained ones
        const target = this.#target;
        await this.#options.binder.retire(call, target, [], []);
        await this.#options.binder.disown(call, target);

        // delete its retired deployments with their instances
        const retired = await call
            .read(deployment)
            .findMany({ where: { installation: { id: target.id } } });
        const ids = retired.map((entry) => entry.id);
        const instances = await call
            .read(instance)
            .findMany({ where: { deployment: { id: { in: ids } } } });
        await call.mutate(call.self, [
            ...instances.map((row) => instance.call("delete", { id: row.id })),
            ...retired.map((row) => deployment.call("delete", { id: row.id })),
        ]);

        // drop its grant and its own types' permissions
        await InstallationAccess.upsert(call, target, undefined);
    }

    /** Relate the application as consumer of exactly what its live deployments' revisions bind. */
    async #relate(call: InstallationCall, revision?: InstallationRevision): Promise<void> {
        await this.#options.binder.relate(call, this.#target, revision);
    }

    /** Deploy each new workload output of a revision's build and drain the replaced deployments. */
    async #deploy(
        call: InstallationCall,
        revision: InstallationRevision,
        live: readonly Deployment[],
        image: Digest,
    ): Promise<void> {
        // wait while the stack managing a host installation moves it off a build this machine does not run
        const target = this.#target;
        if (
            Installation.isSuperseded(
                target,
                image,
                this.#options.space.machine.distribution.images,
            )
        ) {
            const message = `waiting for the host to move it to a release this machine runs`;
            await call.observe(
                installation,
                target,
                Installation.waiting("WaitingForHost", message),
                DEPLOYED_CONDITION,
            );

            return;
        }

        // wait for a pull of a build this machine lacks
        if (!(await this.#options.space.isLoadable(image))) {
            await call.observe(
                installation,
                target,
                Installation.waitingForImage(image),
                DEPLOYED_CONDITION,
            );

            return;
        }

        // read the workloads the machine runs
        const build = await this.#span("open", () =>
            this.#options.space.root(target.packageId, image),
        );
        const description = await this.#span("describe", () => PackageDescription.of(build));

        // refuse a build that the space cannot run
        const refusal = await this.#findRefusal(call, image, build, description, revision);
        if (refusal !== undefined) {
            throw refusal;
        }

        // select the workloads the machine runs
        const { workloads } = this.#selectWorkloads(image, build, description);

        // split the workloads into fresh and replaced ones, and upsert only the access when nothing changes
        const { fresh, replaced } = await this.#span("partition", () =>
            this.#partition(call, revision, workloads, live),
        );
        if (
            Installation.revision(target)?.id === revision.id &&
            fresh.length === 0 &&
            replaced.length === 0
        ) {
            // skip a revision applied at this generation against what it would apply against now
            const inputs = await this.#inputs(call, revision, description, image);
            if (Installation.isCurrent(target, inputs)) {
                return;
            }

            // grant again once the space serves what its grant names
            if (await this.#waitForSpace(call, description, revision)) {
                return;
            }
            await InstallationAccess.upsert(call, target, description);
            await this.#redeclare(call, revision, live);
            await this.#observeApplied(call, inputs, await InstallationPresentation.of(build));

            return;
        }

        // refuse installation requirements without a bound address
        const requirements = await this.#span("requirements", () =>
            this.#readRequirements(build, workloads),
        );
        const unbound = this.#describeUnboundInstallations(revision, requirements);
        if (unbound !== undefined) {
            throw unbound;
        }

        // attach, drain the replaced deployments and activate the fresh ones
        await this.#deployPlan(
            call,
            revision,
            {
                image,
                build,
                workloads,
                fresh,
                replaced,
                requirements,
                description,
            },
            live,
        );
    }

    /** Attach the application's requirements, wait for its space, grant, drain and activate. */
    async #deployPlan(
        call: InstallationCall,
        revision: InstallationRevision,
        plan: DeploymentPlan,
        live: readonly Deployment[],
    ): Promise<void> {
        // wait for a provider of each kind no provider here serves yet
        const target = this.#target;
        const { build, fresh, replaced, requirements, description } = plan;
        const unprovided = this.#options.binder.unprovided(requirements);
        if (unprovided.length > 0) {
            // wait for another installation of the space to serve a revision it does not serve now
            const { scope } = target;
            const rows = await call.read(installation).findMany({ where: { scope } });
            const served = rows.flatMap((row) => (row.current === null ? [] : [row.current.id]));
            const current = served.length === 0 ? { isNotNull: true } : { id: { notIn: served } };
            const waits = [
                { table: installation.table[TABLE].sqlName, condition: { scope, current } },
            ];

            // observe the wait for the provider
            const message = `waiting for a provider of ${unprovided.join(", ")} resources`;
            await call.observe(
                installation,
                target,
                { ...Installation.waiting("WaitingForResources", message), fields: { waits } },
                DEPLOYED_CONDITION,
            );

            return;
        }

        // declare its own records again: their parents may be provisioned since its revision
        const deferred = await this.#span("declare", () => this.#redeclare(call, revision, live));

        // wait for a deferred declaration, else for every resource its revision binds
        const unready =
            deferred === undefined
                ? await this.#span("ready", () =>
                      this.#options.binder.ready(call, target, revision, requirements),
                  )
                : [deferred];
        if (unready.length > 0) {
            await call.observe(
                installation,
                target,
                await this.#wait(call, unready),
                DEPLOYED_CONDITION,
            );

            return;
        }

        // wait for the space settings its servers read at start
        const placed = Setting.list(await build.declarations()).filter(
            (declared) => declared.definition.scope === "space",
        );
        const unset = await SettingValue.missing({ read: (table) => call.read(table) }, placed, {
            scope: target.scope,
            installation: target.id,
        });
        if (unset.length > 0) {
            const keys = unset.map((declared) => DeclarationReference.key(declared.reference));
            const message = `waiting for settings ${keys.join(", ")}`;
            await call.observe(
                installation,
                target,
                Installation.waiting("WaitingForSettings", message),
                DEPLOYED_CONDITION,
            );

            return;
        }

        // wait for the space to serve the packages whose types its grant has
        if (await this.#waitForSpace(call, description, revision)) {
            return;
        }

        // grant the installation exactly what its package and its enabled capabilities request
        await this.#span("grant", () => InstallationAccess.upsert(call, target, description));

        // drain the replaced deployments down to one active deployment per workload
        await call.mutate(
            call.self,
            replaced.map((entry) => Deployment.drain(entry)),
        );

        // activate each fresh workload's deployment
        const releases = {
            served: await servedRelease(build),
        };
        await this.#span("activate", async () => {
            for (const workload of fresh) {
                await this.#activate(call, revision, workload, releases);
            }
        });

        // declare again after draining replaced deployments to retire what only they required
        if (replaced.length > 0) {
            await this.#span("declare", () => this.#redeclare(call, revision));
        }

        // observe the revision applied, presenting the installation as its build's package does
        const inputs = await this.#inputs(call, revision, description, plan.image);
        await this.#observeApplied(call, inputs, await InstallationPresentation.of(build));
    }

    /** Report a wait for every unready row, to deploy once each changed past its revision now. */
    async #wait(call: InstallationCall, unready: readonly PlanWait[]): Promise<Report> {
        // record each row it waits for past its revision now
        const waits: InstallationWait[] = [];
        for (const each of unready) {
            const waited = await call.read(each.object.table).findFirst({ where: each.condition });
            const condition =
                waited === undefined
                    ? each.condition
                    : { ...each.condition, revision: { notIn: [waited["revision"]] } };
            waits.push({
                table: each.object.table[TABLE].sqlName,
                condition: Condition.schema.parse(condition),
            });
        }

        // wait on approval of a resource's plan
        const resources = await this.#options.binder.plannedResources(call, this.#target.scope);
        const rollout = await Rollout.read(call, resources, this.#target, call.environment.crypto);
        const addresses = rollout.plans.flatMap((each) =>
            each.kind === "resource" ? [each.address] : [],
        );
        if (addresses.length > 0) {
            const message = `waiting for approval of ${addresses.join(", ")}`;
            const decision = { status: "unknown", reason: AWAITING_APPROVAL, message } as const;

            return { decision, fields: { waits } };
        }

        // describe what it waits for
        const names = [...new Set(unready.map((each) => each.object.name))];
        const message = unready.every((each) => each.object === installation)
            ? "waiting for a revision binding its records"
            : `waiting for ${names.join(", ")} to be ready`;

        return { ...Installation.waiting("WaitingForResources", message), fields: { waits } };
    }

    /** Observe the applied revision deployed at its generation, against the inputs it applied. */
    async #observeApplied(
        call: InstallationCall,
        inputs: InstallationInputs,
        presentation: InstallationPresentation | null,
    ): Promise<void> {
        // fail with its checkout, wait for an unpublished release, else decide whether it runs its version
        const reader: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };
        const target = new InstallationTarget(this.#target, this.#options.space);
        const decision: Decision =
            target.failed ??
            target.wait?.decision ??
            ((await target.isCurrent(reader))
                ? { status: "true", reason: SYNCED, message: "" }
                : {
                      status: "unknown",
                      reason: "WaitingForPlan",
                      message: "waiting for a plan to target the release it follows",
                  });

        // wake its deploy again once a package it requires moves its revision
        const required = Object.keys(inputs.requirements);
        const wait =
            required.length === 0
                ? { waits: null }
                : {
                      waits: [
                          {
                              table: installation.table[TABLE].sqlName,
                              condition: { scope: this.#target.scope, packageId: { in: required } },
                          },
                      ],
                  };

        // observe it deployed
        await call.observe(
            installation,
            this.#target,
            {
                decision,
                fields: {
                    deployed: this.#target.desired,
                    inputs,
                    ...wait,
                    ...presentation,
                },
            },
            DEPLOYED_CONDITION,
        );
    }

    /** Find the first reason why the space cannot run a build. */
    async #findRefusal(
        call: InstallationCall,
        image: Digest,
        build: BuildReader,
        description: PackageDescription | undefined,
        revision: Pick<InstallationRevision, "dependencies">,
    ): Promise<Refusal | undefined> {
        const { stranded } = this.#selectWorkloads(image, build, description);

        return await this.#span(
            "refuse",
            async () =>
                (await this.#describeRefusal(image, build, stranded, description)) ??
                (await this.#span("refuse.unentitled", () =>
                    this.#describeUnentitled(call, description),
                )) ??
                (await this.#span("refuse.range", () =>
                    this.#describeRange(call, revision, description, build),
                )) ??
                (await this.#span("refuse.databases", () => this.#describeDatabases(build))),
        );
    }

    /** Describe why a build cannot deploy. */
    async #describeRefusal(
        image: Digest,
        build: BuildReader,
        stranded: readonly string[],
        description: PackageDescription | undefined,
    ): Promise<Refusal | undefined> {
        // refuse a build with an unrunnable workload
        if (stranded.length > 0) {
            const message = `workloads ${stranded.join(", ")} have no output on ${this.#options.runtime.name}`;

            return InstallationError.of("RELEASE_UNSUPPORTED", message);
        }

        // refuse a package with handlers that nothing runs: its build's handler workload, or the store
        const hasHandlers = (await HANDLER_KIND.read(build)).length > 0;
        const isHosted = this.#isStored(image);
        const isServed =
            isHosted ||
            Object.values(build.manifest.outputs).some((output) =>
                Object.values(output.workloads).some((workload) => workload.kind === "handler"),
            );
        if (hasHandlers && !isServed) {
            const message = `${build.manifest.package.name} has handlers, but its build's workloads do not run them`;

            return InstallationError.of("HANDLER_BLOCKED", message);
        }

        // refuse a package declaring mounts its build's workloads and the store do not answer
        const isAdapted = Object.keys(description?.mounts ?? {}).length > 0;
        const isAnswered =
            isHosted ||
            Object.values(build.manifest.outputs).some((output) =>
                Object.values(output.workloads).some((workload) => workload.kind === "call"),
            );
        if (isAdapted && !isAnswered) {
            const message = `${build.manifest.package.name} declares mounts, but its build's workloads do not answer them`;

            return InstallationError.of("MOUNT_BLOCKED", message);
        }

        // refuse an object type of its own the package does not export, besides the engine's
        const owner = BuildManifest.package(build.manifest);
        const engine = ENGINE_TYPES.filter((type) => type.package.id === owner.id);
        const exported = new Set([
            ...engine.map((type) => type.name),
            ...(await build.declarations())
                .filter((each) => OBJECT_KIND.has(each))
                .filter((each) => graph.Moniker.packageId(each.symbol) === owner.id)
                .map((each) => each.name),
        ]);
        const missing = Object.values(description?.objects ?? {})
            .filter(({ packageId }) => packageId === owner.id)
            .map(({ type }) => type)
            .find((type) => !exported.has(type));
        if (missing !== undefined) {
            return InstallationError.of(
                "BUILD_BLOCKED",
                `cannot deploy '${owner.name}': missing export of object '${missing}'`,
            );
        }

        // refuse allowing a capability or granting a directory the build does not declare
        const undeclared = this.#describeUndeclaredGrants(build, description);

        return undeclared === undefined
            ? undefined
            : InstallationError.of("CAPABILITY_BLOCKED", undeclared);
    }

    /** Describe an enabled capability needing a feature the space's account lacks. */
    async #describeUnentitled(
        call: InstallationCall,
        description: PackageDescription | undefined,
    ): Promise<Refusal | undefined> {
        // check nothing on a machine enforcing no entitlements
        if (!this.#options.isEnforcingEntitlements) {
            return undefined;
        }

        // list the features the capabilities require
        const needed = this.#features(description);

        // refuse the first feature the account's entitlements leave out
        const placed = present(
            await call
                .read(space)
                .findFirst({ where: { id: space.identifier(call.target.scope) } }),
            `the space ${call.target.scope}`,
        );
        const plan = Entitlement.of(
            this.#options.database,
            account.identifier(placed.scope),
            Scope.universe.id,
        );
        for (const { name, feature } of needed) {
            const condition = await plan.decide({ kind: "feature", feature }, call.now);
            if (condition.status !== "true") {
                return InstallationError.of(
                    "CAPABILITY_BLOCKED",
                    `cannot use capability '${name}': needs '${feature.name}': ${condition.message}`,
                );
            }
        }

        return undefined;
    }

    /** List the features the capabilities require, with the capability needing each. */
    #features(
        description: PackageDescription | undefined,
    ): { readonly name: string; readonly feature: FeatureReference }[] {
        return Object.entries(description?.capabilities ?? {}).flatMap(([name, capability]) =>
            (capability.features ?? []).map((feature) => ({ name, feature })),
        );
    }

    /** Read the inputs a deploy applies against now. */
    async #inputs(
        call: InstallationCall,
        revision: InstallationRevision,
        description: PackageDescription | undefined,
        image: Digest,
    ): Promise<InstallationInputs> {
        // read the releases of the packages it requires, and the features it needs
        const reader: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };
        const served = this.#options.space;
        const required = Installation.requires(this.#target, revision);
        const releases = await served.releases(
            reader,
            required.map((entry) => entry.package.id),
        );
        const features = this.#features(description).map((each) => each.feature);

        return {
            machine: served.machine.describe(),
            image: InstallationController.#image(served, image),
            features,
            requirements: releases,
        };
    }

    /** Refuse a package the application requires at a release outside the range it requires. */
    async #describeRange(
        call: InstallationCall,
        revision: Pick<InstallationRevision, "dependencies">,
        description: PackageDescription | undefined,
        build: BuildReader,
    ): Promise<Refusal | undefined> {
        // read the installations of the packages it requires, and the release each runs or would run
        const target = this.#target;
        const reader: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };
        const required = Installation.requires(target, revision);
        const { installed, missing } = await this.#options.space.meet(reader, required);
        const releases = await this.#options.space.releases(
            reader,
            required.map((entry) => entry.package.id),
        );

        // refuse an installed or missing package at a release outside the application's range
        for (const entry of required) {
            const { id, name } = entry.package;
            const release = releases[id] ?? null;
            const range = build.manifest.requires[name];
            const isInstalled = installed.some((row) => row.packageId === id);
            const isMissing = missing.includes(entry);
            if (
                (isInstalled || isMissing) &&
                release !== null &&
                range !== undefined &&
                !Version.meets(release, range)
            ) {
                const runs = isInstalled ? "the space runs" : "the machine provides";

                return InstallationError.of(
                    "DEPENDENCY_BLOCKED",
                    `cannot deploy installation '${target.name}': needs '${name}' at '${range}', but ${runs} '${release}'`,
                );
            }
        }

        return undefined;
    }

    /** Wait while the space does not serve a package it requires or a type it is granted. */
    async #waitForSpace(
        call: InstallationCall,
        description: PackageDescription | undefined,
        revision: InstallationRevision,
    ): Promise<boolean> {
        // find the packages it waits for the space to serve
        const target = this.#target;
        const unserved = await describeUngranted(call, target, revision, description);
        if (unserved === undefined) {
            return false;
        }

        // skip its deploy until a required package resolves, or a granted one serves another revision
        const { scope } = target;
        const { required, granted } = unserved;
        const rows = await call
            .read(installation)
            .findMany({ where: { scope, packageId: { in: granted } } });
        const served = rows.flatMap((row) => (row.current === null ? [] : [row.current.id]));
        const waits = [
            ...(required.length === 0
                ? []
                : [{ scope, packageId: { in: required }, desired: { isNotNull: true } }]),
            ...(granted.length === 0
                ? []
                : [
                      {
                          scope,
                          packageId: { in: granted },
                          current:
                              served.length === 0 ? { isNotNull: true } : { id: { notIn: served } },
                      },
                  ]),
        ];
        const fields = {
            waits: [
                {
                    table: installation.table[TABLE].sqlName,
                    condition: waits.length === 1 ? nth(waits, 0) : { OR: waits },
                },
            ],
        };
        await call.observe(
            installation,
            target,
            { ...Installation.waiting("WaitingForSpace", unserved.message), fields },
            DEPLOYED_CONDITION,
        );

        return true;
    }

    /** Describe the databases a build declares that the space's main database refuses. */
    async #describeDatabases(build: BuildReader): Promise<Refusal | undefined> {
        // read the database declarations
        const declarations = await build.declarations();
        const databases = declarations.filter((declaration) => DatabaseKind.has(declaration));
        if (databases.length === 0) {
            return undefined;
        }

        // refuse them, since the space's main database stores every installation's tables
        const names = databases.map((declaration) => declaration.name).join(", ");
        const message = `${this.#target.packageId} declares the databases ${names}: the space's main database keeps every installation's tables`;

        return InstallationError.of("DATABASE_BLOCKED", message);
    }

    /** Describe the wait for an approval of the upgrade to a build, none for a first deploy. */
    async #waitForApproval(
        call: InstallationCall,
        chosen: ChosenBuild,
    ): Promise<Report | undefined> {
        // pass a first deploy
        const target = this.#target;
        const running = Installation.revision(target);
        if (running === null) {
            return undefined;
        }

        // plan the upgrade from the revision it runs
        const found = await call
            .read(installationRevision.table)
            .findFirst({ where: { id: running.id } });
        const applied = present(found, `revision ${running.id}`);
        const { image } = chosen;
        const { crypto } = call.environment;
        const build = await this.#options.space.root(target.packageId, image);
        const plan = await this.#planUpgrade(applied, build, image, crypto);
        const waiting = await Rollout.waiting(target, plan, crypto);
        if (waiting === undefined) {
            return undefined;
        }

        // join the plan with those of its resources, as its managers are asked for them
        const { conditions, generation } = target;
        const decision = present(waiting.decision, "the wait's decision");
        const planned = { ...decision, observedGeneration: generation, changedAt: call.now };
        const rollout = await Rollout.read(
            call,
            await this.#options.binder.plannedResources(call, target.scope),
            { ...target, plan, conditions: { ...conditions, [PLANNED_CONDITION]: planned } },
            crypto,
        );

        // refuse a build the space cannot run, or whose plan its managers rejected
        const description = await PackageDescription.of(build);
        const refusal =
            (await this.#findRefusal(call, image, build, description, chosen)) ??
            (await rollout.findRejection(call, crypto));

        return refusal === undefined
            ? waiting
            : { ...waiting, ...ObjectController.failed(Failure.of(refusal)) };
    }

    /** Split a revision's workloads into fresh ones and the active deployments they replace. */
    async #partition(
        call: InstallationCall,
        revision: InstallationRevision,
        workloads: readonly BuildWorkload[],
        live: readonly Deployment[],
    ): Promise<{ readonly fresh: BuildWorkload[]; readonly replaced: Deployment[] }> {
        // reuse the active deployments of the revision's workloads, a binding change making another revision
        const active = live.filter((entry) => entry.status === "active");
        const chosen = active.filter((entry) => isChosen(entry, revision, workloads));

        // deploy the other workloads anew in place of the other active deployments
        const fresh = workloads.filter(
            (workload) => !chosen.some((entry) => entry.workload === workload.name),
        );
        const replaced = active.filter((entry) => !chosen.includes(entry));

        return { fresh, replaced };
    }

    /** Report whether a requirement calls an installation with no address or selection. */
    #isUnaddressed(requirement: ResourceRequirement): boolean {
        return (
            requirement.kind === InstallationKind.name &&
            InstallationBindingSpec.parse(requirement.spec).address === undefined &&
            this.#target.bindings[requirement.package.id]?.[requirement.name] === undefined
        );
    }

    /** Describe the installation requirements of the application without an address. */
    #describeUnboundInstallations(
        revision: InstallationRevision,
        requirements: readonly ResourceRequirement[],
    ): Refusal | undefined {
        // list the installation requirements with no address of their own that the revision leaves unbound
        const bound = revision.bindings;
        const unbound = requirements.filter(
            (requirement) =>
                this.#isUnaddressed(requirement) &&
                !bound.some(
                    (entry) =>
                        entry.packageId === requirement.package.id &&
                        entry.name === requirement.name,
                ),
        );
        if (unbound.length === 0) {
            return undefined;
        }
        const names = unbound
            .map((requirement) => `${requirement.package.id} ${requirement.name}`)
            .join(", ");

        return InstallationError.of(
            "BINDING_BLOCKED",
            `cannot apply installations '${names}': bind them to their addresses first`,
        );
    }

    /** Activate a fresh workload's deployment of a revision. */
    async #activate(
        call: InstallationCall,
        revision: InstallationRevision,
        workload: BuildWorkload,
        releases: Releases,
    ): Promise<void> {
        await call.mutate(call.self, [
            deployment.call("create", {
                installation: installation.reference(this.#target.scope, this.#target.id),
                packageId: this.#target.packageId,
                installationRevision: installationRevision.reference(revision.scope, revision.id),
                output: workload.output,
                workload: workload.name,
                runtime: workload.runtime,
                ...releases.served,
                description: workload.description,
                directories: [...workload.directories],
                activatedAt: call.now,
            }),
        ]);
    }

    /** Plan the upgrade steps from an applied revision to the next build, kind by kind. */
    async #planUpgrade(
        previous: Pick<InstallationRevision, "release" | "declarations">,
        next: BuildReader,
        image: Digest,
        crypto: DigestCrypto,
    ): Promise<Plan> {
        // plan nothing for a build with the declarations of the applied one
        const nextDeclarations = await next.declarations();
        if ((await Digest.json(nextDeclarations, crypto)) === previous.declarations) {
            return { steps: [] };
        }

        // read the applied release and its declarations
        const from = previous.release;
        const release = next.manifest.package.version;
        const order = Version.compare(release, from);
        const declarations = await this.#options.blobs.readJson(
            previous.declarations,
            schema.array(graph.Declaration),
        );
        const history = {
            release: from,
            declarations,
            vocabulary: Vocabulary.advance({}, declarations, from),
        };
        const { name } = this.#target;
        const owner = BuildManifest.package(next.manifest);
        const opened = await this.#options.space.builds.image(image);
        let upgrade: Upgrade;
        try {
            // plan only the access that an earlier release adds
            if (order < 0) {
                const described = declarations.filter((each) => PACKAGE_KIND.has(each));
                const compared = await this.#compare(described, from, next, opened);
                const planned = [...compared.values()].flatMap((plan) => plan.steps);
                upgrade = { from, steps: planned.filter((step) => step.risk === "privileged") };
            }
            // plan every change of a later release
            else {
                const compared = await this.#compare(declarations, from, next, opened);
                upgrade = Upgrade.plan(history, owner, nextDeclarations, compared);
            }
        } catch (cause) {
            // tell the caller why no plan reaches the release
            if (!ResourceError.is(cause, "PLAN_BLOCKED")) {
                throw cause;
            }
            const detail = UnreachablePlan.parse(cause.data)
                .problems.map((problem) => `${problem.target}: ${problem.detail}`)
                .join("; ");
            throw InstallationError.of(
                "PLAN_BLOCKED",
                `cannot upgrade installation '${name}' to '${release}': ${detail}`,
                { cause },
            );
        }

        // address each step below the installation's release
        const prefix = Address.join("installation", name, "release", release);

        return {
            steps: upgrade.steps.map((step) => ({
                ...step,
                target: Address.join(prefix, step.target),
            })),
        };
    }

    /** Compare the declarations a next build keeps by their kinds' compare, by address. */
    async #compare(
        declarations: readonly graph.Declaration[],
        from: string,
        next: BuildReader,
        image: BuildImage,
    ): Promise<ReadonlyMap<string, Plan>> {
        // pair the applied declarations with the next build's by kind and name
        const kept = new Map(
            declarations.map((each) => [Address.join(each.kind, each.name), each] as const),
        );
        const nextDeclarations = await next.declarations();

        // find each kind's package in the next build's image
        const entries = await BuildImage.entries(image, (digest) =>
            this.#options.space.builds.get(digest),
        );
        const owner = BuildManifest.package(next.manifest);
        const compared = new Map<string, Plan>();
        for (const after of nextDeclarations) {
            // compare a kept declaration, or a package's first one with itself without access
            const address = Address.join(after.kind, after.name);
            const before = kept.get(address) ?? withoutAccess(after);
            const isSame =
                before !== undefined &&
                canonicalize(before.description) === canonicalize(after.description);
            if (before === undefined || isSame) {
                continue;
            }

            // find the kind's compare function in its package's build
            const opened =
                after.kindPackageId === owner.id
                    ? await this.#options.space.machine.builds.putImage(image)
                    : await this.#kindImage(image, entries, after.kindPackageId);
            const kind = await this.#options.space.root(after.kindPackageId, opened);
            const reference = await kindCompare(kind, after.kind);
            if (reference === undefined) {
                continue;
            }

            // compare both on the machine, by the kind's package code
            const entry = (declaration: graph.Declaration, version: string) => ({
                description: declaration.description,
                symbol: { package: { ...owner, version } },
            });
            const plan = await this.#options.space.runBuildExport(
                opened,
                kind,
                reference,
                [entry(before, from), entry(after, owner.version)],
                {},
                after.kindPackageId,
            );
            compared.set(address, Plan.parse(plan));
        }

        return compared;
    }

    /** Read the image of a package defining a kind: in the next build's, else the linked one. */
    async #kindImage(
        image: BuildImage,
        entries: Readonly<Record<string, DependencyRelease>>,
        packageId: PackageId,
    ): Promise<Digest> {
        // take the builtin the machine links for every build's linked package
        const { builtins } = this.#options.space.machine.distribution;
        const builtin = builtins.get(packageId);
        if (builtin !== undefined) {
            await this.#options.space.pull(packageId, builtin.image);

            return builtin.image;
        }

        // derive the package's image within the next build's, stored where the machine reads it
        const entry = present(
            Object.values(entries).find(
                (each) => each.kind === "destack" && each.package.id === packageId,
            ),
            `the build of the kind package ${packageId}`,
        );

        return await this.#options.space.machine.builds.putImage(
            BuildImage.at(image, entry.manifest),
        );
    }

    /** Decide whether a build runs in the store's process: one the machine ships and trusts. */
    #isStored(image: Digest): boolean {
        return this.#options.space.machine.distribution.images.has(image);
    }

    /** Select a build's workloads: none for a build the store serves, else its own. */
    #selectWorkloads(
        image: Digest,
        build: BuildReader,
        description: PackageDescription | undefined,
    ): {
        readonly workloads: BuildWorkload[];
        readonly stranded: string[];
    } {
        // run nothing for a build the store serves in the machine's process
        if (this.#isStored(image)) {
            return { workloads: [], stranded: [] };
        }

        // list the server workloads, each with the sandbox the package's capabilities unlock
        const target = this.#target;
        const unlocked = PackageDescription.sandbox(description);
        const sandbox = Sandbox.select(
            unlocked,
            HOST_SANDBOX.filter((name) => unlocked[name] !== undefined),
        );
        const offered = Object.entries(build.manifest.outputs).flatMap(([output, described]) =>
            described.runtime === HOST_RUNTIME && described.emit
                ? Object.entries(described.workloads).map(([name, workload]): BuildWorkload => {
                      return {
                          output,
                          name,
                          runtime: HOST_RUNTIME,
                          description: { ...workload, sandbox },
                          directories: sandbox.files === undefined ? [] : target.directories,
                      };
                  })
                : [],
        );

        // pick each workload's output for the machine's runtime
        const runtime = this.#options.runtime.name;
        const workloads: BuildWorkload[] = [];
        const stranded: string[] = [];
        for (const [name, outputs] of Map.groupBy(offered, (entry) => entry.name)) {
            const picked = outputs.find((entry) => entry.runtime === runtime);
            // strand a workload without an output on the machine's runtime
            if (picked === undefined) {
                stranded.push(name);
            }
            // pick the output of the machine's runtime
            else {
                workloads.push(picked);
            }
        }

        return { workloads, stranded };
    }

    /** Describe what the application allows or grants beyond what its build declares. */
    #describeUndeclaredGrants(
        build: BuildReader,
        description: PackageDescription | undefined,
    ): string | undefined {
        // read the directory access the package's capabilities unlock
        const target = this.#target;
        const release = `${target.name} ${build.manifest.package.version}`;
        const unlocked = PackageDescription.sandbox(description);
        const access = unlocked.files?.access;
        const written = target.directories.filter((grant) => grant.access === "write");
        const reaching = target.directories.filter((grant) =>
            DirectoryGrant.isReachingSockets(grant),
        );
        // refuse granting directories without fs
        if (target.directories.length > 0 && access === undefined) {
            return `${release} enables no fs ability to grant directories ${joinPaths(target.directories)}`;
        }
        // refuse writing directories fs declares for reading
        else if (written.length > 0 && access !== "write") {
            return `${release} enables fs for reading only, refusing to grant writing ${joinPaths(written)}`;
        }
        // refuse directories reaching the host's service sockets
        else if (reaching.length > 0) {
            return `${release} may not be granted directories reaching the host's service sockets in /run, /var/run or all of /tmp: ${joinPaths(reaching)}`;
        }

        return undefined;
    }

    /** Read what the binder binds: the objects' tables and the workloads' declarations. */
    async #readRequirements(
        build: BuildReader,
        workloads: readonly BuildWorkload[],
    ): Promise<ResourceRequirement[]> {
        // list the package's own resources and secrets the workloads use
        const packageId = this.#target.packageId;
        const declarations = await build.declarations();
        const used = new Set(
            workloads.flatMap((workload) =>
                [...workload.description.resources, ...workload.description.secrets]
                    .filter((reference) => reference.packageId === packageId)
                    .map((reference) => reference.name),
            ),
        );

        // describe each of its declarations the binder binds for its servers and workloads
        const requirements = declarations
            .filter((declaration) => this.#options.binder.binds(declaration))
            .map((declaration) => describeRequirement(build, declaration));

        // require a description of every used declaration
        const missing = [...used].filter(
            (name) => !requirements.some((entry) => entry.name === name),
        );
        if (missing.length > 0) {
            throw InstallationError.of(
                "DEFINITION_INVALID",
                `build of '${build.manifest.package.name}' is invalid: missing declarations '${missing.join(", ")}' that its machine binds`,
            );
        }

        return requirements;
    }
}

/** Describe what an installation's grant waits for: a package it requires, or a type it lists. */
export async function describeUngranted(
    call: Pick<InstallationCall, "read" | "authorizer">,
    target: Installation,
    revision: InstallationRevision,
    description: PackageDescription | undefined,
): Promise<Ungranted | undefined> {
    // wait for each package it requires that is neither the space's own nor installed at a build
    const own = new Set(Object.values(BOOTSTRAP_PACKAGES).map((handle) => handle.id));
    const required = Installation.requires(target, revision);
    const rows =
        required.length === 0
            ? []
            : await call.read(installation).findMany({
                  where: {
                      scope: target.scope,
                      packageId: { in: required.map((entry) => entry.package.id) },
                  },
              });
    const isResolved = (row: (typeof rows)[number]) =>
        row.desired !== null ||
        InstallationTarget.isPinned({ source: present(row.source, "the installation's source") });
    const waiting = required
        .filter(
            (entry) =>
                !own.has(entry.package.id) &&
                !rows.some((row) => row.packageId === entry.package.id && isResolved(row)),
        )
        .map((entry) => entry.package);

    // and for each type of another package in its space grant whose policy the space has not established
    const granted = PackageDescription.grants(description, "install").space?.space ?? [];
    const unknown = granted
        .filter((permission) => permission.packageId !== target.packageId)
        .filter((permission) => call.authorizer.schema.find(permission) === undefined);
    const types = unknown.map((permission) => `${permission.packageId}/${permission.type}`);
    const unserved = [...new Set([...waiting.map((entry) => entry.name), ...types])];

    return unserved.length === 0
        ? undefined
        : {
              message: `waiting for the space to serve ${unserved.join(", ")}`,
              required: [...new Set(waiting.map((entry) => entry.id))],
              granted: [...new Set(unknown.map((each) => each.packageId))],
          };
}

/** Report whether an active deployment runs a chosen output of the revision. */
function isChosen(
    entry: Deployment,
    revision: InstallationRevision,
    workloads: readonly BuildWorkload[],
): boolean {
    return (
        entry.installationRevision.id === revision.id &&
        workloads.some(
            (workload) =>
                workload.name === entry.workload &&
                workload.output === entry.output &&
                canonicalize(workload.description.sandbox) ===
                    canonicalize(entry.description.sandbox) &&
                canonicalize(workload.directories) === canonicalize(entry.directories),
        )
    );
}

/** List the paths of directory grants. */
function joinPaths(grants: readonly DirectoryGrant[]): string {
    return grants.map((grant) => grant.path).join(", ");
}

/** Read the release a build runs and the oldest caller release its package serves. */
async function servedRelease(build: BuildReader): Promise<{ release: Version; since?: Version }> {
    // take the build's release and the package's oldest served release
    const release = Version.parse(build.manifest.package.version);
    const since = (await PackageDescription.of(build))?.since;

    return since === undefined ? { release } : { release, since };
}

/** Describe a declaration as a requirement. */
function describeRequirement(
    build: BuildReader,
    declaration: Awaited<ReturnType<BuildReader["declarations"]>>[number],
): ResourceRequirement {
    // split a resource's description into its kind and specification
    const owner = BuildManifest.package(build.manifest);
    if (declaration.provisioned === true) {
        const { name, spec } = ResourceDescription.catchall(schema.json()).parse(
            declaration.description,
        );

        return {
            package: owner,
            name,
            kind: declaration.kind,
            kindPackageId: declaration.kindPackageId,
            spec,
        };
    }

    // take another kind's description as its specification
    const { name, ...spec } = OtherDescription.parse(declaration.description);

    return {
        package: owner,
        name,
        kind: declaration.kind,
        kindPackageId: declaration.kindPackageId,
        spec,
    };
}

/** Describe a package's declaration without its access, absent for another kind. */
function withoutAccess(declared: graph.Declaration): graph.Declaration | undefined {
    return PACKAGE_KIND.has(declared)
        ? {
              ...declared,
              description: { ...PackageDescription.parse(declared.description), capabilities: {} },
          }
        : undefined;
}

/** Find the compare function a kind's package declares for a kind, by its export and name. */
async function kindCompare(
    build: BuildReader,
    kind: string,
): Promise<{ readonly subpath: string; readonly name: string } | undefined> {
    // read the comparison the package defines for the kind, from its constructors or its kinds
    const definition = PackageDefinition.read(
        new TextDecoder().decode(await build.load("destack.json")),
        "destack.json",
    );
    const reference = PackageDefinition.comparisons(definition).find(
        (each) => each.kind === kind,
    )?.compare;
    if (reference === undefined) {
        return undefined;
    }

    // split the reference into its export subpath and the function's name
    const [subpath = "", name = ""] = reference.split("#");

    return { subpath, name };
}
