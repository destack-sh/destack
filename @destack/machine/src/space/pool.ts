import { Placement, type PlacementStatus } from "@destack/account/object";
import { Failure } from "@destack/error";
import { ObjectError } from "@destack/object/error";
import { MachineError } from "../error/index.ts";
import type { Health } from "@destack/object/server";
import type { Identifier } from "@destack/schema";

/** Minimal placement fields a space pool reads during sync. */
export interface SpacePlacement {
    /** The placed space. */
    readonly space: { readonly id: Identifier<"space"> };
    /** The target machine while the space moves, null or absent when steady. */
    readonly target?: { readonly id: Identifier<"machine"> } | null;
    /** Whether the space is still starting or already serving. */
    readonly status: PlacementStatus;
    /** Epoch milliseconds when this placement first served, null until first opening. */
    readonly servedAt: number | null;
}

/** How a SpacePool activates and retains spaces. */
export type ActivationPolicy =
    | { readonly kind: "eager" }
    | { readonly kind: "on-demand"; readonly idleMilliseconds?: number };

/** Default idle window before an on-demand space is evicted. */
export const DEFAULT_IDLE_MILLISECONDS = 300_000;

/** Active space hooks managed by SpacePool. */
export interface SpaceEntry {
    /** The space identifier. */
    readonly id: Identifier<"space">;
    /** Start the opened space once. */
    readonly start: () => Promise<void>;
    /** Restart if the space's role in the directory changed, returning the current role. */
    readonly restartIfRoleChanged: () => Promise<"primary" | "standby" | "leaving">;
    /** Report whether this space can be evicted without dropping active work. */
    readonly isIdle?: () => boolean | Promise<boolean>;
    /** Close the space and release its resources. */
    readonly close: () => Promise<void>;
    /** Close and delete the space's stored database. */
    readonly destroy: () => Promise<void>;
}

/** Lifecycle promises and settled entry of one active space. */
interface ActiveSpace<Entry extends SpaceEntry> {
    /** Settles once `open()` completes. */
    readonly opening: Promise<Entry>;
    /** Settles once `start()` completes. */
    readonly starting: Promise<Entry>;
    /** The started entry, set once `start()` resolves. */
    entry?: Entry;
    /** Whether a placement sync arrived while `start()` was still in flight. */
    isStale?: boolean;
}

/** Options for constructing a SpacePool. */
export interface SpacePoolOptions<Entry extends SpaceEntry> {
    /** The hosting machine identifier. */
    readonly machineId: Identifier<"machine">;
    /** The machine's health gate. */
    readonly health: Health;
    /** List the spaces whose databases the machine keeps. */
    readonly list: () => Promise<readonly Identifier<"space">[]>;
    /** Activation policy: eager (always-on) or on-demand (scale-to-zero). */
    readonly policy: ActivationPolicy;
    /** Open a space on demand, which the pool then starts. */
    readonly open: (space: Identifier<"space">) => Promise<Entry>;
    /** List spaces that remained open across an unclean exit, to re-open on startup. */
    readonly recover?: () => Promise<readonly Identifier<"space">[]>;
    /** Schedule background wakes for spaces wanted open by placement sync. */
    readonly wake?: (spaces: ReadonlySet<Identifier<"space">>) => void;
    /** Notify the scheduler after a space is idle-evicted so due alarms can wake it again. */
    readonly evicted?: (space: Identifier<"space">) => void;
    /** Prune retained builds for spaces no longer stored on this machine. */
    readonly prune: (stored: readonly Identifier<"space">[]) => Promise<void>;
    /** Report the stored spaces that have no placement and stay. */
    readonly unplaced: (spaces: readonly Identifier<"space">[]) => void;
    /** Report background lifecycle errors. */
    readonly capture: (error: unknown) => void;
    /** Read current epoch milliseconds. */
    readonly now: () => number;
}

/** Manages active spaces on a machine with eager or on-demand activation. */
export class SpacePool<Entry extends SpaceEntry> {
    /** The activation policy. */
    readonly policy: ActivationPolicy;
    /** Active or starting spaces by space identifier. */
    readonly #spaces = new Map<Identifier<"space">, ActiveSpace<Entry>>();
    /** Spaces currently closing, by space identifier. */
    readonly #closing = new Map<Identifier<"space">, Promise<void>>();
    /** Last touch timestamp per active space for idle eviction. */
    readonly #touched = new Map<Identifier<"space">, number>();
    /** Callbacks awaiting a space's activation, by space identifier. */
    readonly #waiters = new Map<Identifier<"space">, Set<() => void>>();
    /** Spaces recovered from an unclean exit until opened or unplaced. */
    readonly #recovered = new Set<Identifier<"space">>();
    /** Latest set of placed space identifiers observed by sync. */
    #lastPlacedIds = new Set<Identifier<"space">>();
    /** Pool options. */
    readonly #options: SpacePoolOptions<Entry>;

    /** Create a space pool with the given activation policy. */
    constructor(options: SpacePoolOptions<Entry>) {
        this.#options = options;
        this.policy = options.policy;
    }

    /** List active spaces, awaiting any still starting. */
    async list(): Promise<Entry[]> {
        return await Promise.all([...this.#spaces.values()].map((active) => active.starting));
    }

    /** Return entries of active or starting spaces. */
    entries(): readonly (readonly [Identifier<"space">, Promise<Entry>])[] {
        return [...this.#spaces].map(([id, active]) => [id, active.starting] as const);
    }

    /** Return an active space promise if already started. */
    get(space: Identifier<"space">): Promise<Entry> | undefined {
        return this.#spaces.get(space)?.starting;
    }

    /** Wait until a space is activated, returning immediately when already active or aborted. */
    waitActive(space: Identifier<"space">, signal?: AbortSignal): Promise<void> {
        if (this.#spaces.has(space) || signal?.aborted === true) {
            return Promise.resolve();
        }

        return new Promise<void>((resolve) => {
            // register the waiter and remove it if the caller aborts first
            let set = this.#waiters.get(space);
            if (set === undefined) {
                set = new Set();
                this.#waiters.set(space, set);
            }
            const wake = () => {
                // remove this waiter and resolve its promise
                set.delete(wake);
                if (set.size === 0) {
                    this.#waiters.delete(space);
                }
                signal?.removeEventListener("abort", wake);
                resolve();
            };
            set.add(wake);
            signal?.addEventListener("abort", wake, { once: true });
        });
    }

    /** Open a space on demand and start it, answering before it started. */
    open(space: Identifier<"space">): Promise<Entry> {
        const starting = this.activate(space);

        return this.#spaces.get(space)?.opening ?? starting;
    }

    /** Activate a space on demand, deduplicating concurrent starts. */
    activate(space: Identifier<"space">): Promise<Entry> {
        // touch and reuse an active or starting space
        this.#touched.set(space, this.#options.now());
        const existing = this.#spaces.get(space);
        if (existing !== undefined) {
            return existing.starting;
        }

        // refuse activation while the machine is not serving
        const refused = this.#options.health.refusal();
        if (refused !== undefined) {
            return Promise.reject(refused);
        }

        // open and start once after any in-flight close settles, re-checking health before opening
        const refuse = (error: unknown): never => {
            if (ObjectError.is(error, "SERVER_UNAVAILABLE")) {
                throw error;
            }
            const failure = Failure.of(error);
            throw ObjectError.of(
                "SERVER_UNAVAILABLE",
                `space '${space}' is unavailable: cannot start: ${failure.message}`,
                {
                    cause: error,
                    ...(failure.retryAfter === undefined ? {} : { retryAfter: failure.retryAfter }),
                },
            );
        };
        const closing = this.#closing.get(space);
        const opening = (closing === undefined ? Promise.resolve() : closing.catch(() => {}))
            .then(() => {
                // check health again after waiting for close so draining machines never open
                const currentRefusal = this.#options.health.refusal();
                if (currentRefusal !== undefined) {
                    throw currentRefusal;
                }

                return this.#options.open(space);
            })
            .catch(refuse);
        const active: ActiveSpace<Entry> = {
            opening,
            starting: opening.then(async (entry) => {
                // start the entry and set it once it started
                await entry.start().catch(refuse);
                if (this.#spaces.get(space) === active) {
                    active.entry = entry;
                }
                this.#recovered.delete(space);

                return entry;
            }),
        };
        active.starting
            .then(
                async (entry) => {
                    // reconcile once if a placement sync arrived while start was in flight
                    if (this.#spaces.get(space) === active && active.isStale === true) {
                        active.isStale = false;
                        await this.#reconcileEntry(space, active, entry, this.#lastPlacedIds);
                    }
                },
                () => {
                    if (this.#spaces.get(space) === active) {
                        this.#forget(space);
                    }
                },
            )
            .catch((error: unknown) => this.#options.capture(error));
        this.#spaces.set(space, active);
        const waiters = this.#waiters.get(space);
        if (waiters !== undefined) {
            this.#waiters.delete(space);
            for (const wake of waiters) {
                wake();
            }
        }

        return active.starting;
    }

    /** Close a space once, forgetting only the closed entry when done. */
    #close(space: Identifier<"space">, entry: Entry, expected: ActiveSpace<Entry>): Promise<void> {
        // join a close under way
        const known = this.#closing.get(space);
        if (known !== undefined) {
            return known;
        }

        // close the entry and forget only if it is still the active entry
        const closing = entry.close().finally(() => {
            this.#forget(space, expected);
            if (this.#closing.get(space) === closing) {
                this.#closing.delete(space);
            }
        });
        this.#closing.set(space, closing);

        return closing;
    }

    /** Close an active space and open it again. */
    async reopen(space: Identifier<"space">): Promise<Entry> {
        const active = this.#spaces.get(space);
        if (active !== undefined) {
            const entry = await active.starting;
            await this.#close(space, entry, active);
        }

        return await this.activate(space);
    }

    /** Sync active spaces against the machine's current placements. */
    async sync(rows: readonly SpacePlacement[], isFirstUp: boolean): Promise<void> {
        // prune retained builds for removed volumes on first transition to up
        const stored: Identifier<"space">[] = [];
        if (isFirstUp) {
            stored.push(...(await this.#options.list()));
            await this.#options.prune(stored);
        }

        // eager policy activates every stored and placed space up front
        const placedIds = new Set(rows.map((row) => row.space.id));
        this.#lastPlacedIds = placedIds;
        if (this.policy.kind === "eager") {
            const all = new Set([...stored, ...placedIds]);
            await Promise.all(
                [...all].map((space) =>
                    this.activate(space).catch((error: unknown) => this.#options.capture(error)),
                ),
            );
        }
        // on-demand policy schedules background wakes without blocking sync
        else {
            const recovered = isFirstUp ? ((await this.#options.recover?.()) ?? []) : [];
            for (const id of recovered) {
                if (placedIds.has(id)) {
                    this.#recovered.add(id);
                }
            }

            // drop recovered spaces no longer placed here
            for (const id of this.#recovered) {
                if (!placedIds.has(id)) {
                    this.#recovered.delete(id);
                }
            }

            // schedule incoming transfers, unserved spaces and recovered spaces for background wake
            const wanted = new Set<Identifier<"space">>(this.#recovered);
            for (const row of rows) {
                if (row.target?.id === this.#options.machineId || Placement.isUnserved(row)) {
                    wanted.add(row.space.id);
                }
            }
            this.#options.wake?.(wanted);

            // open stored spaces without a placement here, which leave when they moved or were deleted
            const unplaced: Identifier<"space">[] = [];
            for (const id of stored) {
                if (!placedIds.has(id) && !this.#spaces.has(id)) {
                    await this.activate(id).catch((error: unknown) => {
                        const isUnplaced =
                            error instanceof Error &&
                            MachineError.is(error.cause, "SPACE_UNAVAILABLE");
                        if (isUnplaced) {
                            unplaced.push(id);
                        } else {
                            this.#options.capture(error);
                        }
                    });
                }
            }

            // report the others, whose files stay
            if (unplaced.length > 0) {
                this.#options.unplaced(unplaced);
            }
        }

        // reconcile role changes on already-started spaces and mark openings in flight as stale
        const started: (readonly [Identifier<"space">, ActiveSpace<Entry>, Entry])[] = [];
        for (const [id, active] of this.#spaces) {
            if (active.entry === undefined) {
                active.isStale = true;
            } else {
                started.push([id, active, active.entry]);
            }
        }
        await Promise.all(
            started.map(([id, active, entry]) =>
                this.#reconcileEntry(id, active, entry, placedIds),
            ),
        );
    }

    /** Reconcile one started entry's role, destroying it if leaving. */
    async #reconcileEntry(
        id: Identifier<"space">,
        active: ActiveSpace<Entry>,
        entry: Entry,
        placedIds: ReadonlySet<Identifier<"space">>,
    ): Promise<void> {
        try {
            const role = await entry.restartIfRoleChanged();
            if (role === "leaving") {
                this.#forget(id, active);
                const destroying = entry.destroy();
                this.#closing.set(id, destroying);
                try {
                    await destroying;
                } finally {
                    if (this.#closing.get(id) === destroying) {
                        this.#closing.delete(id);
                    }
                }

                // restart immediately if it is already moving back here
                if (placedIds.has(id)) {
                    await this.activate(id);
                }
            }
        } catch (error) {
            // leave a space without a placement to its callers
            const isUnplaced =
                MachineError.is(error, "SPACE_UNAVAILABLE") ||
                (error instanceof Error && MachineError.is(error.cause, "SPACE_UNAVAILABLE"));
            if (!isUnplaced) {
                this.#options.capture(error);
            }
        }
    }

    /** Evict an idle space, returning true if it was closed. */
    async evict(space: Identifier<"space">, idleBefore?: number): Promise<boolean> {
        // skip spaces that are not active or still busy
        const active = this.#spaces.get(space);
        if (active === undefined) {
            return false;
        }
        const entry = await active.starting.catch(() => undefined);

        // check active identity, idle window and busyness before detaching
        if (
            entry === undefined ||
            this.#spaces.get(space) !== active ||
            (idleBefore !== undefined && (this.#touched.get(space) ?? Infinity) > idleBefore) ||
            (await entry.isIdle?.()) === false ||
            this.#spaces.get(space) !== active ||
            (idleBefore !== undefined && (this.#touched.get(space) ?? Infinity) > idleBefore)
        ) {
            return false;
        }

        // detach before closing so calls arriving during archive upload wait and reopen
        this.#forget(space, active);
        await this.#close(space, entry, active);
        this.#options.evicted?.(space);

        return true;
    }

    /** Evict all idle spaces past the policy's idle window. */
    async sweepIdle(now: number = this.#options.now()): Promise<number> {
        // skip eviction under eager policy or when no idle window is configured
        if (this.policy.kind !== "on-demand" || this.policy.idleMilliseconds === undefined) {
            return 0;
        }

        // evict every space past the idle window
        let evicted = 0;
        const idleBefore = now - this.policy.idleMilliseconds;
        for (const [space, lastUsed] of this.#touched.entries()) {
            if (lastUsed <= idleBefore) {
                if (await this.evict(space, idleBefore)) {
                    evicted += 1;
                }
            }
        }

        return evicted;
    }

    /** Close every active space, refusing with any that failed to close. */
    async closeAll(): Promise<void> {
        // release any callers waiting on asleep spaces
        for (const waiters of this.#waiters.values()) {
            for (const wake of waiters) {
                wake();
            }
        }
        this.#waiters.clear();

        // await every starting space even if one failed
        const started = await Promise.allSettled(
            [...this.#spaces].map(async ([id, active]) => ({
                id,
                active,
                entry: await active.starting,
            })),
        );

        // close each started space and remove it from the active table
        const closed = await Promise.allSettled(
            started.flatMap((result) => {
                if (result.status !== "fulfilled") {
                    return [];
                }
                this.#forget(result.value.id, result.value.active);

                return [this.#close(result.value.id, result.value.entry, result.value.active)];
            }),
        );

        // surface every close failure
        const failures = closed.flatMap((result): unknown[] =>
            result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length > 0) {
            throw new AggregateError(failures, "some spaces did not close");
        }
    }

    /** Detach a space from active and touched maps when it still holds expected. */
    #forget(space: Identifier<"space">, expected?: ActiveSpace<Entry>): void {
        if (expected !== undefined && this.#spaces.get(space) !== expected) {
            return;
        }
        this.#spaces.delete(space);
        this.#touched.delete(space);
    }
}
