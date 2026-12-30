import { defineTable, eq, integer, text } from "@destack/db";
import type { Alarm, DatabaseConnection } from "@destack/db/database";
import { type Environment, RetryPolicy, waitAborted } from "@destack/environment";
import { Failure } from "@destack/error";
import { type Identifier, schema } from "@destack/schema";

/** Backoff for failed wakes and database reads: 1 s doubling up to 60 s. */
const WAKE_RETRY = RetryPolicy.of({ maximumInterval: 60_000 });

/** Maximum spaces woken concurrently so restores never stampede memory. */
const MAX_CONCURRENT_WANTED = 8;

/** Per-space wake state tracked in memory alongside persisted due rows. */
interface AlarmEntry {
    /** Persisted earliest due timestamp, absent when no row exists. */
    dueAt?: number | undefined;
    /** Timestamp when placement sync first wanted this space open, absent when unwanted. */
    wantedAt?: number | undefined;
    /** Current wake lifecycle state for this space. */
    status: "idle" | "waking-alarm" | "waking-wanted" | "woken";
    /** Consecutive wake failures, reset on success or explicit update. */
    failures: number;
    /** Earliest retry timestamp after a failed wake, absent when not backing off. */
    retryAt?: number | undefined;
}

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
    /** Per-space alarm and wake state, keyed by space identifier. */
    readonly #entries = new Map<Identifier<"space">, AlarmEntry>();
    /** In-flight wake tasks awaited on stop. */
    readonly #inFlight = new Set<Promise<void>>();
    /** Whether persisted due timestamps have been loaded for the current run. */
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
        return this.#entries.get(spaceId)?.dueAt;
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

        // clear transient run state after in-flight wakes settle
        this.#loop = this.#loop.then(async () => {
            // await in-flight wakes, then reset wanted and retry state
            await Promise.allSettled(this.#inFlight);
            for (const [spaceId, entry] of this.#entries) {
                entry.wantedAt = undefined;
                entry.retryAt = undefined;
                entry.failures = 0;
                entry.status = "idle";
                if (entry.dueAt === undefined) {
                    this.#entries.delete(spaceId);
                }
            }
            this.#isLoaded = false;
            this.#databaseFailures = 0;
        });

        return this.#loop;
    }

    /** Record or update a space's next wake-up and wake the scheduler loop if running. */
    async set(spaceId: Identifier<"space">, dueAt: number): Promise<void> {
        // clear woken and retry state before persisting so the new time is always observed
        const entry = this.#entry(spaceId);
        entry.dueAt = dueAt;
        entry.failures = 0;
        entry.retryAt = undefined;
        if (entry.status === "woken") {
            entry.status = "idle";
        }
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
        const entry = this.#entries.get(spaceId);
        if (entry !== undefined) {
            entry.dueAt = undefined;
            entry.failures = 0;
            entry.retryAt = undefined;
            if (entry.status === "woken") {
                entry.status = "idle";
            }
            this.#pruneEntry(spaceId, entry);
        }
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
            const entry = this.#entry(spaceId);
            if (entry.wantedAt === undefined) {
                entry.wantedAt = now;
                if (entry.status === "woken") {
                    entry.status = "idle";
                }
                isChanged = true;
            }
        }

        // leave a space that is waking, as a failed wake retries
        for (const [spaceId, entry] of this.#entries) {
            if (
                entry.wantedAt !== undefined &&
                !spaces.has(spaceId) &&
                entry.status !== "waking-wanted"
            ) {
                entry.wantedAt = undefined;
                if (entry.dueAt === undefined) {
                    entry.failures = 0;
                    entry.retryAt = undefined;
                    if (entry.status === "woken") {
                        entry.status = "idle";
                    }
                    this.#pruneEntry(spaceId, entry);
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
        // clear wanted mark and drop transient retry state when no persisted alarm remains
        const entry = this.#entries.get(spaceId);
        if (entry?.wantedAt === undefined) {
            return;
        }
        entry.wantedAt = undefined;
        if (entry.dueAt === undefined) {
            entry.failures = 0;
            entry.retryAt = undefined;
            if (entry.status === "woken") {
                entry.status = "idle";
            }
            this.#pruneEntry(spaceId, entry);
        }
        this.#wakeLoop();
    }

    /** Mark a space evicted so any remaining persisted row wakes it again when due. */
    evicted(spaceId: Identifier<"space">): void {
        // reset retry state and re-arm any persisted alarm after eviction
        const entry = this.#entries.get(spaceId);
        if (entry === undefined) {
            return;
        }
        entry.failures = 0;
        entry.retryAt = undefined;
        if (entry.status === "woken") {
            entry.status = "idle";
            this.#wakeLoop();
        }
    }

    /** Schedule a retry with WAKE_RETRY backoff after a post-wake failure such as destroy. */
    retry(spaceId: Identifier<"space">): void {
        // ensure the space stays wanted, clear woken, advance backoff, and wake the loop
        const entry = this.#entry(spaceId);
        entry.wantedAt ??= this.#options.environment.clock.now();
        if (entry.status === "woken") {
            entry.status = "idle";
        }
        this.#scheduleRetry(spaceId, entry);
        this.#wakeLoop();
    }

    /** Return or create the in-memory entry for one space. */
    #entry(spaceId: Identifier<"space">): AlarmEntry {
        let entry = this.#entries.get(spaceId);
        if (entry === undefined) {
            entry = { status: "idle", failures: 0 };
            this.#entries.set(spaceId, entry);
        }

        return entry;
    }

    /** Remove an entry once it carries neither due time, wanted mark, nor active wake. */
    #pruneEntry(spaceId: Identifier<"space">, entry: AlarmEntry): void {
        if (entry.dueAt === undefined && entry.wantedAt === undefined && entry.status === "idle") {
            this.#entries.delete(spaceId);
        }
    }

    /** Advance failure count and record the next WAKE_RETRY backoff timestamp for a space. */
    #scheduleRetry(spaceId: Identifier<"space">, entry: AlarmEntry): void {
        entry.failures += 1;
        const delay = RetryPolicy.interval(WAKE_RETRY, entry.failures, () =>
            RetryPolicy.draw(`${spaceId}:${entry.failures}`),
        );
        entry.retryAt = this.#options.environment.clock.now() + delay;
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
            const entry = this.#entry(spaceId);
            entry.status = isWanted ? "waking-wanted" : "waking-alarm";
            const task = this.#fire(spaceId, signal).finally(() => {
                // clear in-flight status if still waking and wake the loop for remaining alarms
                const current = this.#entries.get(spaceId);
                if (current !== undefined) {
                    if (current.status === "waking-alarm" || current.status === "waking-wanted") {
                        current.status = "idle";
                    }
                    this.#pruneEntry(spaceId, current);
                }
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
            for (const [spaceId, entry] of this.#entries) {
                entry.dueAt = undefined;
                this.#pruneEntry(spaceId, entry);
            }
            for (const row of rows) {
                this.#entry(schema.identifier("space").parse(row.spaceId)).dueAt = row.dueAt;
            }
            this.#isLoaded = true;
        }

        // count active wanted wakes and pick the earliest eligible alarm or wanted space
        let wakingWanted = 0;
        for (const entry of this.#entries.values()) {
            if (entry.status === "waking-wanted") {
                wakingWanted += 1;
            }
        }
        let earliest:
            | {
                  readonly spaceId: Identifier<"space">;
                  readonly at: number;
                  readonly isWanted: boolean;
              }
            | undefined;
        for (const [spaceId, entry] of this.#entries) {
            if (entry.status !== "idle") {
                continue;
            }
            const retryAt = entry.retryAt ?? 0;
            if (entry.dueAt !== undefined) {
                const at = Math.max(entry.dueAt, retryAt);
                if (earliest === undefined || at < earliest.at) {
                    earliest = { spaceId, at, isWanted: false };
                }
            }
            if (entry.wantedAt !== undefined && wakingWanted < MAX_CONCURRENT_WANTED) {
                const at = Math.max(entry.wantedAt, retryAt);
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
            const entry = this.#entries.get(spaceId);
            if (
                entry !== undefined &&
                (entry.retryAt ?? 0) <= this.#options.environment.clock.now()
            ) {
                entry.failures = 0;
                entry.retryAt = undefined;
                entry.status = "woken";
            }
        } catch (error: unknown) {
            if (signal.aborted) {
                return;
            }
            if (Failure.of(error).retryAfter === undefined) {
                this.#options.capture(error, spaceId);
            }
            const entry = this.#entries.get(spaceId);
            if (
                entry === undefined ||
                (entry.dueAt === undefined && entry.wantedAt === undefined)
            ) {
                return;
            }

            // back off in memory while keeping the original due row durable across restarts
            this.#scheduleRetry(spaceId, entry);
        }
    }

    /** Stop the scheduler loop and wait for in-flight reads and wakes to settle. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.stop();
    }
}
