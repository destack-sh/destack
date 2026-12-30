import { and, defineTable, eq, integer, or, text } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { type Identifier, schema } from "@destack/schema";

/** Tracks local space followers and their last delivered sequence for closed-follower waking. */
export class SpaceFollower {
    /** Persisted local follower table: one row per `(source, follower, subscription)`. */
    static readonly table = defineTable("machine_follower", {
        /** The source space being followed. */
        sourceSpaceId: text("source_space_id").primaryKey(),
        /** The local follower space. */
        followerSpaceId: text("follower_space_id").primaryKey(),
        /** The subscription name. */
        name: text("name").primaryKey(),
        /** The last source log sequence delivered to this follower. */
        deliveredSequence: integer("delivered_sequence").notNull(),
    });

    /** Machine database storing follower delivery rows. */
    readonly #database: DatabaseConnection;

    /** Create a follower tracker backed by the machine's database. */
    constructor(database: DatabaseConnection) {
        this.#database = database;
    }

    /** Record the latest sequence a local follower space received from a local source space. */
    async recordDelivery(
        sourceSpaceId: Identifier<"space">,
        followerSpaceId: Identifier<"space">,
        name: string,
        deliveredSequence: number,
    ): Promise<void> {
        await this.#database.transaction(async (transaction) => {
            await transaction
                .insert(SpaceFollower.table)
                .values({
                    sourceSpaceId,
                    followerSpaceId,
                    name,
                    deliveredSequence,
                })
                .onConflictDoUpdate({
                    target: [
                        SpaceFollower.table.sourceSpaceId,
                        SpaceFollower.table.followerSpaceId,
                        SpaceFollower.table.name,
                    ],
                    set: { deliveredSequence },
                });
        });
    }

    /** Report whether any local follower of a space lags behind a sequence. */
    async hasBehind(sourceSpaceId: Identifier<"space">, sequence: number): Promise<boolean> {
        return (await this.#behind(sourceSpaceId, sequence)).size > 0;
    }

    /** Wake closed local followers behind a sequence via `wake`. */
    async wakeBehind(
        sourceSpaceId: Identifier<"space">,
        sequence: number,
        wake: (followerId: Identifier<"space">) => void,
    ): Promise<void> {
        const behind = await this.#behind(sourceSpaceId, sequence);
        for (const followerId of behind) {
            wake(followerId);
        }
    }

    /** Remove follower delivery rows for a space that left or was deleted. */
    async deleteSpace(space: Identifier<"space">): Promise<void> {
        await this.#database.transaction(async (transaction) => {
            await transaction
                .delete(SpaceFollower.table)
                .where(
                    or(
                        eq(SpaceFollower.table.followerSpaceId, space),
                        eq(SpaceFollower.table.sourceSpaceId, space),
                    ),
                );
        });
    }

    /** Prune follower delivery rows whose subscriptions ended on a follower space. */
    async prune(followerSpaceId: Identifier<"space">, active: ReadonlySet<string>): Promise<void> {
        // load recorded follows for this follower and delete those no longer active
        const rows = await this.#database
            .select({
                sourceSpaceId: SpaceFollower.table.sourceSpaceId,
                name: SpaceFollower.table.name,
            })
            .from(SpaceFollower.table)
            .where(eq(SpaceFollower.table.followerSpaceId, followerSpaceId));
        const stale = rows.filter((row) => !active.has(`${row.sourceSpaceId}:${row.name}`));
        if (stale.length === 0) {
            return;
        }
        await this.#database.transaction(async (transaction) => {
            for (const row of stale) {
                await transaction
                    .delete(SpaceFollower.table)
                    .where(
                        and(
                            eq(SpaceFollower.table.sourceSpaceId, row.sourceSpaceId),
                            eq(SpaceFollower.table.followerSpaceId, followerSpaceId),
                            eq(SpaceFollower.table.name, row.name),
                        ),
                    );
            }
        });
    }

    /** Find local followers of a space whose delivered sequence lags behind `sequence`. */
    async #behind(
        sourceSpaceId: Identifier<"space">,
        sequence: number,
    ): Promise<Set<Identifier<"space">>> {
        // collect local followers that lag behind the source sequence
        const rows = await this.#database
            .select()
            .from(SpaceFollower.table)
            .where(eq(SpaceFollower.table.sourceSpaceId, sourceSpaceId));
        const behind = new Set<Identifier<"space">>();
        for (const row of rows) {
            if (row.deliveredSequence < sequence) {
                behind.add(schema.identifier("space").parse(row.followerSpaceId));
            }
        }

        return behind;
    }
}
