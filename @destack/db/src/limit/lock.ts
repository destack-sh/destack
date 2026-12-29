import type { DatabaseConnection } from "../database/index.ts";
import { and, eq, inArray, sql } from "../sql/index.ts";
import { defineTable, text } from "../table/index.ts";

/** The holders of named locks, after Chubby's locks. */
export const lock = defineTable(
    "destack_lock",
    {
        /** What is locked, such as a controller. */
        name: text("name").primaryKey(),
        /** The instance of the holder, whose liveness keeps the lock. */
        instance: text("instance").notNull(),
        /** The holder within its instance, such as a control loop. */
        holder: text("holder").notNull(),
    },
    { restore: "none" },
);

/** A holder of named locks over one database, such as a control loop, taking them in batches. */
export class LockHolder {
    /** The database keeping the locks. */
    readonly database: DatabaseConnection;
    /** The holder's instance. */
    readonly instance: string;
    /** The holder. */
    readonly holder: string;
    /** Report whether another holder's instance still runs, which keeps its locks. */
    readonly isLive: (instance: string) => boolean;
    /** The takes waiting for the next batch, by name. */
    #pending = new Map<string, PromiseWithResolvers<boolean>>();
    /** Whether a batch is being taken, which the waiting takes follow. */
    #isTaking = false;

    /** Describe a holder of locks. */
    constructor(
        database: DatabaseConnection,
        instance: string,
        holder: string,
        isLive: (instance: string) => boolean,
    ) {
        // keep the database, the holder and its liveness check
        this.database = database;
        this.instance = instance;
        this.holder = holder;
        this.isLive = isLive;
    }

    /** Take a name's lock unless another live holder has it, with the takes asked meanwhile. */
    take(name: string): Promise<boolean> {
        // join the next batch
        const known = this.#pending.get(name);
        if (known !== undefined) {
            return known.promise;
        }
        const taking = Promise.withResolvers<boolean>();
        this.#pending.set(name, taking);

        // start taking batches unless a batch is being taken
        if (!this.#isTaking) {
            this.#isTaking = true;
            queueMicrotask(() => void this.#drain());
        }

        return taking.promise;
    }

    /** Release the holder's locks, all or some by name, and list the released names. */
    async release(names?: readonly string[]): Promise<string[]> {
        const named = names === undefined ? undefined : inArray(lock.name, [...names]);
        const released = await this.database.transaction(
            async (transaction) =>
                await transaction
                    .delete(lock)
                    .where(and(eq(lock.holder, this.holder), named))
                    .returning({ name: lock.name }),
        );

        return released.map((row) => row.name);
    }

    /** Take the waiting batches one after another until none waits. */
    async #drain(): Promise<void> {
        while (this.#pending.size > 0) {
            // take the waiting names at once, then resolve each take
            const batch = this.#pending;
            this.#pending = new Map();
            try {
                const held = await this.#takeAll([...batch.keys()]);
                for (const [name, taking] of batch) {
                    taking.resolve(held.has(name));
                }
            } catch (error) {
                for (const taking of batch.values()) {
                    taking.reject(error);
                }
            }
        }
        this.#isTaking = false;
    }

    /** Take the names' locks, writing only to take free ones or stopped holders' over. */
    async #takeAll(names: readonly string[]): Promise<ReadonlySet<string>> {
        // keep the locks this holder has, and leave those other live holders have
        const rows = await this.database
            .select({ name: lock.name, instance: lock.instance, holder: lock.holder })
            .from(lock)
            .where(inArray(lock.name, [...names]));
        const holders = new Map(rows.map((row) => [row.name, row]));
        const held = names.filter((name) => holders.get(name)?.holder === this.holder);
        const free = names.filter((name) => {
            const row = holders.get(name);

            return row === undefined || (row.holder !== this.holder && !this.isLive(row.instance));
        });
        if (free.length === 0) {
            return new Set(held);
        }

        // take the free ones, and stopped holders' unless another holder took one meanwhile
        const { instance, holder } = this;
        const stopped = [...new Set(free.flatMap((name) => holders.get(name)?.holder ?? []))];
        const taken = await this.database.transaction(
            async (transaction) =>
                await transaction
                    .insert(lock)
                    .values(free.map((name) => ({ name, instance, holder })))
                    .onConflictDoUpdate({
                        target: [lock.name],
                        set: { instance, holder },
                        setWhere: stopped.length === 0 ? sql`FALSE` : inArray(lock.holder, stopped),
                    })
                    .returning({ name: lock.name }),
        );

        return new Set([...held, ...taken.map((row) => row.name)]);
    }
}
