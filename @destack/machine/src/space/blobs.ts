import * as accountObject from "@destack/account/object";
import { and, eq, exists, gte, isNull, lte, not, or } from "@destack/db";
import {
    ChangeSet,
    type DatabaseConnection,
    type Projection,
    type Snapshot,
} from "@destack/db/database";
import { backup, backupBlob } from "@destack/installation/object";
import type { Digest } from "@destack/schema";
import type { Space } from "./space.ts";

/** The index of the blobs that the backups of a space have, by ranges of backups. */
export class BackupIndex {
    /** The space. */
    readonly #space: Pick<Space, "id" | "database">;

    /** Read and write the index of a space. */
    constructor(space: Pick<Space, "id" | "database">) {
        this.#space = space;
    }

    /** Add the blobs of a new backup, and return its sequence. */
    async add(transaction: DatabaseConnection, blobs: Iterable<Digest>): Promise<number> {
        // number the backup after every other one
        const scope = this.#space.id;
        const reader = transaction.snapshot();
        const sequence = (await this.#last(reader)) + 1;
        const changes = new ChangeSet();

        // end the range of each blob that the backup lacks
        const added = new Set(blobs);
        const open = await reader
            .read(backupBlob)
            .findMany({ where: { scope, last: { isNull: true } } });
        for (const before of open.filter(({ digest }) => !added.delete(digest))) {
            changes.write({
                table: backupBlob,
                before,
                after: { ...before, last: sequence - 1 },
            });
        }

        // start a range for each new blob
        for (const digest of added) {
            changes.write({
                table: backupBlob,
                before: null,
                after: { scope, digest, first: sequence, last: null },
            });
        }
        await changes.apply(transaction);

        return sequence;
    }

    /** List the blobs of a backup by its sequence. */
    async list(database: DatabaseConnection, sequence: number): Promise<Digest[]> {
        const rows = await database
            .select({ digest: backupBlob.digest })
            .from(backupBlob)
            .where(
                and(
                    eq(backupBlob.scope, this.#space.id),
                    lte(backupBlob.first, sequence),
                    or(isNull(backupBlob.last), gte(backupBlob.last, sequence)),
                ),
            );

        return rows.map(({ digest }) => digest);
    }

    /** Delete the ranges without a backup. */
    async prune(): Promise<void> {
        const { table } = backup;
        await this.#space.database.transaction(async (transaction) => {
            const backups = transaction
                .select({ id: table.id })
                .from(table)
                .where(
                    and(
                        eq(table.scope, backupBlob.scope),
                        gte(table.sequence, backupBlob.first),
                        or(isNull(backupBlob.last), lte(table.sequence, backupBlob.last)),
                    ),
                );
            await transaction
                .delete(backupBlob)
                .where(and(eq(backupBlob.scope, this.#space.id), not(exists(backups))));
        });
    }

    /** Declare the projection that prunes the index after a backup is deleted. */
    projection(): Projection {
        return {
            name: "destack.backup.prune",
            key: "id",
            result: "rows",
            all: [{ table: accountObject.space.table, column: "id" }],
            reads: [{ table: backup.table, fields: ["sequence"], on: { id: "scope" } }],
            project: async (key) => {
                if (key === this.#space.id) {
                    await this.prune();
                }
            },
        };
    }

    /** Read the last sequence of the backups and ranges, 0 without any. */
    async #last(reader: Pick<Snapshot, "read">): Promise<number> {
        // read the last backup, and the last start and end of a range
        const scope = this.#space.id;
        const [copied, started, ended] = await Promise.all([
            reader.read(backup.table).findFirst({
                where: { scope, sequence: { isNotNull: true } },
                orderBy: { sequence: "desc" },
            }),
            reader.read(backupBlob).findFirst({ where: { scope }, orderBy: { first: "desc" } }),
            reader.read(backupBlob).findFirst({
                where: { scope, last: { isNotNull: true } },
                orderBy: { last: "desc" },
            }),
        ]);

        return Math.max(copied?.sequence ?? 0, started?.first ?? 0, ended?.last ?? 0);
    }
}
