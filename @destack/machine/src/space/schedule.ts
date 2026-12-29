import { AccessContext, Caller } from "@destack/access";
import { and, desc, eq, type Table, TABLE } from "@destack/db";
import { type Cursor, DatabaseSnapshot, type LogCursor } from "@destack/db/database";
import { backup } from "@destack/installation/object";
import { backupSchedule, BackupSchedule } from "@destack/installation/setting";
import { revision } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { SettingValue } from "@destack/setting/object";
import type { Digest } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { SpaceSnapshot } from "./snapshot.ts";
import type { Space } from "./space.ts";

/** How long the first change waits for a backup: the shortest interval of a schedule. */
const DELAY_MILLISECONDS = 60 * 60_000;

/** Back a space up after changes, as often as its setting says, with its builtin tables. */
export function backupCursor(space: Space, store: ObjectStore, builtin: readonly Table[]): Cursor {
    // read the changes of what a restore brings back, without the revisions, which backups have too
    const { database } = space;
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
        batch: { age: DELAY_MILLISECONDS },
        interval: DELAY_MILLISECONDS,
        take: async () => {
            // let a new space fill before its first backup
            const now = store.clock.now();
            const checkpoint = await database.log.checkpoint(cursor.name);
            if (checkpoint === undefined) {
                await database.log.place(cursor, Number.MAX_SAFE_INTEGER);

                return now + DELAY_MILLISECONDS;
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
            if (last !== undefined && last.snapshot === null) {
                return now + DELAY_MILLISECONDS;
            }

            // go on after the changes that the last finished one has, whatever failed since
            const after =
                last?.snapshot == null
                    ? checkpoint
                    : await advance(space, cursor, last.snapshot, checkpoint);

            // skip a space that has not changed, comparing the marks of its resources
            const { changes } = await database.log.read({ tables: cursor.tables, after, limit: 1 });
            if (last !== undefined && changes.length === 0) {
                const isStale =
                    interval !== undefined &&
                    last.snapshot !== null &&
                    (await SpaceSnapshot.isStale(space, last.snapshot));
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

            return now + DELAY_MILLISECONDS;
        },
    };
}

/** Advance a cursor to the position of a backup, and return where it is. */
async function advance(
    { blobs, database }: Space,
    cursor: LogCursor,
    digest: Digest,
    checkpoint: number,
): Promise<number> {
    // leave it where it is for a backup of another log
    const { database: rows } = await SpaceSnapshot.read(blobs, digest);
    const { position } = await DatabaseSnapshot.read(blobs, rows);
    const current = await database.log.position();
    const isSame = position.log === current.log && position.epoch === current.epoch;
    if (!isSame || position.sequence <= checkpoint) {
        return checkpoint;
    }
    await database.log.advance(cursor, position.sequence, Number.MAX_SAFE_INTEGER);

    return position.sequence;
}
