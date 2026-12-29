import { installation } from "./installation.ts";
import { none, principal } from "@destack/access";
import type { SelectRecord, TableCondition } from "@destack/db";
import { HOST_RUNTIME } from "@destack/package/runtime";
import { type ObjectOf, defineObject, field, presentable } from "@destack/object";
import { DirectoryGrant, PackageId } from "@destack/package";
import { WorkloadDescription } from "@destack/package/manifest";
import { schema, Version } from "@destack/schema";
import { installationRevision } from "./revision.ts";
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";

/** One workload of an installation revision deployed from one build output. */
export const deployment = defineObject(
    {
        name: "deployment",
        plural: "deployments",
        title: t`${plural(argument("count"), { one: "deployment", other: "deployments" })}`,
        snapshot: "none",
        scope: space,
        fields: {
            /** The persistent package installation. */
            installation: field
                .reference((): ObjectOf<{ identity: "installation" }> => installation)
                .local()
                .labeled(t.context("label")`installation`),
            /** The installed package. */
            packageId: field.string(PackageId).hidden(),
            /** The installation's revision whose build the deployment runs. */
            installationRevision: field
                .reference(
                    (): ObjectOf<{ identity: "installation-revision" }> => installationRevision,
                )
                .local()
                .hidden(),
            /** The named build output. */
            output: field.string().hidden(),
            /** The package-local workload name. */
            workload: field.string().labeled(t.context("label")`workload`),
            /** The runtime of the selected build output. */
            runtime: field.enum([HOST_RUNTIME]).labeled(t.context("label")`runtime`),
            /** The package release the build runs. */
            release: field.string(Version).labeled(t.context("label")`release`),
            /** The oldest caller release the package serves. */
            since: field.string(Version).optional().hidden(),
            /** The workload description and effective compute settings captured at preparation. */
            description: field.json(WorkloadDescription),
            /** The directories the workload's `fs` capability was granted at preparation. */
            directories: field.json(schema.array(DirectoryGrant)).default([]),
            /** An explicitly selected machine running the workload. */
            machine: field
                .reference(principal.machine)
                .optional()
                .labeled(t.context("label")`machine`),
            /** The desired deployment availability. */
            status: field
                .enum(["active", "draining", "stopping", "retired"])
                .default("active")
                .labeled(t.context("label")`status`),
            /** Activation time in UTC epoch milliseconds, as every deployment starts active. */
            activatedAt: field.time().labeled(t.context("label")`activated`),
            /** Retirement time in UTC epoch milliseconds, absent until retired. */
            retiredAt: field
                .time()
                .optional()
                .labeled(t.context("label")`retired`),
        },
        constraints: {
            scopeId: { kind: "unique", on: ["scope", "id"] },
            workload: {
                kind: "index",
                on: ["installation", "workload"],
                unique: true,
                where: { status: "active" },
            },

            installation: {
                kind: "foreignKey",
                on: ["scope", "installation", "packageId"],
                references: { object: () => installation, on: ["scope", "id", "packageId"] },
                onDelete: "no action",
            },
            installationStatus: { kind: "index", on: ["installation", "status"] },

            workloadForm: { kind: "check", condition: { workload: { length: { gt: 0 } } } },
            times: {
                kind: "check",
                condition: {
                    retiredAt: { OR: [{ isNull: true }, { gte: { field: "activatedAt" } }] },
                },
            },
            retired: {
                kind: "check",
                condition: {
                    OR: [
                        { status: "retired", retiredAt: { isNotNull: true } },
                        { status: { ne: "retired" }, retiredAt: { isNull: true } },
                    ],
                },
            },
        },
        traits: [
            presentable({
                properties: [
                    "installation",
                    "release",
                    "workload",
                    "runtime",
                    "machine",
                    "status",
                    "activatedAt",
                    "retiredAt",
                ],
                card: ["installation", "release", "workload", "status"],
            }),
        ],
        access: {
            permissions: { list: none(), read: none(), write: none() },
        },
    },
    (method) => ({
        list: method.list(),
        create: method.create({ visibility: "package" }),
        update: method.update({ visibility: "package" }),
        delete: method.delete({ visibility: "package" }),
    }),
);

/** A persisted deployment. */
export type Deployment = SelectRecord<typeof deployment.table>;

/** Reads and calls of deployments that the packages serving their workloads share. */
export const Deployment = {
    /** Drain a deployment: it stops taking new work and finishes what it has. */
    drain(target: Pick<Deployment, "id" | "scope">) {
        return deployment.call("update", { ...deployment.target(target), status: "draining" });
    },

    /** Match the deployments whose workloads run. */
    live(): TableCondition<typeof deployment.table> {
        return { status: { in: ["active", "draining", "stopping"] } };
    },

    /** Match the deployments available to serve requests. */
    available(): TableCondition<typeof deployment.table> {
        return { status: { in: ["active", "draining"] } };
    },
};
