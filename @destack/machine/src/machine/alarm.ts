import { defineTable, eq, integer, text } from "@destack/db";
import type { Alarm, DatabaseConnection } from "@destack/db/database";
import { type Environment, RetryPolicy, waitAborted } from "@destack/environment";
import { type Identifier, schema } from "@destack/schema";

/** Backoff for failed wakes and database reads: 1 s doubling up to 60 s. */
const WAKE_RETRY = RetryPolicy.of({ maximumInterval: 60_000 });

/** Maximum wanted spaces woken concurrently, leaving persisted alarms unbounded. */
const MAX_CONCURRENT_WANTED = 8;

/** Options for constructing a machine-wide space alarm scheduler. */
export interface MachineAlarmOptions {
    /** The machine's own database, storing each space's next due wake-up. */
    readonly database: DatabaseConnection;
    /** The host clock the alarms fire against. */
    readonly environment: Pick<Environment, "clock">;
    /** Wake an evicted or sleeping space when its alarm fires. */
    readonly wake: (spaceId: Identifier<"space">) => Promise<void>;
    /** Report background wake-up or database errors. */
    readonly capture: (error: unknown, spaceId?: Identifier<"space">) => void;
}

/** Schedules per-space wake-ups in the machine's database while the machine serves. */
export class MachineAlarm implements AsyncDisposable {
    /** Persisted wake-up table: one earliest due timestamp per space, owned by that space. */
    static readonly table = defineTable("machine_alarm", {
        /** The space to wake. */
        spaceId: text("space_id").primaryKey(),
        /** The earliest due UTC epoch millisecond timestamp. */
        dueAt: integer("due_at").notNull(),
    });

    /** Scheduler dependencies. */
    readonly #options: MachineAlarmOptions;
    /** Spaces currently waking, excluded from re-firing until their wake settles. */
    readonly #waking = new Set<Identifier<"space">>();
    /** Wanted spaces currently waking, bounded separately from persisted alarms. */
    readonly #wakingWanted = new Set<Identifier<"space">>();
    /** Spaces woken for their current row, cleared on set, delete, eviction or stop. */
    readonly #woken = new Set<Identifier<"space">>();
    /** In-flight wake tasks awaited on stop. */
    readonly #inFlight = new Set<Promise<void>>();
    /** Consecutive wake failures per space, reset on success or explicit update. */
    readonly #failures = new Map<Identifier<"space">, number>();
    /** Earliest retry timestamp per space after a failed wake, kept in memory only. */
    readonly #retryAt = new Map<Identifier<"space">, number>();
    /** Earliest due timestamp per space, loaded once on start and kept in memory. */
    readonly #due = new Map<Identifier<"space">, number>();
    /** Spaces wanted by placement sync and when each was first wanted, kept in memory only. */
    readonly #wanted = new Map<Identifier<"space">, number>();
    /** Whether `#due` has been loaded from the machine's database for the current run. */
    #isLoaded = false;
    /** Consecutive database read failures in the scheduler loop. */
    #databaseFailures = 0;
    /** The current run, absent while stopped. */
    #running: AbortController | undefined;
    /** The runs and stops one after another, each beginning at the end of the one before. */
    #loop: Promise<void> = Promise.resolve();
    /** Aborts the loop's current sleep or idle wait when state changes. */
    #waiting: AbortController | undefined;
    /** Whether state changed while the loop was querying. */
    #isDirty = false;

    /** Create a machine alarm scheduler backed by the machine's database. */
    constructor(options: MachineAlarmOptions) {
        this.#options = options;
    }

    /** Return the next scheduled wake-up timestamp for a space, absent when none is recorded. */
    nextDue(spaceId: Identifier<"space">): number | undefined {
        return this.#due.get(spaceId);
    }

    /** Return an Alarm handle bound to one space. */
    alarm(spaceId: Identifier<"space">): Alarm {
        return {
            setAlarm: (at) => this.set(spaceId, at),
            deleteAlarm: () => this.delete(spaceId),
        };
    }

    /** Start the single scheduler loop while the machine serves. */
    start(): void {
        // leave a run in progress
        if (this.#running !== undefined) {
            return;
        }

        // begin at the end of a stop still in flight
        const running = new AbortController();
        this.#running = running;
        this.#loop = this.#loop.then(() => this.#run(running.signal));
    }

    /** Stop the scheduler loop and wait for in-flight reads and wakes to settle. */
    stop(): Promise<void> {
        // end the run and any pending sleep
        this.#running?.abort();
        this.#running = undefined;
        this.#wakeLoop();

        // forget the woken spaces after the last wake
        this.#loop = this.#loop.then(async () => {
            // wait for the wakes in flight
            await Promise.allSettled(this.#inFlight);

            // read every row and retry at once in the next run
            this.#woken.clear();
            this.#wanted.clear();
            this.#retryAt.clear();
            this.#failures.clear();
            this.#isLoaded = false;
            this.#databaseFailures = 0;
        });

        return this.#loop;
    }

    /** Record or update a space's next wake-up and wake the scheduler loop if running. */
    async set(spaceId: Identifier<"space">, dueAt: number): Promise<void> {
        // clear woken and retry state before persisting so the new time is always observed
        this.#woken.delete(spaceId);
        this.#failures.delete(spaceId);
        this.#retryAt.delete(spaceId);
        this.#due.set(spaceId, dueAt);
        await this.#options.database.transaction(async (transaction) => {
            await transaction
                .insert(MachineAlarm.table)
                .values({ spaceId, dueAt })
                .onConflictDoUpdate({
                    target: MachineAlarm.table.spaceId,
                    set: { dueAt },
                });
        });
        this.#wakeLoop();
    }

    /** Remove a space's scheduled wake-up and wake the scheduler loop if running. */
    async delete(spaceId: Identifier<"space">): Promise<void> {
        // forget woken and retry state and delete the space's persisted row
        this.#woken.delete(spaceId);
        this.#failures.delete(spaceId);
        this.#retryAt.delete(spaceId);
        this.#due.delete(spaceId);
        await this.#options.database.transaction(async (transaction) => {
            await transaction
                .delete(MachineAlarm.table)
                .where(eq(MachineAlarm.table.spaceId, spaceId));
        });
        this.#wakeLoop();
    }

    /** Sync the set of spaces wanted open by placement, ordered from when each was first wanted. */
    sync(spaces: ReadonlySet<Identifier<"space">>): void {
        // add newly wanted spaces at the current clock time
        let isChanged = false;
        const now = this.#options.environment.clock.now();
        for (const spaceId of spaces) {
            if (!this.#wanted.has(spaceId)) {
                this.#wanted.set(spaceId, now);
                this.#woken.delete(spaceId);
                isChanged = true;
            }
        }

        // drop spaces no longer wanted, clearing retry state if no persisted alarm remains
        for (const spaceId of this.#wanted.keys()) {
            if (!spaces.has(spaceId)) {
                this.#wanted.delete(spaceId);
                if (!this.#due.has(spaceId)) {
                    this.#failures.delete(spaceId);
                    this.#retryAt.delete(spaceId);
                    this.#woken.delete(spaceId);
                }
                isChanged = true;
            }
        }
        if (isChanged) {
            this.#wakeLoop();
        }
    }

    /** Remove one space from the wanted set without waiting for the next sync. */
    drop(spaceId: Identifier<"space">): void {
        if (!this.#wanted.delete(spaceId)) {
            return;
        }
        if (!this.#due.has(spaceId)) {
            this.#failures.delete(spaceId);
            this.#retryAt.delete(spaceId);
            this.#woken.delete(spaceId);
        }
        this.#wakeLoop();
    }

    /** Mark a space evicted so any remaining persisted row wakes it again when due. */
    evicted(spaceId: Identifier<"space">): void {
        this.#failures.delete(spaceId);
        this.#retryAt.delete(spaceId);
        if (this.#woken.delete(spaceId)) {
            this.#wakeLoop();
        }
    }

    /** Schedule a retry with WAKE_RETRY backoff after a post-wake failure such as destroy. */
    retry(spaceId: Identifier<"space">): void {
        // add the space for the next pass
        if (!this.#wanted.has(spaceId)) {
            this.#wanted.set(spaceId, this.#options.environment.clock.now());
        }

        // clear the woken mark, advance backoff, and wake the loop
        this.#woken.delete(spaceId);
        this.#scheduleRetry(spaceId);
        this.#wakeLoop();
    }

    /** Advance failure count and record the next WAKE_RETRY backoff timestamp for a space. */
    #scheduleRetry(spaceId: Identifier<"space">): void {
        // increment failures and schedule the next retry timestamp
        const failures = (this.#failures.get(spaceId) ?? 0) + 1;
        this.#failures.set(spaceId, failures);
        const delay = RetryPolicy.interval(WAKE_RETRY, failures, () =>
            RetryPolicy.draw(`${spaceId}:${failures}`),
        );
        this.#retryAt.set(spaceId, this.#options.environment.clock.now() + delay);
    }

    /** Signal the scheduler loop that persisted alarms or woken state changed. */
    #wakeLoop(): void {
        this.#isDirty = true;
        this.#waiting?.abort();
    }

    /** Run one serialized loop that reads pending alarms and fires due spaces. */
    async #run(signal: AbortSignal): Promise<void> {
        while (!signal.aborted) {
            // read the earliest pending space, backing off on database errors instead of stopping
            this.#isDirty = false;
            let next:
                | {
                      readonly spaceId: Identifier<"space">;
                      readonly at: number;
                      readonly isWanted: boolean;
                  }
                | undefined;
            try {
                next = await this.#nextDue();
                this.#databaseFailures = 0;
            } catch (error: unknown) {
                this.#options.capture(error);
                if (signal.aborted) {
                    return;
                }
                this.#databaseFailures += 1;
                const delay = RetryPolicy.interval(WAKE_RETRY, this.#databaseFailures, () =>
                    RetryPolicy.draw(`alarm-db:${this.#databaseFailures}`),
                );
                await this.#wait(delay, signal);
                continue;
            }
            if (signal.aborted) {
                return;
            }

            // wait until signaled when no alarms are pending
            if (next === undefined) {
                await this.#wait(undefined, signal);
                continue;
            }

            // sleep until the earliest alarm is due, or until signaled earlier
            const delay = next.at - this.#options.environment.clock.now();
            if (delay > 0) {
                await this.#wait(delay, signal);
                continue;
            }

            // launch wake concurrently so one slow space never blocks other due spaces
            const { spaceId, isWanted } = next;
            this.#waking.add(spaceId);
            if (isWanted) {
                this.#wakingWanted.add(spaceId);
            }
            const task = this.#fire(spaceId, signal).finally(() => {
                // clear in-flight markers and wake the loop to schedule any remaining alarms
                this.#waking.delete(spaceId);
                this.#wakingWanted.delete(spaceId);
                this.#inFlight.delete(task);
                this.#wakeLoop();
            });
            this.#inFlight.add(task);
        }
    }

    /** Pick the earliest pending space from persisted alarms and wanted openings. */
    async #nextDue(): Promise<
        | {
              readonly spaceId: Identifier<"space">;
              readonly at: number;
              readonly isWanted: boolean;
          }
        | undefined
    > {
        // load all persisted alarms once per run
        if (!this.#isLoaded) {
            const rows = await this.#options.database
                .select({
                    spaceId: MachineAlarm.table.spaceId,
                    dueAt: MachineAlarm.table.dueAt,
                })
                .from(MachineAlarm.table);
            this.#due.clear();
            for (const row of rows) {
                this.#due.set(schema.identifier("space").parse(row.spaceId), row.dueAt);
            }
            this.#isLoaded = true;
        }

        // pick the earliest persisted alarm unconditionally, skipping waking and woken spaces
        let earliest:
            | {
                  readonly spaceId: Identifier<"space">;
                  readonly at: number;
                  readonly isWanted: boolean;
              }
            | undefined;
        for (const [spaceId, dueAt] of this.#due) {
            if (this.#waking.has(spaceId) || this.#woken.has(spaceId)) {
                continue;
            }
            const at = Math.max(dueAt, this.#retryAt.get(spaceId) ?? 0);
            if (earliest === undefined || at < earliest.at) {
                earliest = { spaceId, at, isWanted: false };
            }
        }

        // consider wanted openings only while below the wanted concurrency bound
        if (this.#wakingWanted.size < MAX_CONCURRENT_WANTED) {
            for (const [spaceId, wantedAt] of this.#wanted) {
                if (this.#waking.has(spaceId) || this.#woken.has(spaceId)) {
                    continue;
                }
                const at = Math.max(wantedAt, this.#retryAt.get(spaceId) ?? 0);
                if (earliest === undefined || at < earliest.at) {
                    earliest = { spaceId, at, isWanted: true };
                }
            }
        }

        return earliest;
    }

    /** Sleep for `delay` milliseconds (or indefinitely) until signaled or stopped. */
    async #wait(delay: number | undefined, signal: AbortSignal): Promise<void> {
        if (signal.aborted || this.#isDirty) {
            return;
        }
        const controller = new AbortController();
        this.#waiting = controller;
        try {
            // sleep against the host clock when bounded, else wait on abort
            if (delay !== undefined) {
                await this.#options.environment.clock.sleep(delay, controller.signal);
            } else {
                await waitAborted(controller.signal);
            }
        } catch (error) {
            // only abort from wakeLoop or stop wakes the loop quietly; rethrow unexpected errors
            if (!controller.signal.aborted && !signal.aborted) {
                throw error;
            }
        } finally {
            if (this.#waiting === controller) {
                this.#waiting = undefined;
            }
        }
    }

    /** Wake a space, marking it woken on success or scheduling an in-memory retry on failure. */
    async #fire(spaceId: Identifier<"space">, signal: AbortSignal): Promise<void> {
        // wake the space; only the space itself sets or deletes its persisted row
        try {
            await this.#options.wake(spaceId);
            if ((this.#retryAt.get(spaceId) ?? 0) <= this.#options.environment.clock.now()) {
                this.#failures.delete(spaceId);
                this.#retryAt.delete(spaceId);
                this.#woken.add(spaceId);
            }
        } catch (error: unknown) {
            if (signal.aborted) {
                return;
            }
            this.#options.capture(error, spaceId);
            if (!this.#due.has(spaceId) && !this.#wanted.has(spaceId)) {
                return;
            }

            // back off in memory while keeping the original due row durable across restarts
            this.#scheduleRetry(spaceId);
        }
    }

    /** Stop the scheduler loop and wait for in-flight reads and wakes to settle. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.stop();
    }
}
