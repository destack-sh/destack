import { AccessContext, Caller } from "@destack/access";
import { and, desc, eq, type Table, TABLE } from "@destack/db";
import { type Cursor, DatabaseSnapshot, type LogCursor } from "@destack/db/database";
import { DatabaseError } from "@destack/db/error";
import { backup } from "@destack/installation/object";
import { backupSchedule, BackupSchedule } from "@destack/installation/setting";
import { revision } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { SettingValue } from "@destack/setting/object";
import type { Digest } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { SpaceSnapshot } from "./snapshot.ts";
import type { Space } from "./space.ts";

/** The longest that a change waits for a backup: the shortest interval of a schedule. */
const MAX_DELAY_MILLISECONDS = 60 * 60_000;

/** The last digits of an identifier, which are random. */
const DELAY_DIGITS = 8;

/** Back a space up after changes, as often as its setting says, with its builtin tables. */
export function backupCursor(space: Space, store: ObjectStore, builtin: readonly Table[]): Cursor {
    // read the changes of what a restore brings back, without the revisions, which backups have too
    const { database } = space;
    const delay = delayOf(space.id);
    const tables = new Map(
        [...builtin, ...store.objects.map(({ table }) => table)].map((table) => [
            table[TABLE].sqlName,
            table,
        ]),
    );
    const cursor = {
        name: "backup",
        tables: [...tables.values()].filter(
            ({ [TABLE]: { restore, sqlName } }) =>
                ["all", "missing"].includes(restore) && sqlName !== revision.table[TABLE].sqlName,
        ),
    };

    return {
        ...cursor,
        batch: { age: delay },
        interval: delay,
        take: async () => {
            // let a new space fill before its first backup
            const now = store.clock.now();
            const checkpoint = await database.log.checkpoint(cursor.name);
            if (checkpoint === undefined) {
                await database.log.place(cursor, 0);

                return now + delay;
            }

            // read the schedule and the backups it made
            const snapshot = database.snapshot();
            const { value } = await SettingValue.resolve(snapshot, backupSchedule, {
                scope: space.id,
            });
            const schedule = BackupSchedule.parse(value);
            const interval = BackupSchedule.interval(schedule);
            const { table } = backup;
            const scheduled = await database
                .select({
                    createdAt: table.createdAt,
                    expiresAt: table.expiresAt,
                    snapshot: table.snapshot,
                    generation: table.generation,
                    conditions: table.conditions,
                    deletedAt: table.deletedAt,
                })
                .from(table)
                .where(and(eq(table.scope, space.id), eq(table.reason, "schedule")))
                .orderBy(desc(table.createdAt));
            const rows = scheduled.filter((row) => backup.progress(row) !== "failed");
            const [last] = rows;
            const copied = last?.snapshot;
            if (copied === null) {
                return now + delay;
            }

            // skip a space without a change since then, comparing the marks of its resources
            if (copied !== undefined && !(await advance(space, cursor, copied, checkpoint))) {
                const isStale =
                    interval !== undefined && (await SpaceSnapshot.isStale(space, copied));
                if (!isStale) {
                    return undefined;
                }
            }

            // wait until the last one is old enough
            const next =
                last === undefined || interval === undefined ? now : last.createdAt + interval;
            if (next > now) {
                return next;
            }

            // back up as the space, unless its schedule is off
            const earlier = rows.flatMap(({ createdAt, expiresAt }) =>
                expiresAt === null ? [] : [{ createdAt, expiresAt }],
            );
            const expiresAt = BackupSchedule.expiry(schedule, now, earlier);
            if (expiresAt !== undefined) {
                await store.mutate(AccessContext.of(Caller.of(store.principal), now), {
                    id: RequestId.create(store.environment),
                    calls: [
                        backup.call("record", {
                            ...backup.in(space.id),
                            reason: "schedule",
                            expiresAt,
                        }),
                    ],
                });
            }

            return now + delay;
        },
    };
}

/** Read how long the changes of a space wait: 30 to 60 minutes, by its identifier. */
function delayOf(id: Space["id"]): number {
    const share = Number.parseInt(id.slice(-DELAY_DIGITS), 16) / 16 ** DELAY_DIGITS;

    return Math.floor((MAX_DELAY_MILLISECONDS * (1 + share)) / 2);
}

/** Advance a cursor past the changes that a backup has, and report whether there are others. */
async function advance(
    { blobs, database }: Space,
    cursor: LogCursor,
    digest: Digest,
    checkpoint: number,
): Promise<boolean> {
    // count a backup of another format as changed, and start where it is for another log
    const snapshot = await SpaceSnapshot.find(blobs, digest);
    if (snapshot === undefined) {
        return true;
    }
    const { position } = await DatabaseSnapshot.read(blobs, snapshot.database);
    const current = await database.log.position();
    const isSame = position.log === current.log && position.epoch === current.epoch;
    let after = isSame ? Math.max(position.sequence, checkpoint) : checkpoint;

    // look for a change, of which a compacted log may have had one
    let isChanged = true;
    try {
        const { tables } = cursor;
        const { changes, sequence } = await database.log.read({ tables, after, limit: 1 });
        isChanged = changes.length > 0;
        after = isChanged ? after : sequence;
    } catch (error) {
        if (!DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
            throw error;
        }
    }
    if (after > checkpoint) {
        await database.log.advance(cursor, after, 0);
    }

    return isChanged;
}
