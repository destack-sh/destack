import { principal } from "@destack/access";
import { and, desc, eq, ne, type SelectRecord } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { type ObjectOf, defineObject, field, Condition } from "@destack/object";
import { schema, type Identifier, type Version } from "@destack/schema";
import type { WorkloadKind } from "@destack/package/manifest";
import { type DeploymentRuntime, PROCESS_RUNTIME, deployment } from "./deployment.ts";
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";

/** A condition of an instance, as a pod's conditions are. */
export const InstanceCondition = Condition.omit({ observedGeneration: true });
/** A condition of an instance. */
export type InstanceCondition = schema.Infer<typeof InstanceCondition>;

/** An observed running occurrence of a deployment on one machine. */
export const instance = defineObject(
    {
        name: "instance",
        plural: "instances",
        title: t`${plural(argument("count"), { one: "Instance", other: "Instances" })}`,
        scope: space,
        fields: {
            /** The immutable deployment being executed. */
            deployment: field
                .reference((): ObjectOf<{ identity: "deployment" }> => deployment)
                .local(),
            /** The machine administering this instance. */
            machine: field.reference(principal.machine),
            /** The latest observed execution status. */
            status: field.enum(["starting", "running", "stopped", "failed"]),
            /** The machine's observations and failure details, by condition name. */
            conditions: field
                .json(schema.record(schema.string().min(1), InstanceCondition))
                .default({}),
            /** The last authenticated observation in UTC epoch milliseconds. */
            observedAt: field.time(),
            /** The execution start time in UTC epoch milliseconds. */
            startedAt: field.time().optional(),
            /** The execution finish time in UTC epoch milliseconds. */
            stoppedAt: field.time().optional(),
            /** The restarts after failures since the instance was recorded. */
            restarts: field.integer().default(0),
            /** When a failed instance restarts after its backoff, in UTC epoch milliseconds. */
            restartAt: field.time().optional(),
        },
        constraints: {
            // relate each instance to its deployment and index it by status
            deployment: {
                kind: "foreignKey",
                on: ["scope", "deployment"],
                references: { object: () => deployment, on: ["scope", "id"] },
                onDelete: "no action",
            },
            deploymentStatus: { kind: "index", on: ["deployment", "status"] },
            machineStatus: { kind: "index", on: ["machine", "status"] },

            // check the times of each status
            times: {
                kind: "check",
                condition: {
                    OR: [
                        { stoppedAt: { isNull: true } },
                        { startedAt: { isNull: true } },
                        { stoppedAt: { gte: { field: "startedAt" } } },
                    ],
                },
            },
            running: {
                kind: "check",
                condition: {
                    OR: [
                        { status: { ne: "running" } },
                        { startedAt: { isNotNull: true }, stoppedAt: { isNull: true } },
                    ],
                },
            },
            stopped: {
                kind: "check",
                condition: {
                    OR: [
                        { status: { notIn: ["stopped", "failed"] } },
                        { stoppedAt: { isNotNull: true } },
                    ],
                },
            },
        },
        access: {
            permissions: ["read", "record"],
        },
    },
    (method) => ({
        create: method.create("record", { visibility: "package" }),
        update: method.update("record", { visibility: "package" }),
        delete: method.delete("record", { visibility: "package" }),
        /** Record an instance stopped, as its machine's instance controller decides. */
        stop: method.mutation({
            title: t.context("action")`Stop`,
            permission: "record",
            visibility: "package",
        }),
    }),
);

/** A running instance serving an installation, with the releases its deployment serves. */
export interface Endpoint {
    /** The instance. */
    readonly instanceId: Identifier<"instance">;
    /** The space the installation serves. */
    readonly scope: Identifier<"space">;
    /** The deployment it runs. */
    readonly deploymentId: Identifier<"deployment">;
    /** The package-local name of the workload it runs. */
    readonly workload: string;
    /** The requests the workload answers. */
    readonly kind: WorkloadKind;
    /** The server runtime it runs on. */
    readonly runtime: DeploymentRuntime;
    /** The package release the deployment runs. */
    readonly release: Version;
    /** The oldest caller release it serves, every earlier one when absent. */
    readonly since?: Version;
}

/** A persisted instance observation. */
export type Instance = SelectRecord<typeof instance.table>;

/** Instance queries. */
export const Instance = {
    /** List the running instances a runtime serves of an installation, with deployment details. */
    async endpoints(
        database: DatabaseConnection,
        installationId: Identifier<"installation">,
    ): Promise<Endpoint[]> {
        const running = await database
            .select({
                instanceId: instance.table.id,
                scope: deployment.table.scope,
                deploymentId: deployment.table.id,
                workload: deployment.table.workload,
                description: deployment.table.description,
                runtime: deployment.table.runtime,
                release: deployment.table.release,
                since: deployment.table.since,
            })
            .from(instance.table)
            .innerJoin(deployment.table, eq(deployment.table.id, instance.table.deploymentId))
            .where(
                and(
                    eq(deployment.table.installationId, installationId),
                    eq(instance.table.status, "running"),
                    ne(deployment.table.runtime, PROCESS_RUNTIME),
                ),
            );

        return running.map(({ since, description, ...row }) => {
            const endpoint = { ...row, kind: description.kind };

            return since === null ? endpoint : { ...endpoint, since };
        });
    },

    /** List an installation's active deployments that neither run an instance nor failed. */
    async pending(
        database: DatabaseConnection,
        installationId: Identifier<"installation">,
    ): Promise<Omit<Endpoint, "instanceId">[]> {
        // read the active deployments and the states of their instances
        const active = await database
            .select({
                deploymentId: deployment.table.id,
                scope: deployment.table.scope,
                workload: deployment.table.workload,
                description: deployment.table.description,
                runtime: deployment.table.runtime,
                release: deployment.table.release,
                since: deployment.table.since,
            })
            .from(deployment.table)
            .where(
                and(
                    eq(deployment.table.installationId, installationId),
                    eq(deployment.table.status, "active"),
                    ne(deployment.table.runtime, PROCESS_RUNTIME),
                ),
            );
        const states = await database
            .select({ deploymentId: instance.table.deploymentId, status: instance.table.status })
            .from(instance.table)
            .innerJoin(deployment.table, eq(deployment.table.id, instance.table.deploymentId))
            .where(eq(deployment.table.installationId, installationId));

        // keep the ones whose instance neither runs nor failed
        const settled = new Set(
            states
                .filter((state) => state.status === "running" || state.status === "failed")
                .map((state) => state.deploymentId),
        );

        return active
            .filter((each) => !settled.has(each.deploymentId))
            .map(({ since, description, ...row }) => {
                const endpoint = { ...row, kind: description.kind };

                return since === null ? endpoint : { ...endpoint, since };
            });
    },

    /** Read why an installation's latest failed instance failed to start, absent for none. */
    async failure(
        database: DatabaseConnection,
        installationId: Identifier<"installation">,
    ): Promise<string | undefined> {
        const failed = await database
            .select({ conditions: instance.table.conditions })
            .from(instance.table)
            .innerJoin(deployment.table, eq(deployment.table.id, instance.table.deploymentId))
            .where(
                and(
                    eq(deployment.table.installationId, installationId),
                    eq(deployment.table.status, "active"),
                    eq(instance.table.status, "failed"),
                ),
            )
            .orderBy(desc(instance.table.updatedAt))
            .limit(1);
        const [latest] = failed;

        return latest?.conditions["Ready"]?.message;
    },
};
