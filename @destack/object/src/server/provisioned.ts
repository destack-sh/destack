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
import {
    nth,
    Digest,
    Duration,
    type Identifier,
    JsonValue,
    present,
    schema,
    zip,
} from "@destack/schema";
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
    type ResourceType,
    type Resource,
} from "../trait/provisioned.ts";
import type { Kind, Provisioning } from "@destack/package";

/** The plan step's target stopping a recreated resource's draining consumers. */
export const DRAINING = "Draining";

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
    readonly states: (row: Resource, digests: readonly Digest[]) => Promise<unknown[]>;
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
        { readonly generation: number; readonly run: Promise<void | "waiting"> }
    >();
    /** The table commit versions of the last converged provision pass, by scope. */
    readonly #provisionedVersion = new Map<string, number>();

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
        // skip when this resource table has not changed since the last converged pass
        const tableName = this.#object.table[TABLE].sqlName;
        const [version] = store.database.cacheVersions([tableName]) ?? [];
        if (version !== undefined && this.#provisionedVersion.get(scope) === version) {
            return;
        }

        // read the space's live resources of this kind
        const rows = await store.database
            .snapshot()
            .read(this.#object.table)
            .findMany({ where: { scope } });
        const pending = rows.filter((row) => {
            if (row.deletedAt !== null || row.approval === null) {
                return false;
            }
            const desired = [...row.states, ...row.drainingStates];

            return (
                !Provisioned.isObserved(row) ||
                row.reference === null ||
                !Provisioned.isSynced(row) ||
                !JsonValue.equals(desired, row.appliedStates)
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
            const [after] = store.database.cacheVersions([tableName]) ?? [];
            if (after !== undefined) {
                this.#provisionedVersion.set(scope, after);
            }
        }
    }

    /** Reconcile one resource, serializing concurrent passes for the same identifier. */
    #reconcile(row: Resource, reconciliation: ResourcePass): Promise<void | "waiting"> {
        // join an active pass for the same generation, or queue behind an older generation
        const existing = this.#inFlight.get(row.id);
        if (existing !== undefined && existing.generation === row.generation) {
            return existing.run;
        }

        // run the reconciliation after any older pass settles, then release the slot
        const run = (async (): Promise<void | "waiting"> => {
            if (existing !== undefined) {
                await existing.run.catch(() => undefined);
            }

            return await ResourceController.#reconcileRow(
                this.#object,
                this.#kind,
                row,
                reconciliation,
                {
                    ...this.#options,
                    states: (_row, digests) => this.#read(reconciliation.store.blobs, digests),
                },
            );
        })().finally(() => {
            if (this.#inFlight.get(row.id)?.run === run) {
                this.#inFlight.delete(row.id);
            }
        });
        this.#inFlight.set(row.id, { generation: row.generation, run });

        return run;
    }

    /** Read the desired states of some digests a resource lists, each parsed once by the kind. */
    async #read(blobs: BlobStore, digests: readonly Digest[]): Promise<unknown[]> {
        // read and parse the states not stored
        const missing = digests.filter((digest) => !this.#states.has(digest));
        if (missing.length > 0) {
            const parsed = await Promise.all(
                missing.map((digest) => blobs.readJson(digest, this.#kind.provisioned.state)),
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

        // skip resources whose desired states applied already, flushing any fresh provision fields
        const desired = [...row.states, ...row.drainingStates];
        const stateDigest = await Digest.json(desired, reconciliation.store.environment.crypto);
        const appliedDigest = await Digest.json(
            row.appliedStates,
            reconciliation.store.environment.crypto,
        );
        if (appliedDigest === stateDigest && Provisioned.isSynced(row)) {
            if (Object.keys(provisioned).length > 0) {
                await ResourceController.#observe(object, row, reconciliation, provisioned, {
                    status: "true",
                    reason: SYNCED,
                    message: "0 steps applied",
                });
            }

            return;
        }

        // plan the desired states or a recreation stopping the draining consumers first
        const { plan, isDraining } = await ResourceController.#planRecreation(
            object,
            row,
            provider,
            reconciliation,
            options,
        );
        const planDigest = await Plan.digest(plan, reconciliation.store.environment.crypto);
        const waiting = { steps: plan.steps.map((step) => ResourceController.#planStep(step)) };

        // wait for an approval of this exact plan when its risk is at the approval threshold
        if (Plan.isAtLeast(plan, approval) && row.approvedPlan !== planDigest) {
            const message = `waiting for approval of ${String(plan.steps.length)} steps`;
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
        // apply the plan and record the desired states it applied
        else {
            await ResourceController.#applyPlan(
                object,
                row,
                provider,
                plan,
                desired,
                reconciliation,
                options,
                provisioned,
            );
        }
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
        object: ResourceType<"space">,
        row: Resource,
        provider: ResourceControllerOptions["providers"][number],
        reconciliation: ResourcePass,
        options: ReconcileOptions,
    ): Promise<{ readonly plan: Plan; readonly isDraining: boolean }> {
        // plan the desired states
        const planDigests = async (digests: readonly Digest[]) =>
            provider.reconcile !== undefined
                ? provider.reconcile.plan(
                      ResourceRecord.of(provider.kind, row),
                      await options.states(row, digests),
                  )
                : { steps: [] };
        try {
            return {
                plan: await planDigests([...row.states, ...row.drainingStates]),
                isDraining: false,
            };
        } catch (error) {
            // plan without the states only draining consumers need
            const recreated =
                ResourceError.is(error, "PLAN_BLOCKED") && row.drainingStates.length > 0
                    ? await planDigests(row.states).catch((failure: unknown) => {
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
                detail: `stop the consumers needing ${row.drainingStates.length} draining states`,
            };

            return { plan: { steps: [stop, ...recreated.steps] }, isDraining: true };
        }
    }

    /** Apply a plan through the resource's provider and record the desired states it applied. */
    static async #applyPlan(
        object: ResourceType<"space">,
        row: Resource,
        provider: ResourceControllerOptions["providers"][number],
        plan: Plan,
        states: readonly Digest[],
        reconciliation: ResourcePass,
        options: ReconcileOptions,
        provisioned: NonNullable<Report["fields"]> = {},
    ): Promise<void> {
        // apply the plan, a failure leaving the next pass to plan again
        const record = ResourceRecord.of(provider.kind, row);
        if (provider.reconcile !== undefined) {
            await provider.reconcile.apply(record, await options.states(row, states), plan);
        }

        // record the desired states it applied and the end of a drain
        const message = `${plan.steps.length} steps applied`;
        await ResourceController.#observe(
            object,
            row,
            reconciliation,
            { ...provisioned, appliedStates: [...states], plan: null, approvedPlan: null },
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
