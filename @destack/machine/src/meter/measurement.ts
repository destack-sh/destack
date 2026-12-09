import { bucket, database, deployment, instance } from "@destack/installation/object";
import { and, eq, gt, isNotNull, isNull, lt, or } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import {
    type Meter,
    type MeterAttributes,
    bucketUsage,
    computeUsage,
    databaseUsage,
} from "@destack/telemetry/meter";
import { Duration, type Identifier, present } from "@destack/schema";

/** A machine's measurement of one meter in a space over an interval. */
export interface Measurement {
    /** The meter read. */
    readonly meter: Meter;
    /** The value of each of the meter's attributes, such as direction read. */
    readonly attributes: MeterAttributes;
    /** The space measured. */
    readonly scope: Identifier<"space">;
    /** The installation using the resource, null for the space's own use. */
    readonly installation: Identifier<"installation"> | null;
    /** The measured value, in the meter's unit. */
    readonly value: number;
}

/** The measurements a machine takes from its spaces' records. */
export const Measurement = {
    /** Read each installation's GB-seconds in an interval from its instances' starts and stops. */
    async instances(
        records: DatabaseConnection,
        from: number,
        to: number,
        gigabytes: number,
    ): Promise<Measurement[]> {
        // read the instances running at some point of the interval with their installations
        const rows = await records
            .select({
                scope: instance.table.scope,
                installation: deployment.table.installationId,
                startedAt: instance.table.startedAt,
                stoppedAt: instance.table.stoppedAt,
            })
            .from(instance.table)
            .innerJoin(deployment.table, eq(deployment.table.id, instance.table.deploymentId))
            .where(
                and(
                    isNotNull(instance.table.startedAt),
                    lt(instance.table.startedAt, to),
                    or(isNull(instance.table.stoppedAt), gt(instance.table.stoppedAt, from)),
                ),
            );

        // add up each installation's time inside the interval, its memory constant over it
        const byInstallation = Map.groupBy(rows, (row) => `${row.scope}\0${row.installation}`);

        return [...byInstallation.values()].map((run) => {
            // add up the run's milliseconds, then count them as seconds of the billed gigabytes
            const { scope, installation } = present(run[0], "an installation's instance");
            const milliseconds = run.reduce(
                (total, row) =>
                    total +
                    Math.min(to, row.stoppedAt ?? to) -
                    Math.max(from, present(row.startedAt, "a started instance's start")),
                0,
            );
            const value = Duration.seconds({ milliseconds }) * gigabytes;

            return { meter: computeUsage, attributes: {}, scope, installation, value };
        });
    },

    /** Read the bytes of each space's provisioned databases, by reference. */
    async databases(
        records: DatabaseConnection,
        bytes: (reference: string) => Promise<number>,
    ): Promise<Measurement[]> {
        const rows = await records
            .select({
                scope: database.table.scope,
                reference: database.table.reference,
                manager: database.table.managerInstallationId,
            })
            .from(database.table)
            .where(isNotNull(database.table.reference));

        return Promise.all(
            rows.map(async (row) => ({
                meter: databaseUsage,
                attributes: {},
                scope: row.scope,
                installation: row.manager,
                value: await bytes(present(row.reference, "a provisioned database's reference")),
            })),
        );
    },

    /** Read the bytes of each installation's databases, by installation. */
    async installations(
        records: DatabaseConnection,
        bytes: (installed: {
            readonly scope: Identifier<"space">;
            readonly installationId: Identifier<"installation">;
        }) => Promise<number>,
    ): Promise<Measurement[]> {
        // find the application installations managing provisioned databases, each once
        const rows = await records
            .select({ scope: database.table.scope, manager: database.table.managerInstallationId })
            .from(database.table)
            .where(isNotNull(database.table.reference))
            .groupBy(database.table.scope, database.table.managerInstallationId);
        const owners = rows.flatMap((row) =>
            row.manager === null ? [] : [{ scope: row.scope, installation: row.manager }],
        );

        // read each installation's bytes
        return Promise.all(
            owners.map(async ({ scope, installation }) => ({
                meter: databaseUsage,
                attributes: {},
                scope,
                installation,
                value: await bytes({ scope, installationId: installation }),
            })),
        );
    },

    /** Read the bytes of each space's provisioned buckets, by bucket. */
    async buckets(
        records: DatabaseConnection,
        bytes: (bucketId: Identifier<"bucket">) => Promise<number>,
    ): Promise<Measurement[]> {
        const rows = await records
            .select({
                id: bucket.table.id,
                scope: bucket.table.scope,
                manager: bucket.table.managerInstallationId,
            })
            .from(bucket.table)
            .where(isNotNull(bucket.table.reference));

        return Promise.all(
            rows.map(async (row) => ({
                meter: bucketUsage,
                attributes: {},
                scope: row.scope,
                installation: row.manager,
                value: await bytes(row.id),
            })),
        );
    },
};
