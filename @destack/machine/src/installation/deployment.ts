import { principal } from "@destack/access";
import {
    backup,
    installation,
    Installation,
    Binding,
    Database,
    Deployment,
    deployment,
    type Instance,
    instance,
    installationRevision,
    InstallationRevision,
    dependency,
    type ObjectBindingKind,
    AVAILABLE_CONDITION,
} from "@destack/installation/object";
import type { RevisionOptions } from "../installation/target.ts";
import {
    InstallationBindingState,
    InstallationKind,
    InstallationName,
    type ObjectFollowing,
    type ObjectReconciliation,
    type ObjectServer,
    type ObjectWatch,
    Provisioned,
    Report,
    SYNCED,
} from "@destack/object";
import { Space, space } from "@destack/account/object";
import { ResourceId } from "@destack/resource";
import {
    and,
    eq,
    isNotNull,
    isNull,
    notExists,
    now,
    or,
    Condition,
    type Relation,
    Table,
} from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { type PackageId, type Kind, type Provisioning } from "@destack/package";
import {
    type Digest,
    nth,
    type JsonValue,
    schema,
    type Identifier,
    present,
    Version,
} from "@destack/schema";
import { RetryPolicy, abortable } from "@destack/environment";
import { Scope, replica } from "@destack/sync";
import { Failure } from "@destack/error";
import {
    InstanceExit,
    type InstanceSpec,
    type Runtime,
    type WorkloadInstallation,
    type WorkloadResource,
    type WorkloadServed,
} from "../runtime/index.ts";
import type { BuildReader } from "@destack/package/manifest";
import { MAIN_DATABASE } from "@destack/installation/declare";
import { InstallationError } from "@destack/installation/error";
import type { ProviderIndex } from "../resource/resource.ts";

/** The deployment an instance runs. */
const INSTANCE_DEPLOYMENT: Relation = {
    table: deployment.table,
    cardinality: "one",
    on: { kind: "key", column: "id", parent: "deploymentId" },
};

/** The deployments of an installation. */
const INSTALLATION_DEPLOYMENTS: Relation = {
    table: deployment.table,
    cardinality: "many",
    on: { kind: "key", column: "installationId", parent: "id" },
};

/** The start and the end of a restore of the space. */
const RESTORE: ObjectWatch = {
    table: backup.table,
    fields: ["restore"],
    on: { scope: "scope" },
    isObserving: true,
};

/** The instance statuses of a recorded workload not stopped for good. */
const UNSTOPPED_STATUSES = ["starting", "running", "failed"] as const;

/** How long an instance's workload may start before it fails: a minute, as startup probes allow. */
const START_MILLISECONDS = 60_000;

/** How a failed instance restarts: a second, doubling, at most a minute apart. */
const RESTART = RetryPolicy.of({ maximumInterval: 60_000 });

/** How long an instance runs before its restarts reset: ten minutes, as Kubernetes waits. */
const STABLE_MILLISECONDS = 600_000;

/** What a machine runs deployments with: its identity, its runtime and its builds. */
export interface DeploymentOptions {
    /** The machine serving the spaces. */
    readonly machine: Identifier<"machine">;
    /** The runtime running the instances. */
    readonly runtime: Runtime;
    /** The space whose builds are read, through to its machine's builds and forges. */
    readonly space: RevisionOptions["space"];
    /** The providers of the machine's resource kinds, with the object each kind's resources are. */
    readonly providers: ProviderIndex;
    /** The kinds of package objects that bindings target other than resources, such as secrets. */
    readonly bindingKinds: readonly ObjectBindingKind[];
    /** The images this machine runs host installations from. */
    readonly trusted: ReadonlySet<Digest>;
}

/** A resource a deployment binds, with its kind and readiness. */
interface BoundResource {
    /** The package declaring the binding. */
    readonly packageId: PackageId;
    /** The declaration's name within its package. */
    readonly name: string;
    /** The resource. */
    readonly id: ResourceId;
    /** The space of the resource. */
    readonly scope: Identifier<"space">;
    /** The resource kind, such as database. */
    readonly kind: Kind<schema.Schema, Provisioning>["name"];
    /** The declared specification. */
    readonly spec: JsonValue;
    /** The provider's reference once provisioned. */
    readonly reference: string | null;
    /** The provider of the resource once provisioned. */
    readonly provider: string | null;
    /** Whether it serves: provisioned at its current generation, or supplied by a person. */
    readonly isApplied: boolean;
}

/** Serve deployments: roll each out on this machine's runtimes. */
export function deploymentServer(options: DeploymentOptions): ObjectServer<typeof deployment> {
    return {
        controllers: [
            {
                name: "run",
                when: { status: { in: ["active", "draining", "stopping"] } },
                reads: [
                    // wake an installation's live deployments once an instance of one changes
                    {
                        table: instance.table,
                        fields: ["status", "machineId", "restarts", "restartAt"],
                        path: [INSTANCE_DEPLOYMENT],
                        on: { installationId: "installationId" },
                    },
                    // wake an installation's draining deployments once another of it turns active or retires
                    {
                        table: deployment.table,
                        where: { status: { in: ["active", "retired"] } },
                        fields: ["status"],
                        on: { installationId: "installationId" },
                    },
                    // wake the space's live deployments once it stops or starts being primary here, as Space.primary.where reads
                    { table: Scope.table, fields: ["fencedAt"], on: { scope: "scope" } },
                    { table: replica, fields: [], on: { scope: "scope" } },
                    // wake them once a restore ends
                    RESTORE,
                ],
                reconcile: async (reconciliation) => {
                    // reconcile a deployment of a served space the machine runs
                    const id = nth(reconciliation.rows, 0).id;
                    const reconciler = await DeploymentReconciler.read(id, reconciliation, options);

                    return reconciler?.reconcile();
                },
            },
        ],
    };
}

/** Serve instances: run this machine's on its runtimes, and record one stopped. */
export function instanceServer(options: DeploymentOptions): ObjectServer<typeof instance> {
    return {
        methods: {
            stop: (call) =>
                call.update({
                    status: "stopped",
                    stoppedAt: call.now,
                    observedAt: call.now,
                    reason: "Stopped",
                    message: "",
                }),
        },
        controllers: [
            {
                // run this machine's instances, as a node's agent runs its pods
                name: "run",
                when: {
                    machine: { id: options.machine },
                    status: { in: [...UNSTOPPED_STATUSES] },
                },
                // keep a worker per instance, as a node's agent keeps one per pod
                concurrency: Infinity,
                reads: [
                    // see each save of the installation's checkout
                    {
                        table: installation.table,
                        fields: ["savedAt"],
                        path: [INSTALLATION_DEPLOYMENTS],
                        on: { deploymentId: "id" },
                    },

                    // see the end of a restore
                    RESTORE,

                    // see each change of a resource of the space, and each of its provisioner's decisions
                    ...options.providers.objects().map((object): ObjectWatch => ({
                        table: object.table,
                        fields: ["spec", "reference", "provider", "generation", "conditions"],
                        on: { scope: "scope" },
                        isObserving: true,
                    })),

                    // see each settled state of a resource of the space
                    ...options.providers.objects().flatMap((object): ObjectWatch[] => {
                        const type = Provisioned.states(object);

                        return type === undefined
                            ? []
                            : [
                                  {
                                      table: type.table,
                                      fields: ["status"],
                                      on: { scope: "scope" },
                                      isObserving: true,
                                  },
                              ];
                    }),
                ],
                follow: async (following) => {
                    // run the instance while it matches, a step per change, reporting caught up once
                    const { id } = Table.record(instance.table, nth(following.rows, 0));
                    let isSynced = false;
                    const synced = () => {
                        if (!isSynced) {
                            isSynced = true;
                            following.synced();
                        }
                    };
                    const worker = { ...following, synced };
                    while (!following.signal.aborted) {
                        // read the instance as it is now, waiting on its changes from here on
                        const changed = following.changed();
                        const recorded = await following.database
                            .snapshot()
                            .read(instance.table)
                            .findFirst({ where: { id } });
                        const reconciler =
                            recorded === undefined
                                ? undefined
                                : await InstanceReconciler.read(
                                      recorded.deployment.id,
                                      worker,
                                      options,
                                  );

                        // step it, else wait for a change to an instance of a deployment this machine does not run
                        if (recorded !== undefined && reconciler !== undefined) {
                            await reconciler.run(recorded, changed);
                        } else {
                            synced();
                            await abortable(changed, following.signal);
                        }
                    }
                },
            },
            {
                // clear a failed instance's restart once its backoff passed, which wakes its deployment
                name: "restart",
                when: { status: "failed", restartAt: { lte: now } },
                reconcile: async ({ rows, mutate }) => {
                    await mutate(
                        rows.map((row) =>
                            instance.call("update", { ...instance.target(row), restartAt: null }),
                        ),
                    );
                },
            },
        ],
    };
}

/** Stop a space's instances on the runtime running them, the given installations' last. */
export async function stopInstances(
    database: DatabaseConnection,
    spaceId: Identifier<"space">,
    runtime: Runtime,
    last: ReadonlySet<Identifier<"installation">> = new Set(),
): Promise<void> {
    // read the space's instances with their runtimes, whatever their records say
    const instances = await database
        .select({
            id: instance.table.id,
            runtime: deployment.table.runtime,
            installationId: deployment.table.installationId,
        })
        .from(instance.table)
        .innerJoin(deployment.table, eq(deployment.table.id, instance.table.deploymentId))
        .where(eq(instance.table.scope, spaceId));

    // stop the others first, then the given installations', as a sidecar outlives its pod's containers
    const first = instances.filter((running) => !last.has(running.installationId));
    const second = instances.filter((running) => last.has(running.installationId));
    for (const running of [...first, ...second]) {
        // stop it, aborting a start in progress, which leaves one not running as it is
        if (runtime.name === running.runtime) {
            await runtime.stop(running.id);
        }
    }
}

/** The reconciler of one deployment of a served space this machine runs: its desired instances. */
class DeploymentReconciler {
    /** The deployment. */
    readonly #current: Deployment;
    /** Its instances not stopped for good. */
    readonly #recorded: readonly Instance[];
    /** The reconciliation running as the store's principal. */
    readonly #reconciliation: ObjectReconciliation;
    /** What the machine runs deployments with. */
    readonly #options: DeploymentOptions;

    /** Reconcile a deployment with its recorded instances. */
    constructor(
        current: Deployment,
        recorded: readonly Instance[],
        reconciliation: ObjectReconciliation,
        options: DeploymentOptions,
    ) {
        // store the deployment with its instances, the reconciliation and the options
        this.#current = current;
        this.#recorded = recorded;
        this.#reconciliation = reconciliation;
        this.#options = options;
    }

    /** Read a deployment of a served space the machine runs, with its recorded instances. */
    static async read(
        id: string,
        reconciliation: ObjectReconciliation,
        options: DeploymentOptions,
    ): Promise<DeploymentReconciler | undefined> {
        // read the deployment of a served space that the machine runs
        const { database } = reconciliation;
        const current = await readServed(id, database, options);
        if (current === undefined) {
            return undefined;
        }

        // read its recorded instances
        const recorded = await database
            .snapshot()
            .read(instance.table)
            .findMany({
                where: {
                    deployment: { id: current.id },
                    status: { in: [...UNSTOPPED_STATUSES] },
                },
            });

        return new DeploymentReconciler(current, recorded, reconciliation, options);
    }

    /** Run the instance of an active deployment, and stop the instances of one no longer active. */
    async reconcile(): Promise<void> {
        // leave an active deployment on a runtime this machine lacks
        const isRunnable = this.#options.runtime.name === this.#current.runtime;
        if (this.#current.status === "active" && !isRunnable) {
            return;
        }
        // run the active deployment's instance
        else if (this.#current.status === "active") {
            return this.#runActive();
        }
        // let a draining deployment serve until the deployment replacing it runs
        else if (
            this.#current.status === "draining" &&
            this.#recorded.length > 0 &&
            !(await this.#isReplaced())
        ) {
            return;
        }
        // stop the instances of a deployment no longer active, running only this machine's
        else if (this.#recorded.length > 0) {
            const own = this.#recorded.filter(
                (entry) => entry.machine.id === this.#options.machine,
            );
            for (const stopped of isRunnable ? own : []) {
                await runtimeOf(this.#current, this.#options).stop(stopped.id);
            }
            await this.#reconciliation.mutate([
                ...this.#recorded.map((row) => instance.call("stop", instance.target(row))),
                ...(await decideRun(
                    this.#reconciliation.database,
                    this.#current,
                    this.#stopped(this.#recorded),
                )),
            ]);
        }
        // retire a draining or stopping deployment once none of its instances runs
        else if (this.#current.status === "draining" || this.#current.status === "stopping") {
            await this.#reconciliation.mutate([
                deployment.call("update", {
                    ...deployment.target(this.#current),
                    status: "retired",
                    retiredAt: this.#reconciliation.now,
                }),
            ]);
        }

        return;
    }

    /** Keep one instance of an active deployment on this machine, stopping other machines'. */
    async #runActive(): Promise<void> {
        // stop the instances of other machines
        const machine = this.#options.machine;
        const foreign = this.#recorded.filter((entry) => entry.machine.id !== machine);
        if (foreign.length > 0) {
            await this.#reconciliation.mutate([
                ...foreign.map((row) => instance.call("stop", instance.target(row))),
                ...(await decideRun(
                    this.#reconciliation.database,
                    this.#current,
                    this.#stopped(foreign),
                )),
            ]);
        }

        // record this machine's instance starting unless one is, which instance.run runs
        if (!this.#recorded.some((entry) => entry.machine.id === machine)) {
            await this.#start();
        }
    }

    /** Read instances as their stop records them, for the run condition decided with it. */
    #stopped(instances: readonly Instance[]): Instance[] {
        return instances.map((entry) => ({ ...entry, status: "stopped" as const }));
    }

    /** Report whether a draining deployment may stop. */
    async #isReplaced(): Promise<boolean> {
        // stop once no active deployment replaces the workload
        const current = this.#current;
        const database = this.#reconciliation.database;
        const [replacing] = await database
            .select({ id: deployment.table.id, since: deployment.table.since })
            .from(deployment.table)
            .where(
                and(
                    eq(deployment.table.installationId, current.installation.id),
                    eq(deployment.table.workload, current.workload),
                    eq(deployment.table.status, "active"),
                ),
            );
        if (replacing === undefined) {
            return true;
        }

        // serve until the replacement runs an instance
        const [running] = await database
            .select({ id: instance.table.id })
            .from(instance.table)
            .where(
                and(
                    eq(instance.table.deploymentId, replacing.id),
                    eq(instance.table.status, "running"),
                ),
            );
        if (running === undefined) {
            return false;
        }
        // stop once the replacement serves every release
        else if (replacing.since === null) {
            return true;
        }

        return this.#servesPinned(replacing.since);
    }

    /** Report whether every serving caller in the space is pinned to a release since one. */
    async #servesPinned(since: Version): Promise<boolean> {
        // read the pinned releases of the serving callers of the deployment's installation
        const current = this.#current;
        const database = this.#reconciliation.database;
        const [called] = await database
            .select({ name: installation.table.name })
            .from(installation.table)
            .where(eq(installation.table.id, current.installation.id));
        const name = present(
            present(called, `installation ${current.installation.id}`).name,
            `the name of installation ${current.installation.id}`,
        );
        const dependencies = await database
            .select({ id: dependency.table.id })
            .from(dependency.table)
            .where(
                and(
                    eq(dependency.table.scope, current.scope),
                    eq(dependency.table.reference, name),
                ),
            );
        const callers = new Set<string>(dependencies.map((entry) => entry.id));
        const pinned = (await runningRevisions(database, current.scope)).flatMap((revision) =>
            revision.bindings
                .filter((entry) => entry.targetSpaceId === null && callers.has(entry.target))
                .map((entry) => ({ name: entry.name, states: revision.states })),
        );

        // serve while one caller is pinned to a release the replacement no longer serves, as its revision records
        const { blobs } = this.#reconciliation.store;
        const releases = await Promise.all(
            pinned.map(async (entry) => {
                const state = present(
                    entry.states[entry.name],
                    `the pinned release of ${entry.name}`,
                );

                return (await blobs.readJson(state, InstallationBindingState)).release;
            }),
        );

        return releases.every((release) => Version.compare(release, since) >= 0);
    }

    /** Record a new instance of the deployment on this machine. */
    async #start(): Promise<Instance> {
        // record the instance starting on this machine
        const current = this.#current;
        const [started] = await this.#reconciliation.mutate([
            instance.call("create", {
                ...instance.in(current.scope),
                deployment: deployment.reference(current.scope, current.id),
                machine: principal.machine.reference(Scope.universe.id, this.#options.machine),
                status: "starting",
                observedAt: this.#reconciliation.now,
            }),
        ]);

        return present(started, `the instance of ${current.id}`);
    }
}

/** The reconciler of this machine's instances of a deployment, as a node's agent runs its pods. */
class InstanceReconciler {
    /** The deployment the instance runs. */
    readonly #current: Deployment;
    /** The reconciliation running as the store's principal. */
    readonly #reconciliation: ObjectFollowing;
    /** What the machine runs deployments with. */
    readonly #options: DeploymentOptions;

    /** Reconcile this machine's instances of a deployment. */
    constructor(current: Deployment, reconciliation: ObjectFollowing, options: DeploymentOptions) {
        // store the deployment, the reconciliation and the options
        this.#current = current;
        this.#reconciliation = reconciliation;
        this.#options = options;
    }

    /** Read an active deployment of a served space on a runtime this machine runs. */
    static async read(
        id: string,
        reconciliation: ObjectFollowing,
        options: DeploymentOptions,
    ): Promise<InstanceReconciler | undefined> {
        // read the deployment, leaving one inactive or on a runtime this machine lacks
        const current = await readServed(id, reconciliation.database, options);
        const isRunnable = current?.status === "active" && options.runtime.name === current.runtime;

        return current === undefined || !isRunnable
            ? undefined
            : new InstanceReconciler(current, reconciliation, options);
    }

    /** Take one step toward running an instance, waiting for what moves it next or for a change. */
    async run(recorded: Instance, changed: Promise<void>): Promise<void> {
        // leave a failed instance until its backoff passes or its checkout saves
        const { clock } = this.#reconciliation.store;
        const running = runtimeOf(this.#current, this.#options);
        const isSaved = await this.#isSavedSince(recorded);
        if (recorded.status === "failed" && recorded.restartAt !== null && !isSaved) {
            this.#reconciliation.synced();
            await this.#first([changed]);

            return;
        }
        // record a running instance, then wait for its workload to exit unasked, which restarts it at once
        else if (running.isRunning(recorded.id)) {
            if (recorded.status !== "running") {
                await this.#observe(recorded, {
                    status: "running",
                    startedAt: clock.now(),
                    stoppedAt: null,
                    ready: [null, ""],
                });
            }
            this.#reconciliation.synced();
            const exit = await this.#first([
                running.exited(recorded.id),
                changed.then(() => undefined),
            ]);
            if (exit !== undefined) {
                // restart one that ran stably as if it never failed before
                const stoppedAt = clock.now();
                const isStable =
                    recorded.startedAt !== null &&
                    stoppedAt - recorded.startedAt >= STABLE_MILLISECONDS;
                await this.#observe(recorded, {
                    status: "failed",
                    ...(isStable ? { restarts: 0 } : {}),
                    stoppedAt,
                    ready: ["Exited", InstanceExit.describe(exit)],
                });
            }

            return;
        }

        // wait until every bound resource applied its current generation, observing which
        const bindings = await this.#readBindings();
        const resources = await this.#readResources(bindings);
        const waiting = InstanceReconciler.#waiting(resources);
        if (waiting.length > 0) {
            const names = waiting.map((entry) => entry.id).join(", ");
            await this.#observe(recorded, {
                status: recorded.status === "failed" ? "starting" : recorded.status,
                ready: ["WaitingForResources", `resources ${names} are not applied`],
            });
            this.#reconciliation.synced();
            await this.#first([changed]);

            return;
        }

        // wait for the stack to revise a superseded host installation
        const snapshot = this.#reconciliation.database.snapshot();
        const built = await InstallationRevision.build(
            snapshot,
            this.#current.installationRevision.id,
        );
        const installed = present(
            await snapshot
                .read(installation.table)
                .findFirst({ where: { id: this.#current.installation.id } }),
            `the installation ${this.#current.installation.id}`,
        );
        if (Installation.isSuperseded(installed, built.image, this.#options.trusted)) {
            const message = "waiting for the host to move it to a release this machine runs";
            await this.#observe(recorded, {
                status: recorded.status === "failed" ? "starting" : recorded.status,
                ready: ["WaitingForHost", message],
            });
            this.#reconciliation.synced();
            await this.#first([changed]);

            return;
        }

        // record the instance starting, restarting a failed one in place, its deadline counting from then
        const isStarting = recorded.status === "starting" && recorded.reason === "Starting";
        const since = isStarting ? recorded.observedAt : clock.now();
        const restarts = recorded.status === "failed" ? recorded.restarts + 1 : recorded.restarts;
        await this.#observe(recorded, {
            status: "starting",
            restarts,
            restartAt: null,
            ready: ["Starting", "its workload starts"],
        });

        // describe the start, recording a start it refuses
        let spec: InstanceSpec;
        try {
            spec = await this.#spec(recorded, installed, built.image, bindings, resources);
        } catch (error) {
            const { message } = Failure.of(error);
            await this.#recordFailure(recorded, restarts, message, "StartFailed");

            return;
        }

        // start it or join its start in progress, recording a failure or a start past its deadline
        this.#reconciliation.synced();
        const deadline = new AbortController();
        const outcome = await this.#first<"started" | "late" | { readonly failure: Failure }>([
            running.start(spec).then(
                () => "started" as const,
                (error: unknown) => ({ failure: Failure.of(error) }),
            ),
            clock
                .sleep(Math.max(0, since + START_MILLISECONDS - clock.now()), deadline.signal)
                .then(() => "late" as const),
        ]).finally(() => deadline.abort());
        if (outcome === "late") {
            const message = `its workload did not serve within ${START_MILLISECONDS} ms`;
            await this.#recordFailure(recorded, restarts, message, "StartTimeout");
            await running.stop(recorded.id);
        } else if (outcome !== undefined && outcome !== "started") {
            await this.#recordFailure(recorded, restarts, outcome.failure.message, "StartFailed");
        }
    }

    /** Report whether a failed instance's checkout saved after it stopped. */
    async #isSavedSince(recorded: Instance): Promise<boolean> {
        // read the save of a failed instance's installation
        if (recorded.status !== "failed" || recorded.stoppedAt === null) {
            return false;
        }
        const installed = present(
            await this.#reconciliation.database
                .snapshot()
                .read(installation.table)
                .findFirst({ where: { id: this.#current.installation.id } }),
            `the installation ${this.#current.installation.id}`,
        );

        return installed.savedAt !== null && installed.savedAt > recorded.stoppedAt;
    }

    /** Wait for the first of some outcomes, absent once the follow stops first. */
    async #first<Outcome>(outcomes: readonly Promise<Outcome>[]): Promise<Outcome | undefined> {
        // settle with the first outcome, or with nothing once the follow stops
        const { signal } = this.#reconciliation;
        const stopped = Promise.withResolvers<undefined>();
        const stop = () => stopped.resolve(undefined);
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) {
            stop();
        }
        try {
            return await Promise.race([...outcomes, stopped.promise]);
        } finally {
            signal.removeEventListener("abort", stop);
        }
    }

    /** Record an instance failed to start, restarting after a backoff drawn from its restarts. */
    async #recordFailure(
        recorded: Instance,
        restarts: number,
        message: string,
        reason: "StartFailed" | "StartTimeout",
    ): Promise<void> {
        // record the failure, restarting after the backoff drawn from the instance and its restarts
        const stoppedAt = this.#reconciliation.store.clock.now();
        const drawn = RetryPolicy.draw(`${recorded.id} ${restarts + 1}`);
        const backoff = RetryPolicy.interval(RESTART, restarts + 1, () => drawn);
        await this.#observe(recorded, {
            status: "failed",
            restarts,
            stoppedAt,
            restartAt: stoppedAt + backoff,
            ready: [reason, message],
        });
    }

    /** List the bound resources yet to apply their current generation. */
    static #waiting(resources: readonly BoundResource[]): BoundResource[] {
        return resources.filter((entry) => !entry.isApplied);
    }

    /** Describe an instance's start from the revision's build with its resources. */
    async #spec(
        recorded: Instance,
        installed: Installation,
        image: Digest,
        bindings: readonly Binding[],
        resources: readonly BoundResource[],
    ): Promise<InstanceSpec> {
        // start the workload as its installation, by its name, with its bindings
        const current = this.#current;
        const reader = await this.#options.space.root(installed.packageId, image);

        return {
            instanceId: recorded.id,
            installationId: current.installation.id,
            name: present(installed.name, `the name of installation ${installed.id}`),
            scope: current.scope,
            deploymentId: current.id,
            build: reader,
            code: installed.source.kind === "checkout" ? "development" : "image",
            image,
            output: current.output,
            workload: current.workload,
            kind: current.description.kind,
            isStandby:
                current.description.kind === "handler" &&
                recorded.status !== "failed" &&
                (installed.current === null || recorded.startedAt !== null),
            sandbox: current.description.sandbox,
            directories: current.directories,
            served: this.#served(bindings),
            installations: await InstanceReconciler.#installations(bindings, reader),
            resources: resources
                .filter((entry) => InstanceReconciler.#isUsed(current.description, entry))
                .map((entry) => this.#workloadResource(entry)),
            settings: await this.#options.space.settings(
                this.#reconciliation.database,
                await reader.declarations(),
                current.installation.id,
            ),
        };
    }

    /** Report whether a workload uses a bound resource, as its description lists it. */
    static #isUsed(
        description: Deployment["description"],
        resource: Pick<BoundResource, "packageId" | "name">,
    ): boolean {
        return description.resources.some(
            (used) => used.packageId === resource.packageId && used.name === resource.name,
        );
    }

    /** Read the bound resources of each kind the providers serve, by the bindings' targets. */
    async #readResources(bindings: readonly Binding[]): Promise<BoundResource[]> {
        // read each kind's bound resources at once
        const providers = this.#options.providers;
        const found: BoundResource[] = [];
        for (const object of providers.objects()) {
            const bound = bindings.filter((entry) => object.identifies(entry.target));
            if (bound.length === 0) {
                continue;
            }
            const rows = await this.#reconciliation.database
                .select()
                .from(object.table)
                .where(object.withIds(bound.map((entry) => entry.target)));

            // pair each binding with its resource, an external one applied once it exists
            const kind = providers.kind(object);
            const isExternal = kind.provisioned.management === "external";
            for (const entry of bound) {
                const row = present(
                    rows.find((each) => each.id === entry.target),
                    `resource ${entry.target}`,
                );
                found.push({
                    packageId: entry.packageId,
                    name: entry.name,
                    id: row.id,
                    scope: row.scope,
                    kind: kind.name,
                    spec: row.spec,
                    reference: row.reference,
                    provider: row.provider,
                    isApplied: isExternal || Provisioned.isSynced(row),
                });
            }
        }

        return found;
    }

    /** Read what the deployment runs with: its revision's bindings, and main if it keeps tables. */
    async #readBindings(): Promise<Binding[]> {
        // read the revision the deployment runs
        const current = this.#current;
        const snapshot = this.#reconciliation.database.snapshot();
        const revision = present(
            await snapshot
                .read(installationRevision.table)
                .findFirst({ where: { id: current.installationRevision.id } }),
            `revision ${current.installationRevision.id}`,
        );

        // add the space's main database at its current generation, which its migrations move
        if (revision.states[MAIN_DATABASE] === undefined) {
            return revision.bindings;
        }
        const main = await Database.main(snapshot, current.scope);

        return [
            ...revision.bindings,
            {
                packageId: current.packageId,
                name: MAIN_DATABASE,
                target: main.id,
                targetSpaceId: null,
                version: main.generation,
            },
        ];
    }

    /** Select the served objects among the deployment's bindings, such as secret versions. */
    #served(rows: readonly Binding[]): WorkloadServed[] {
        return rows.flatMap((row) => {
            // take the versioned bindings of a served kind
            const kind = this.#options.bindingKinds.find((each) =>
                each.object.identifies(row.target),
            );

            return kind !== undefined && row.version !== null
                ? [
                      {
                          packageId: row.packageId,
                          name: row.name,
                          kind: kind.kind.name,
                          provider: kind.provider,
                          target: ResourceId.parse(row.target),
                          version: row.version,
                          reference: kind.reference,
                      },
                  ]
                : [];
        });
    }

    /** Select the installations of other spaces among a deployment's bindings. */
    static async #installations(
        bindings: readonly Binding[],
        build: BuildReader,
    ): Promise<WorkloadInstallation[]> {
        // read the package each bound declaration calls from the build
        const rows = bindings.filter((row) => row.targetSpaceId !== null);
        const declarations = rows.length === 0 ? [] : await build.declarations();

        return rows.map((row) => {
            const declared = declarations.find(
                (declaration) =>
                    declaration.provisioned === true &&
                    declaration.name === row.name &&
                    declaration.moniker.startsWith(`${row.packageId}/`),
            );
            const description = present(
                declared,
                `the declaration ${row.name} of ${row.packageId}`,
            );

            return {
                packageId: row.packageId,
                name: row.name,
                package: InstallationKind.description.parse(description.description).spec.package,
                installation: InstallationName.parse(row.target),
                scope: present(row.targetSpaceId, `the space of ${row.target}`),
            };
        });
    }

    /** Read a bound resource as a workload binds it, refusing one not provisioned. */
    #workloadResource(bound: BoundResource): WorkloadResource {
        // require the provider of an applied resource
        const { isApplied: _isApplied, ...entry } = bound;
        if (entry.provider === null || entry.reference === null) {
            throw InstallationError.of(
                "RESOURCE_UNAVAILABLE",
                `resource '${entry.id}' is unavailable: not provisioned`,
            );
        }

        // give the workload the resource's provider and reference on this machine
        const reached = { kind: entry.kind, provider: entry.provider, reference: entry.reference };

        return {
            ...entry,
            provider: entry.provider,
            reference: this.#options.providers.resolve(reached),
        };
    }

    /** Record an instance's fields and reason, unless it has them already. */
    async #observe(
        recorded: Instance,
        observed: {
            /** The instance status. */
            readonly status: Instance["status"];
            /** Why it is not running, null while it runs, and the reason's text. */
            readonly ready: readonly [string | null, string];
            /** The restarts after failures. */
            readonly restarts?: number;
            /** The start time. */
            readonly startedAt?: number;
            /** The finish or failure time. */
            readonly stoppedAt?: number | null;
            /** When a failed instance restarts. */
            readonly restartAt?: number | null;
        },
    ): Promise<void> {
        // skip an observation the instance has
        const {
            ready: [reason, message],
            ...fields
        } = observed;
        const columns: Readonly<Record<string, unknown>> = recorded;
        const isRecorded =
            recorded.reason === reason &&
            recorded.message === message &&
            Object.entries(fields).every(([name, value]) => columns[name] === value);
        if (isRecorded) {
            return;
        }

        // record the fields and the reason, deciding the installation's run condition with them
        const time = this.#reconciliation.store.clock.now();
        const update = { ...fields, reason, message, observedAt: time };
        await this.#reconciliation.mutate([
            instance.call("update", { ...instance.target(recorded), ...update }),
            ...(await decideRun(this.#reconciliation.database, this.#current, [
                { ...recorded, ...update },
            ])),
        ]);
    }
}

/** Decide an installation's run condition from its live instances and those changing now. */
async function decideRun(
    database: DatabaseConnection,
    current: Deployment,
    changed: readonly Instance[],
) {
    // read the installation and the unstopped instances of its live deployments
    const snapshot = database.snapshot();
    const id = current.installation.id;
    const installed = present(
        await snapshot.read(installation.table).findFirst({ where: { id } }),
        `the installation ${id}`,
    );
    const deployed = await snapshot
        .read(deployment.table)
        .findMany({ where: { installation: { id }, ...Deployment.live() } });
    const recorded = await snapshot.read(instance.table).findMany({
        where: {
            deployment: { id: { in: deployed.map((entry) => entry.id) } },
            status: { in: [...UNSTOPPED_STATUSES] },
        },
    });

    // take the changing instances as they change
    const changing = new Set(changed.map((entry) => entry.id));
    const instances = [...changed, ...recorded.filter((entry) => !changing.has(entry.id))].filter(
        (entry) => entry.status !== "stopped",
    );

    // fail with a failed instance's reason
    const failed = instances.find((entry) => entry.status === "failed");
    let report: Report;
    if (failed !== undefined) {
        const reason = present(failed.reason, `the reason of failed ${failed.id}`);
        report = { decision: { status: "false", reason, message: failed.message } };
    }
    // run once every instance runs
    else if (instances.length > 0 && instances.every((entry) => entry.status === "running")) {
        report = { decision: { status: "true", reason: SYNCED, message: "" } };
    }
    // leave the condition while an instance starts, or while none runs
    else {
        return [];
    }

    return Report.isRecorded(installed, report, AVAILABLE_CONDITION)
        ? []
        : [Report.call(installation, installed, report, AVAILABLE_CONDITION)];
}

/** Match the deployments the machine runs: those selecting it, or selecting none. */
function selectAssigned(machine: Identifier<"machine">) {
    return or(isNull(deployment.table.machineId), eq(deployment.table.machineId, machine));
}

/** Read a deployment of a served space the machine runs, absent otherwise. */
async function readServed(
    id: string,
    database: DatabaseConnection,
    options: DeploymentOptions,
): Promise<Deployment | undefined> {
    const [served] = await database
        .select({ deployment: deployment.table })
        .from(deployment.table)
        .innerJoin(space.table, eq(space.table.id, deployment.table.scope))
        .where(
            and(
                eq(deployment.table.id, schema.identifier("deployment").parse(id)),
                Space.primary.where(),
                selectAssigned(options.machine),
                // stop until a restore ends, whose undo would lose what an instance writes
                notExists(
                    database
                        .select({ id: backup.table.id })
                        .from(backup.table)
                        .where(
                            and(
                                eq(backup.table.scope, deployment.table.scope),
                                isNotNull(backup.table.restore),
                            ),
                        ),
                ),
            ),
        );

    return served === undefined ? undefined : Table.record(deployment.table, served.deployment);
}

/** Find the runtime a deployment runs on, refusing one this machine does not run. */
function runtimeOf(current: Deployment, options: DeploymentOptions): Runtime {
    if (options.runtime.name !== current.runtime) {
        throw InstallationError.of(
            "INSTALLATION_BLOCKED",
            `cannot start the installation: missing '${current.runtime}' runtime`,
        );
    }

    return options.runtime;
}

/** Read the revisions a space's available deployments run. */
async function runningRevisions(
    database: DatabaseConnection,
    scope: Identifier<"space">,
): Promise<InstallationRevision[]> {
    const running = await database
        .select({ id: deployment.table.installationRevisionId })
        .from(deployment.table)
        .where(
            and(
                eq(deployment.table.scope, scope),
                Condition.render(Deployment.available(), deployment.table),
            ),
        );

    return await database
        .snapshot()
        .read(installationRevision.table)
        .findMany({ where: { id: { in: [...new Set(running.map((entry) => entry.id))] } } });
}
