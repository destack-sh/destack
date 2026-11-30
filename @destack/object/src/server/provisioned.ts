import { Failure } from "@destack/error";
import { accessRelationship, principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { and, eq, now, Table } from "@destack/db";
import type { BlobStore, DatabaseConnection, Watch } from "@destack/db/database";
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
import type { ObjectController, ObjectReconciliation } from "../object/controller.ts";
import {
    AWAITING_APPROVAL,
    type Decision,
    Observation,
    Status,
    SYNCED,
    SYNCED_DECISION,
} from "../object/condition.ts";
import type { ObjectType } from "../object/object.ts";
import { CONSUMER } from "../trait/bindable.ts";
import type { ResourceType, Resource } from "../trait/provisioned.ts";
import type { MethodContext } from "../method/context.ts";
import type { Kind, Provisioning } from "@destack/package";

/** The condition of a resource waiting for draining consumers to stop before recreation. */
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
    /** Apply a reviewed plan in place of the provider, such as within the caller's commit. */
    readonly apply?: ResourceApply;
}

/** Apply a resource's reviewed plan toward its desired states. */
export type ResourceApply = (
    record: ResourceRecord,
    desired: readonly unknown[],
    digest: Digest,
) => Promise<void>;

/** What one pass over a resource reads and writes through, a controller's or a method call's. */
type ResourcePass = Pick<
    ObjectReconciliation<ResourceType<"space">>,
    "store" | "database" | "now" | "observe" | "mutate"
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
            throw new TypeError(`no provider here provides ${object.name} resources`);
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
            this.#reconcile(reconciliation);

        return [
            {
                name: "provision",
                when: { generation: { gt: { field: "syncedGeneration" } } },
                reads: this.#watches,
                reconcile,
            },
            { name: "retention", when: { retainedUntil: { lte: now } }, reconcile },
        ];
    }

    /** Reconcile one resource inside a method call, as a pass of the controller does. */
    async reconcileIn(
        call: MethodContext,
        row: Resource,
        apply?: ResourceApply,
    ): Promise<void | "waiting"> {
        // read and write through the call, as the store's principal for the resource's type
        const { store } = call.execution;
        const object = this.#object;
        const pass: ResourcePass = {
            store,
            database: store.database,
            now: call.now,
            observe: (type, record, report) => call.observe(type, record, report),
            mutate: (calls) => call.mutate(store.as(object), calls),
        };

        // reconcile the row as a pass does
        const outcome = await ResourceController.#reconcileRow(object, this.#kind, row, pass, {
            ...this.#options,
            states: (_row, digests) => this.#read(store.blobs, digests),
            ...(apply === undefined ? {} : { apply }),
        });

        // record a converged resource synced at the generation the call read, as its controller's pass does
        if (outcome !== "waiting") {
            await call.observe(object, row, { conditions: { [SYNCED]: SYNCED_DECISION } });
        }

        return outcome;
    }

    /** Reconcile one resource. */
    #reconcile(
        reconciliation: ObjectReconciliation<ResourceType<"space">>,
    ): Promise<void | "waiting"> {
        return ResourceController.#reconcileRow(
            this.#object,
            this.#kind,
            nth(reconciliation.rows, 0),
            reconciliation,
            {
                ...this.#options,
                states: (_row, digests) => this.#read(reconciliation.store.blobs, digests),
            },
        );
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
        // provision a resource whose specification changed and apply its desired states
        else if (!Status.isCurrent(row, "Ready") || row.reference === null) {
            const provisioned = await ResourceController.#provision(
                object,
                row,
                reconciliation,
                options,
            );
            await ResourceController.#apply(object, provisioned, approval, reconciliation, options);
        }
        // apply the desired states of a provisioned resource
        else {
            await ResourceController.#apply(object, row, approval, reconciliation, options);
        }
    }

    /** Provision a resource through its provider, recording the outcome and returning the row. */
    static async #provision(
        object: ResourceType<"space">,
        row: Resource,
        reconciliation: ResourcePass,
        options: ResourceControllerOptions,
    ): Promise<Resource> {
        // select the requested provider or the first one providing the kind
        const provider = ResourceController.select(options.providers, row);
        if (provider === undefined) {
            throw ResourceError.of(
                "PROVIDER_BLOCKED",
                `cannot provision ${object.name} '${row.name}': it has no provider`,
            );
        }
        // refuse a provider provisioning nothing
        else if (provider.provision === undefined) {
            throw ResourceError.of(
                "PROVISIONING_UNSUPPORTED",
                `provisioning by provider '${provider.code}' of ${object.name} is not supported`,
            );
        }

        // record the provider reference for this generation, a failure recorded as Synced
        const provisioned = await provider.provision
            .provision(ResourceRecord.of(provider.kind, row))
            .catch((error: unknown) => ResourceController.#unavailable(provider.code, error));
        const fields = {
            provider: provider.code,
            reference: provisioned.reference,
            location: provisioned.location ?? null,
            machine: principal.machine.reference(Scope.universe.id, options.machine),
        };

        return await ResourceController.#observe(object, row, reconciliation, fields, {
            Ready: ResourceController.#unready("Provisioned", provisioned.reference),
        });
    }

    /** Plan a resource toward its desired states, applying what its approvals allow. */
    static async #apply(
        object: ResourceType<"space">,
        row: Resource,
        approval: Risk,
        reconciliation: ResourcePass,
        options: ReconcileOptions,
    ): Promise<void> {
        // require the resource's provider
        const provider = ResourceController.select(options.providers, row);
        if (provider === undefined) {
            throw ResourceError.of(
                "PROVIDER_BLOCKED",
                `cannot provision ${object.name} '${row.name}': it has no provider`,
            );
        }

        // skip resources whose desired states applied already
        const desired = [...row.states, ...row.drainingStates];
        const stateDigest = await Digest.json(desired, reconciliation.store.environment.crypto);
        const appliedDigest = await Digest.json(
            row.appliedStates,
            reconciliation.store.environment.crypto,
        );
        if (appliedDigest === stateDigest && row.conditions["Ready"]?.reason === "Applied") {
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
            const message = `approve plan ${planDigest} with ${plan.steps.length} steps`;
            await ResourceController.#observe(
                object,
                row,
                reconciliation,
                { plan: waiting },
                {
                    Ready: ResourceController.#unready(AWAITING_APPROVAL, message),
                },
            );
        }
        // report draining for the consumers' owner to stop them
        else if (isDraining) {
            const message = "stopping the draining consumers before applying the plan";
            await ResourceController.#observe(
                object,
                row,
                reconciliation,
                { plan: waiting, approvedPlan: null },
                {
                    Ready: ResourceController.#unready("Recreating", message),
                    [DRAINING]: { status: "true", reason: "Recreating", message },
                },
            );
        }
        // apply the plan and record the desired states it applied
        else {
            const digests = { plan: planDigest, states: desired };
            await ResourceController.#applyPlan(
                object,
                row,
                provider,
                plan,
                digests,
                reconciliation,
                options,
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
        digests: { readonly plan: Digest; readonly states: readonly Digest[] },
        reconciliation: ResourcePass,
        options: ReconcileOptions,
    ): Promise<void> {
        try {
            // apply the plan
            const record = ResourceRecord.of(provider.kind, row);
            const desired = await options.states(row, [...row.states, ...row.drainingStates]);
            if (options.apply !== undefined) {
                await options.apply(record, desired, digests.plan);
            } else if (provider.reconcile !== undefined) {
                await provider.reconcile.apply(record, desired, digests.plan);
            }

            // record the desired states it applied and the end of a drain
            const message = `${plan.steps.length} steps applied`;
            await ResourceController.#observe(
                object,
                row,
                reconciliation,
                { appliedStates: [...digests.states], plan: null, approvedPlan: null },
                {
                    Ready: { status: "true", reason: "Applied", message },
                    ...(row.conditions[DRAINING] === undefined
                        ? {}
                        : { [DRAINING]: { status: "false", reason: "Applied", message } }),
                },
            );
        } catch (error) {
            // keep the plan for the next pass, the failure recorded as Synced
            const waiting = {
                steps: plan.steps.map((step) => ResourceController.#planStep(step)),
            };
            await ResourceController.#observe(object, row, reconciliation, { plan: waiting }, {});
            throw error;
        }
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
                { Ready: ResourceController.#unready("Retained", message) },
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
                { Ready: ResourceController.#unready("InUse", message) },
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
        await reconciliation.mutate([object.call("finalize", object.target(row))]);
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

    /** Observe provider fields and conditions for the current generation, returning the row. */
    static async #observe(
        object: ResourceType<"space">,
        row: Resource,
        reconciliation: ResourcePass,
        fields: NonNullable<Observation["fields"]>,
        conditions: Readonly<Record<string, Decision>>,
    ): Promise<Resource> {
        // observe the generation, the conditions and the fields once
        const observed = await reconciliation.observe(object, row, { conditions, fields });

        return Table.selectSchema(object.table).parse(observed);
    }

    /** Describe an unmet condition. */
    static #unready(reason: string, message: string): Decision {
        return { status: "false", reason, message };
    }

    /** Take the reviewed fields of a plan step. */
    static #planStep(step: Step): Step {
        const { action, target, risk, detail, fields } = step;

        return { action, target, risk, detail, ...(fields === undefined ? {} : { fields }) };
    }
}
