import { Failure } from "@destack/error";
import type { Crypto } from "@destack/environment";
import { accessRelationship, principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { and, eq, now, Table, TABLE } from "@destack/db";
import type { BlobStore, DatabaseConnection, Reconciliation, Watch } from "@destack/db/database";
import {
    Address,
    Plan,
    type Provider,
    ResourceRecord,
    type Risk,
    type Step,
} from "@destack/resource";
import { ResourceError } from "@destack/resource/error";
import { nth, Digest, Duration, type Identifier, present, schema, zip } from "@destack/schema";
import type { ObjectStore } from "./store.ts";
import { ObjectController, type ObjectReconciliation } from "../object/controller.ts";
import { AWAITING_APPROVAL, type Decision, Report, SYNCED } from "../object/status.ts";
import type { ObjectType } from "../object/object.ts";
import { CONSUMER } from "../trait/bindable.ts";
import {
    PROVISIONED_CONDITION,
    PROVISION_CONTROLLER,
    Provisioned,
    RECREATING,
    ResourceState,
    type ResourceType,
    type Resource,
} from "../trait/provisioned.ts";
import type { Kind, Provisioning } from "@destack/package";

/** The plan step's target stopping a recreated resource's draining consumers. */
export const DRAINING = "Draining";

/** The reason of a resource whose new states failed to apply. */
export const FAILED = "Failed";

/** The parsed desired states a controller stores: the platform's, its predecessor's and apps'. */
const DESIRED_STATES_KEPT = 16;

/** What a process reconciling the resources it serves supplies: its providers and its machine. */
export interface ResourceControllerOptions {
    /** The providers the process has, in preference order within each kind. */
    readonly providers: readonly Pick<
        Provider<Kind<schema.Schema, Provisioning>, ObjectType>,
        "kind" | "code" | "object" | "provision" | "reconcile" | "fence" | "snapshot"
    >[];
    /** The machine running the resources its providers provision. */
    readonly machine: Identifier<"machine">;
}

/** What one reconcile of a resource uses: the process's providers and its desired states. */
interface ReconcileOptions extends ResourceControllerOptions {
    /** Read the desired states of some digests a resource lists. */
    readonly states: (
        provider: ApplyPass["provider"],
        digests: readonly Digest[],
    ) => Promise<unknown[]>;
}

/** One pass applying a resource's desired states. */
interface ApplyPass {
    /** The resource's type. */
    readonly object: ResourceType<"space">;
    /** The resource. */
    readonly row: Resource;
    /** The provider applying its states. */
    readonly provider: ResourceControllerOptions["providers"][number];
    /** The desired states it applies, without the failed ones. */
    readonly states: readonly ResourceState[];
    /** The least risk of a plan that waits for approval. */
    readonly approval: Risk;
    /** The reconciliation running the pass. */
    readonly reconciliation: ResourcePass;
    /** The options of the reconciliation. */
    readonly options: ReconcileOptions;
}

/** What one pass of the controller over a resource reads and writes through. */
type ResourcePass = Pick<
    ObjectReconciliation<ResourceType<"space">>,
    "store" | "database" | "now" | "mutate"
>;

/** The control loop of one kind's provisioned objects through a process's providers. */
export class ResourceController {
    /** The consumer relationships, whose changes select the resource they relate. */
    readonly #watches: readonly Watch[];
    /** The provisioned object type. */
    readonly #object: ResourceType<"space">;
    /** The process's providers of the kind and its machine. */
    readonly #options: ResourceControllerOptions;
    /** The resources' kind. */
    readonly #kind: Kind<schema.Schema, Provisioning>;
    /** The desired states read so far by digest, parsed by the kind, the latest read last. */
    readonly #states = new Map<Digest, unknown>();
    /** Active reconciliations by resource identifier, serializing direct and watched passes. */
    readonly #inFlight = new Map<
        string,
        { readonly row: Resource; readonly run: Promise<void | "waiting"> }
    >();
    /** The table commit versions of the last converged provision pass, by scope. */
    readonly #provisionedVersion = new Map<string, string>();

    /** Reconcile a kind's provisioned objects via its providers, refusing self-controlled ones. */
    constructor(object: ResourceType<"space">, options: ResourceControllerOptions) {
        // refuse resources another controller reconciles
        if (object.controllers.length > 0) {
            throw new TypeError(
                `resources ${object.name} cannot have a controller: their kind provides it`,
            );
        }

        // take the providers of the object's kind
        const providers = options.providers.filter((provider) => provider.object.same(object));
        if (providers.length === 0) {
            throw new TypeError(`provider for ${object.name} resources not found`);
        }
        this.#object = object;
        this.#kind = present(object.provisioned, `the kind of ${object.name}`).kind;
        this.#options = { ...options, providers };

        // wake a resource once its consumers change
        const { packageId } = object.policy.definition;
        this.#watches = [
            {
                table: accessRelationship,
                where: { objectPackageId: packageId, objectType: object.name, relation: CONSUMER },
                fields: [],
                on: { id: "objectId" },
            },
        ];
    }

    /** Declare the kind's controllers: one converging resources, one ending retention windows. */
    controllers(): ObjectController<ResourceType<"space">>[] {
        const reconcile = (reconciliation: ObjectReconciliation<ResourceType<"space">>) =>
            this.#reconcile(nth(reconciliation.rows, 0), reconciliation);

        return [
            {
                // project every resource on start and as it changes, skipping applied ones
                name: PROVISION_CONTROLLER,
                reads: this.#watches,
                reconcile,
            },
            { name: "retention", when: { retainedUntil: { lte: now } }, reconcile },
        ];
    }

    /** Report whether a resource's approved plan stops its draining consumers first. */
    static async isStopping(
        row: Pick<Resource, "plan" | "approvedPlan">,
        crypto: Pick<Crypto, "digest">,
    ): Promise<boolean> {
        const [first] = row.plan?.steps ?? [];
        const isStop = first?.target === Address.join("consumer", DRAINING);

        return (
            row.plan !== null &&
            isStop &&
            row.approvedPlan === (await Plan.digest(row.plan, crypto))
        );
    }

    /** Converge every unapplied live resource of this kind in a space directly. */
    async provision(
        store: ObjectStore,
        scope: Identifier<"space">,
        reconciliation: Reconciliation,
    ): Promise<void> {
        // skip unchanged resource and state tables
        const type = Provisioned.states(this.#object);
        const tables = [this.#object.table, ...(type === undefined ? [] : [type.table])];
        const versions = store.database.cacheVersions(tables.map((table) => table[TABLE].sqlName));
        const version = versions?.join(",");
        if (version !== undefined && this.#provisionedVersion.get(scope) === version) {
            return;
        }

        // read the resources and their pending states
        const snapshot = store.database.snapshot();
        const rows = await snapshot.read(this.#object.table).findMany({ where: { scope } });
        const waiting =
            type === undefined
                ? []
                : await snapshot.read(type.table).findMany({ where: { scope, status: "pending" } });
        const pending = rows.filter((row) => {
            if (row.deletedAt !== null || row.approval === null) {
                return false;
            }

            return (
                !Provisioned.isObserved(row) ||
                row.reference === null ||
                !Provisioned.isSynced(row) ||
                waiting.some((state) => state.resource.id === row.id)
            );
        });
        if (pending.length === 0) {
            if (version !== undefined) {
                this.#provisionedVersion.set(scope, version);
            }

            return;
        }

        // reconcile each pending resource, recording refusals without aborting the space pass
        let isConverged = true;
        await Promise.all(
            pending.map(async (row) => {
                const context = ObjectController.context(
                    store,
                    this.#object,
                    PROVISIONED_CONDITION,
                    [row],
                    reconciliation,
                );
                try {
                    const outcome = await this.#reconcile(row, context);
                    if (outcome === "waiting") {
                        isConverged = false;
                    }
                } catch (error) {
                    isConverged = false;
                    const failure = Failure.of(error);
                    if (failure.reason === "SCOPE_DENIED") {
                        return;
                    }
                    if (Failure.isRefusal(error)) {
                        const report = ObjectController.failed(failure);
                        await context.mutate([
                            Report.call(this.#object, row, report, PROVISIONED_CONDITION),
                        ]);
                    }
                }
            }),
        );

        // record the post-provision table version once every pending row converged
        if (isConverged) {
            const after = store.database
                .cacheVersions(tables.map((table) => table[TABLE].sqlName))
                ?.join(",");
            if (after !== undefined) {
                this.#provisionedVersion.set(scope, after);
            }
        }
    }

    /** Reconcile one resource, serializing concurrent passes for the same identifier. */
    #reconcile(row: Resource, reconciliation: ResourcePass): Promise<void | "waiting"> {
        // join an active pass for the same generation and approval
        const existing = this.#inFlight.get(row.id);
        if (
            existing !== undefined &&
            existing.row.generation === row.generation &&
            existing.row.approval === row.approval &&
            existing.row.approvedPlan === row.approvedPlan
        ) {
            return existing.run;
        }

        // reconcile after an active pass, then release the slot
        const run = (async (): Promise<void | "waiting"> => {
            // wait for the active pass
            await existing?.run.catch(() => undefined);

            // read the row again after that pass
            const left =
                existing === undefined
                    ? row
                    : await reconciliation.database
                          .snapshot()
                          .read(this.#object.table)
                          .findFirst({ where: { id: row.id } });
            if (left === undefined) {
                return undefined;
            }

            return await ResourceController.#reconcileRow(
                this.#object,
                this.#kind,
                left,
                reconciliation,
                {
                    ...this.#options,
                    states: (provider, digests) =>
                        this.#read(provider, reconciliation.store.blobs, digests),
                },
            );
        })().finally(() => {
            if (this.#inFlight.get(row.id)?.run === run) {
                this.#inFlight.delete(row.id);
            }
        });
        this.#inFlight.set(row.id, { row, run });

        return run;
    }

    /** Read and parse the desired states of some digests once. */
    async #read(
        { reconcile }: ApplyPass["provider"],
        blobs: BlobStore,
        digests: readonly Digest[],
    ): Promise<unknown[]> {
        // read and parse the states not stored
        const missing = digests.filter((digest) => !this.#states.has(digest));
        if (missing.length > 0) {
            const parsed = await Promise.all(
                missing.map(async (digest) =>
                    reconcile?.parse === undefined
                        ? await blobs.readJson(digest, this.#kind.provisioned.state)
                        : reconcile.parse(await blobs.readJson(digest, schema.jsonObject())),
                ),
            );
            for (const [digest, state] of zip(missing, parsed)) {
                this.#states.set(digest, state);
            }
        }

        // store the latest read states
        const states = digests.map((digest) => present(this.#states.get(digest), digest));
        for (const [digest, state] of zip(digests, states)) {
            this.#states.delete(digest);
            this.#states.set(digest, state);
        }
        for (const digest of [...this.#states.keys()].slice(0, -DESIRED_STATES_KEPT)) {
            this.#states.delete(digest);
        }

        return states;
    }

    /** Select the provider a resource requests, or the first of its kind. */
    static select<Selected extends Pick<ResourceControllerOptions["providers"][number], "code">>(
        providers: readonly Selected[],
        row: Pick<Resource, "provider" | "placement">,
    ): Selected | undefined {
        const requested = row.provider ?? row.placement?.provider ?? null;

        return requested === null
            ? providers[0]
            : providers.find((provider) => provider.code === requested);
    }

    /** Retire, provision or apply one resource, or wait for its owner's approval threshold. */
    static async #reconcileRow(
        object: ResourceType<"space">,
        kind: Kind<schema.Schema, Provisioning>,
        row: Resource,
        reconciliation: ResourcePass,
        options: ReconcileOptions,
    ): Promise<void | "waiting"> {
        // retire a deleted resource, and wait for the owner to set an approval threshold
        const { approval } = row;
        if (row.deletedAt !== null) {
            return ResourceController.#retire(object, row, row.deletedAt, reconciliation, options);
        } else if (approval === null) {
            return "waiting";
        }
        // provision a resource whose specification changed and apply its desired states in one observe
        else if (!Provisioned.isObserved(row) || row.reference === null) {
            const fields = await ResourceController.#provision(object, row, options);
            const provisioned: Resource = {
                ...row,
                provider: fields.provider,
                reference: fields.reference,
                location: fields.location,
            };
            try {
                await ResourceController.#apply(
                    object,
                    provisioned,
                    approval,
                    reconciliation,
                    options,
                    fields,
                );
            } catch (error) {
                // record the provisioned reference before reporting an apply failure
                await ResourceController.#observe(object, row, reconciliation, fields, {
                    status: "unknown",
                    reason: "Provisioned",
                    message: fields.reference,
                });
                throw error;
            }
        }
        // apply the desired states of a provisioned resource
        else {
            await ResourceController.#apply(object, row, approval, reconciliation, options);
        }
    }

    /** Provision a resource through its provider, returning the fields to record. */
    static async #provision(
        object: ResourceType<"space">,
        row: Resource,
        options: ResourceControllerOptions,
    ): Promise<{
        readonly provider: string;
        readonly reference: string;
        readonly location: string | null;
        readonly machine: ReturnType<typeof principal.machine.reference>;
    }> {
        // select the requested provider or the first one providing the kind
        const provider = ResourceController.select(options.providers, row);
        if (provider === undefined) {
            throw ResourceError.of(
                "PROVIDER_BLOCKED",
                `cannot provision ${object.name} '${row.name}': missing provider`,
            );
        }
        // refuse a provider provisioning nothing
        else if (provider.provision === undefined) {
            throw ResourceError.of(
                "PROVISIONING_UNSUPPORTED",
                `provisioning by provider '${provider.code}' of ${object.name} is not supported`,
            );
        }

        // provision through the provider and return the fields to observe
        const provisioned = await provider.provision
            .provision(ResourceRecord.of(provider.kind, row))
            .catch((error: unknown) => ResourceController.#unavailable(provider.code, error));

        return {
            provider: provider.code,
            reference: provisioned.reference,
            location: provisioned.location ?? null,
            machine: principal.machine.reference(Scope.universe.id, options.machine),
        };
    }

    /** Plan a resource toward its desired states, applying what its approvals allow. */
    static async #apply(
        object: ResourceType<"space">,
        row: Resource,
        approval: Risk,
        reconciliation: ResourcePass,
        options: ReconcileOptions,
        provisioned: NonNullable<Report["fields"]> = {},
    ): Promise<void> {
        // require the resource's provider
        const provider = ResourceController.select(options.providers, row);
        if (provider === undefined) {
            throw ResourceError.of(
                "PROVIDER_BLOCKED",
                `cannot provision ${object.name} '${row.name}': missing provider`,
            );
        }

        // read the desired states, without the failed ones
        const all = await ResourceState.read(reconciliation.database.snapshot(), object, row);
        const states = all.filter((state) => state.status !== "failed");
        const isFailed = states.length < all.length;
        const isPending = states.some((state) => state.status === "pending");
        const active = states.filter((state) => state.phase !== "draining");
        const draining = states.filter((state) => state.phase === "draining");
        const desired = [...active, ...draining].map((state) => state.state);

        // skip a resource without pending states, reporting its failure
        if (!isPending && (Provisioned.isSynced(row) || isFailed)) {
            if (Object.keys(provisioned).length > 0) {
                const failed = all.length - states.length;
                await ResourceController.#observe(
                    object,
                    row,
                    reconciliation,
                    provisioned,
                    isFailed
                        ? { status: "false", reason: FAILED, message: `${failed} states failed` }
                        : { status: "true", reason: SYNCED, message: "0 steps applied" },
                );
            }

            return;
        }

        // plan the desired states or a recreation
        const pass = { object, row, provider, states, approval, reconciliation, options };
        const planned = await ResourceController.#planRecreation(
            pass,
            active.map((state) => state.state),
            draining.map((state) => state.state),
        ).catch((error: unknown) => ResourceController.#applyEach(pass, error));
        if (planned === undefined) {
            return;
        }
        const { plan, isDraining } = planned;
        const planDigest = await Plan.digest(plan, reconciliation.store.environment.crypto);
        const waiting = { steps: plan.steps.map((step) => ResourceController.#planStep(step)) };

        // wait for an approval of this exact plan when its risk is at the approval threshold
        const isApproved = !Plan.isAtLeast(plan, approval) || row.approvedPlan === planDigest;
        if (!isApproved) {
            const { length } = plan.steps;
            const message = `waiting for approval of ${length} step${length === 1 ? "" : "s"}`;
            await ResourceController.#observe(
                object,
                row,
                reconciliation,
                { ...provisioned, plan: waiting },
                { status: "unknown", reason: AWAITING_APPROVAL, message },
            );
        }
        // approve the plan and report draining
        else if (isDraining) {
            const message = "stopping the draining consumers before applying the plan";
            await ResourceController.#observe(
                object,
                row,
                reconciliation,
                { ...provisioned, plan: waiting, approvedPlan: planDigest },
                { status: "unknown", reason: RECREATING, message },
            );
        }
        // apply the plan, else each new state alone
        else {
            await ResourceController.#applyPlan(pass, plan, desired, provisioned).catch(
                (error: unknown) => ResourceController.#applyEach(pass, error),
            );
        }
    }

    /** Apply each pending state alone. */
    static async #applyEach(pass: ApplyPass, error: unknown): Promise<undefined> {
        // rethrow unless a pending state fails for good
        const { object, row, provider, states, approval, reconciliation, options } = pass;
        const applied = states.filter((state) => state.status === "applied");
        const pending = states.filter((state) => state.status === "pending");
        if (!ResourceController.#isLasting(error) || pending.length === 0) {
            throw error;
        }

        // apply each pending state in order, stopping at one that needs approval
        const record = ResourceRecord.of(provider.kind, row);
        const digests = applied.map((state) => state.state);
        const settled: { readonly state: ResourceState; readonly message: string | null }[] = [];
        for (const state of pending) {
            try {
                const read = await options.states(provider, [...digests, state.state]);
                const plan = (await provider.reconcile?.plan(record, read)) ?? { steps: [] };
                if (Plan.isAtLeast(plan, approval)) {
                    break;
                }
                await provider.reconcile?.apply(record, read, plan);
                digests.push(state.state);
                settled.push({ state, message: null });
            } catch (cause) {
                if (!ResourceController.#isLasting(cause)) {
                    throw cause;
                }
                settled.push({ state, message: Failure.message(cause) });
            }
        }

        // record each state's outcome, rethrowing when none failed for good
        await ResourceController.#settle(pass, settled);
        const failed = settled.filter((each) => each.message !== null);
        if (failed.length === 0) {
            throw error;
        }
        const message = `${failed.length} states failed`;
        await ResourceController.#observe(
            object,
            row,
            reconciliation,
            { plan: null, approvedPlan: null },
            { status: "false", reason: FAILED, message },
        );

        return undefined;
    }

    /** Record states applied, or failed with a message. */
    static async #settle(
        { object, reconciliation }: ApplyPass,
        settled: readonly { readonly state: ResourceState; readonly message: string | null }[],
    ): Promise<void> {
        // settle nothing for a kind without states
        if (settled.length === 0) {
            return;
        }

        // update each state whose status moved
        const type = present(Provisioned.states(object), `the state type of ${object.name}`);
        const calls = settled.flatMap(({ state, message }) => {
            const status = message === null ? "applied" : "failed";

            return state.status === status && state.message === message
                ? []
                : [type.call("update", { ...type.target(state), status, message })];
        });
        if (calls.length > 0) {
            await reconciliation.mutate(calls);
        }
    }

    /** Report whether a failure lasts. */
    static #isLasting(error: unknown): boolean {
        return (
            !Failure.isUnavailable(error) &&
            !Failure.isAbort(error) &&
            !Failure.isTransient(Failure.of(error))
        );
    }

    /** Declare a provider's own failure unavailable, retried until the provider recovers. */
    static #unavailable(code: string, error: unknown): never {
        // pass a failure the provider declared
        if (Failure.isDeclared(error)) {
            throw error;
        }

        // declare any other one unavailable
        const { message } = Failure.of(error);

        throw ResourceError.of(
            "RESOURCE_UNAVAILABLE",
            `provider '${code}' is unavailable: ${message}`,
            {
                cause: error,
            },
        );
    }

    /** Plan a resource's desired states, or a recreation without draining-only states. */
    static async #planRecreation(
        { row, provider, options }: ApplyPass,
        states: readonly Digest[],
        draining: readonly Digest[],
    ): Promise<{ readonly plan: Plan; readonly isDraining: boolean }> {
        // plan the desired states
        const planDigests = async (digests: readonly Digest[]) =>
            provider.reconcile !== undefined
                ? provider.reconcile.plan(
                      ResourceRecord.of(provider.kind, row),
                      await options.states(provider, digests),
                  )
                : { steps: [] };
        try {
            return {
                plan: await planDigests([...states, ...draining]),
                isDraining: false,
            };
        } catch (error) {
            // plan without the states only draining consumers need
            const recreated =
                ResourceError.is(error, "PLAN_BLOCKED") && draining.length > 0
                    ? await planDigests(states).catch((failure: unknown) => {
                          // block when the active consumers conflict by themselves too
                          if (ResourceError.is(failure, "PLAN_BLOCKED")) {
                              return undefined;
                          }
                          throw failure;
                      })
                    : undefined;

            // fail with what the declarations must fix, recorded as Synced, and retry another failure
            if (recreated === undefined) {
                throw error;
            }

            // stop the draining consumers before the recreation
            const stop: Step = {
                action: "delete",
                target: Address.join("consumer", DRAINING),
                risk: "backward-incompatible",
                detail: `stop the consumers needing ${draining.length} draining states`,
            };

            return { plan: { steps: [stop, ...recreated.steps] }, isDraining: true };
        }
    }

    /** Apply a plan through the resource's provider and record the states it applied. */
    static async #applyPlan(
        pass: ApplyPass,
        plan: Plan,
        desired: readonly Digest[],
        provisioned: NonNullable<Report["fields"]>,
    ): Promise<void> {
        // apply the plan, a failure leaving the next pass to plan again
        const { object, row, provider, states, reconciliation, options } = pass;
        const record = ResourceRecord.of(provider.kind, row);
        if (provider.reconcile !== undefined) {
            await provider.reconcile.apply(record, await options.states(provider, desired), plan);
        }

        // record the applied states
        await ResourceController.#settle(
            pass,
            states.map((state) => ({ state, message: null })),
        );
        const message = `${plan.steps.length} steps applied`;
        await ResourceController.#observe(
            object,
            row,
            reconciliation,
            { ...provisioned, plan: null, approvedPlan: null },
            { status: "true", reason: SYNCED, message },
        );
    }

    /** Remove an unused resource and its content, or wait out its retention and consumers. */
    static async #retire(
        object: ResourceType<"space">,
        row: Resource,
        requestedAt: number,
        reconciliation: ResourcePass,
        options: ResourceControllerOptions,
    ): Promise<void | "waiting"> {
        // retain the record and content of retained resources until claimed again or expired
        const retention = row.retention;
        const ends =
            typeof retention === "object"
                ? requestedAt + Duration.milliseconds(retention.within)
                : undefined;
        if (retention === "forever" || (ends !== undefined && ends > reconciliation.now)) {
            const message = "content retained after removal";
            await ResourceController.#observe(
                object,
                row,
                reconciliation,
                { retainedUntil: ends ?? null },
                { status: "unknown", reason: "Retained", message },
            );

            return "waiting";
        }

        // wait until no consumer uses the resource
        const consumer = await ResourceController.#consumerOf(object, row, reconciliation.database);
        if (consumer !== undefined) {
            const message = `consumed by ${consumer}`;
            await ResourceController.#observe(
                object,
                row,
                reconciliation,
                {},
                { status: "unknown", reason: "InUse", message },
            );

            return "waiting";
        }

        // destroy provisioned content, a failure recorded as Synced
        const provider = ResourceController.select(options.providers, row);
        if (row.reference !== null && provider?.provision !== undefined) {
            await provider.provision
                .destroy(ResourceRecord.of(provider.kind, row))
                .catch((error: unknown) => ResourceController.#unavailable(provider.code, error));
        }

        // finish the record's deletion
        await reconciliation.mutate([
            object.call("finalize", { ...object.target(row), finalizer: PROVISION_CONTROLLER }),
        ]);
    }

    /** Read one consumer of a resource from its consumer relationships, if any. */
    static async #consumerOf(
        object: ResourceType<"space">,
        row: Resource,
        database: DatabaseConnection,
    ): Promise<string | undefined> {
        const [related] = await database
            .select({ subjectId: accessRelationship.subjectId })
            .from(accessRelationship)
            .where(
                and(
                    eq(accessRelationship.objectPackageId, object.policy.definition.packageId),
                    eq(accessRelationship.objectType, object.name),
                    eq(accessRelationship.objectId, row.id),
                    eq(accessRelationship.relation, CONSUMER),
                ),
            )
            .orderBy(accessRelationship.subjectId)
            .limit(1);

        return related?.subjectId;
    }

    /** Observe provider fields and the provisioner's decision, returning the row. */
    static async #observe(
        object: ResourceType<"space">,
        row: Resource,
        reconciliation: ResourcePass,
        fields: NonNullable<Report["fields"]>,
        decision: Decision,
    ): Promise<Resource> {
        // observe the generation, the decision and the fields once, as the provisioner
        const report = { decision, fields };
        if (Report.isRecorded(row, report, PROVISIONED_CONDITION)) {
            return row;
        }
        const [observed] = await reconciliation.mutate([
            Report.call(object, row, report, PROVISIONED_CONDITION),
        ]);

        return Table.selectSchema(object.table).parse(observed);
    }

    /** Take the reviewed fields of a plan step. */
    static #planStep(step: Step): Step {
        const { action, target, risk, detail, fields } = step;

        return { action, target, risk, detail, ...(fields === undefined ? {} : { fields }) };
    }
}
