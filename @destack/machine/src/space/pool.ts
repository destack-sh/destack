import { Placement, type PlacementStatus } from "@destack/account/object";
import { Failure } from "@destack/error";
import { ObjectError } from "@destack/object/error";
import type { Health } from "@destack/object/server";
import type { Identifier } from "@destack/schema";
import { MachineError } from "../error/index.ts";
import type { MachineAlarm } from "../machine/alarm.ts";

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
    | {
          readonly kind: "on-demand";
          readonly idleMilliseconds?: number;
          /** Maximum active spaces kept open in memory before LRU idle eviction runs. */
          readonly maxActive?: number;
      };

/** Default idle window before an on-demand space is evicted. */
export const DEFAULT_IDLE_MILLISECONDS = 300_000;

/** Host base memory reserve: 151 MiB measured idle base plus 105 MiB runtime headroom. */
const BASE_MEMORY_BYTES = 256 * 1024 * 1024;

/** Active space private memory: 64 MiB from 468-586 MiB across 4 spaces minus 151 MiB base. */
const SPACE_MEMORY_BYTES = 64 * 1024 * 1024;

/** Active space floor: holds the 4 default spaces on a 512 MiB host. */
const MINIMUM_MAX_ACTIVE = 4;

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
    readonly close: (options?: { readonly isParked?: boolean }) => Promise<void>;
    /** Close and delete the space's stored database. */
    readonly destroy: () => Promise<void>;
    /** Watch local deletion tables for an unplaced space, calling `onChange` until aborted. */
    readonly watchDeletion: (onChange: () => Promise<void>, signal: AbortSignal) => Promise<void>;
}

/** Alarm scheduler verbs used by SpacePool. */
export type SpacePoolAlarm = Pick<MachineAlarm, "sync" | "drop" | "retry" | "evicted">;

/** Lifecycle promises, touch timestamp, and settled entry of one active space. */
interface ActiveSpace<Entry extends SpaceEntry> {
    /** Settles once `open()` completes. */
    readonly opening: Promise<Entry>;
    /** Settles once `start()` completes. */
    readonly starting: Promise<Entry>;
    /** Last touch timestamp for idle eviction. */
    touchedAt: number;
    /** The started entry, set once `start()` resolves. */
    entry?: Entry;
    /** In-flight close or destroy promise once detaching begins. */
    closing?: Promise<void>;
    /** Active deletion watch while this space is open without a placement. */
    unplacedWatch?: AbortController | undefined;
}

/** Options for constructing a SpacePool. */
interface SpacePoolOptions<Entry extends SpaceEntry> {
    /** The hosting machine identifier. */
    readonly machineId: Identifier<"machine">;
    /** The machine's health gate. */
    readonly health: Health;
    /** List the spaces whose databases the machine stores. */
    readonly list: () => Promise<readonly Identifier<"space">[]>;
    /** Activation policy: eager (always-on) or on-demand (scale-to-zero). */
    readonly policy: ActivationPolicy;
    /** Open a space on demand, which the pool then starts. */
    readonly open: (space: Identifier<"space">) => Promise<Entry>;
    /** List spaces that remained open across an unclean exit, to re-open on startup. */
    readonly recover?: () => Promise<readonly Identifier<"space">[]>;
    /** Alarm scheduler coordinating background wakes, drops, retries, and evictions. */
    readonly alarm?: SpacePoolAlarm;
    /** Prune retained builds for spaces no longer stored on this machine. */
    readonly prune: (stored: readonly Identifier<"space">[]) => Promise<void>;
    /** Report stored spaces that have no placement and stay on disk. */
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
    /** Active, starting, or closing spaces by space identifier. */
    readonly #spaces = new Map<Identifier<"space">, ActiveSpace<Entry>>();
    /** Callbacks awaiting a space's activation, by space identifier. */
    readonly #waiters = new Map<Identifier<"space">, Set<() => void>>();
    /** Unplaced disk volumes reported once so sync does not re-wake them until placed. */
    readonly #reportedUnplaced = new Set<Identifier<"space">>();
    /** Placed space IDs from the last sync, checked by activate between sync passes. */
    #lastPlacedIds = new Set<Identifier<"space">>();
    /** Pool options. */
    readonly #options: SpacePoolOptions<Entry>;

    /** Create a space pool with the given activation policy. */
    constructor(options: SpacePoolOptions<Entry>) {
        this.#options = options;
        this.policy = options.policy;
    }

    /** Compute the active-space cap from host memory, reserving base overhead once. */
    static defaultMaxActive(totalMemoryBytes: number): number {
        const usable = Math.max(0, totalMemoryBytes - BASE_MEMORY_BYTES);

        return Math.max(MINIMUM_MAX_ACTIVE, Math.floor(usable / SPACE_MEMORY_BYTES));
    }

    /** List active spaces, awaiting any still starting. */
    async list(): Promise<Entry[]> {
        return await Promise.all(
            [...this.#spaces.values()]
                .filter((active) => active.closing === undefined)
                .map((active) => active.starting),
        );
    }

    /** Return entries of active or starting spaces. */
    entries(): readonly (readonly [Identifier<"space">, Promise<Entry>])[] {
        return [...this.#spaces]
            .filter(([, active]) => active.closing === undefined)
            .map(([id, active]) => [id, active.starting] as const);
    }

    /** Return an active space promise if already started. */
    get(space: Identifier<"space">): Promise<Entry> | undefined {
        const active = this.#spaces.get(space);

        return active === undefined || active.closing !== undefined ? undefined : active.starting;
    }

    /** Report whether this pool already reported a space as an unplaced stored volume. */
    isUnplaced(space: Identifier<"space">): boolean {
        return this.#reportedUnplaced.has(space);
    }

    /** Wait until a space is activated, returning immediately when already active or aborted. */
    waitActive(space: Identifier<"space">, signal?: AbortSignal): Promise<void> {
        const existing = this.#spaces.get(space);
        if (
            (existing !== undefined && existing.closing === undefined) ||
            signal?.aborted === true
        ) {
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
        const active = this.#spaces.get(space);

        return active !== undefined && active.closing === undefined ? active.opening : starting;
    }

    /** Activate a space on demand, deduplicating concurrent starts. */
    activate(
        space: Identifier<"space">,
        options?: { readonly isTouching?: boolean },
    ): Promise<Entry> {
        // reuse an active or starting space
        const now = this.#options.now();
        const existing = this.#spaces.get(space);
        if (existing !== undefined && existing.closing === undefined) {
            if (options?.isTouching !== false) {
                existing.touchedAt = now;
            }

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
        const closing = existing?.closing;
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
            touchedAt: now,
            starting: opening.then(async (entry) => {
                await entry.start().catch(refuse);
                if (this.#isCurrent(space, active)) {
                    active.entry = entry;
                }

                return entry;
            }),
        };
        active.starting
            .then(
                async (entry) => {
                    // reconcile once after every start so leaving entries are destroyed
                    if (this.#isCurrent(space, active)) {
                        await this.#reconcileEntry(space, active, entry, this.#lastPlacedIds);
                        await this.evictOverflow();
                    }
                },
                (error: unknown) => {
                    // forget the failed entry
                    this.#forget(space, active);

                    // report unplaced volumes once and stop retrying them
                    const isUnplaced =
                        error instanceof Error &&
                        MachineError.is(error.cause, "PLACEMENT_UNAVAILABLE");
                    if (
                        isUnplaced &&
                        !this.#lastPlacedIds.has(space) &&
                        !this.#reportedUnplaced.has(space)
                    ) {
                        this.#reportedUnplaced.add(space);
                        this.#options.unplaced([space]);
                        this.#options.alarm?.drop(space);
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

    /** Close an active space and open it again. */
    async reopen(space: Identifier<"space">): Promise<Entry> {
        const active = this.#spaces.get(space);
        if (active !== undefined && active.closing === undefined) {
            const entry = await active.starting;
            await this.#close(space, entry, active);
        }

        return await this.activate(space);
    }

    /** Sync active spaces against the machine's current placements. */
    async sync(rows: readonly SpacePlacement[], isFirstUp: boolean): Promise<void> {
        // reconcile already-started spaces first so leaving spaces stop before any disk listing
        const placedIds = new Set(rows.map((row) => row.space.id));
        this.#lastPlacedIds = placedIds;
        for (const id of placedIds) {
            this.#reportedUnplaced.delete(id);
        }
        const started = [...this.#spaces].flatMap(([id, active]) =>
            active.closing === undefined && active.entry !== undefined
                ? [[id, active, active.entry] as const]
                : [],
        );
        await Promise.all(
            started.map(([id, active, entry]) =>
                this.#reconcileEntry(id, active, entry, placedIds),
            ),
        );

        // list stored spaces on startup or under on-demand so unplaced volumes can leave
        const stored =
            isFirstUp || this.policy.kind === "on-demand" ? await this.#options.list() : [];
        if (isFirstUp) {
            await this.#options.prune(stored);
        }

        // eager policy activates every stored and placed space up front
        if (this.policy.kind === "eager") {
            const all = new Set([...stored, ...placedIds]);
            await Promise.all(
                [...all].map((space) =>
                    this.activate(space).catch((error: unknown) => {
                        if (Failure.of(error).retryAfter !== undefined) {
                            return;
                        }
                        this.#options.capture(error);
                    }),
                ),
            );
        }
        // on-demand policy schedules background wakes without blocking sync
        else {
            const wanted = new Set<Identifier<"space">>();
            if (isFirstUp) {
                const recovered = (await this.#options.recover?.()) ?? [];
                for (const id of recovered) {
                    if (placedIds.has(id)) {
                        wanted.add(id);
                    }
                }
            }
            for (const row of rows) {
                if (row.target?.id === this.#options.machineId || Placement.isStarting(row)) {
                    wanted.add(row.space.id);
                }
            }
            for (const id of stored) {
                if (
                    !placedIds.has(id) &&
                    !this.#spaces.has(id) &&
                    !this.#reportedUnplaced.has(id)
                ) {
                    wanted.add(id);
                }
            }
            this.#options.alarm?.sync(wanted);
        }
    }

    /** Close an active space unconditionally and detach it from the pool. */
    async close(space: Identifier<"space">): Promise<void> {
        // wait for any in-flight start, then close the entry if still current
        const active = this.#spaces.get(space);
        if (active === undefined || active.closing !== undefined) {
            return;
        }
        const entry = await active.starting.catch(() => undefined);
        if (entry === undefined || !this.#isCurrent(space, active)) {
            return;
        }
        await this.#close(space, entry, active);
    }

    /** Evict an idle space, returning true if it was closed. */
    async evict(space: Identifier<"space">, idleBefore?: number): Promise<boolean> {
        // skip spaces that are not active or still busy
        const active = this.#spaces.get(space);
        if (active === undefined || active.closing !== undefined) {
            return false;
        }
        const entry = await active.starting.catch(() => undefined);

        // check active identity, idle window, and busyness before closing
        if (
            entry === undefined ||
            !this.#isCurrent(space, active) ||
            (idleBefore !== undefined && active.touchedAt > idleBefore) ||
            (await entry.isIdle?.()) === false ||
            !this.#isCurrent(space, active) ||
            (idleBefore !== undefined && active.touchedAt > idleBefore)
        ) {
            return false;
        }

        // park open sockets on idle close
        await this.#close(space, entry, active, { isParked: true });
        this.#options.alarm?.evicted(space);

        return true;
    }

    /** Evict oldest idle spaces while active count exceeds the on-demand `maxActive` cap. */
    async evictOverflow(): Promise<number> {
        if (this.policy.kind !== "on-demand" || this.policy.maxActive === undefined) {
            return 0;
        }
        const excess = this.#spaces.size - this.policy.maxActive;
        if (excess <= 0) {
            return 0;
        }
        // sort active spaces oldest-touched first and evict idle candidates until within cap
        const candidates = [...this.#spaces.entries()]
            .filter(([, active]) => active.closing === undefined)
            .toSorted(([, left], [, right]) => left.touchedAt - right.touchedAt);
        let evicted = 0;
        for (const [space] of candidates) {
            if (this.#spaces.size <= this.policy.maxActive) {
                break;
            }
            if (await this.evict(space)) {
                evicted += 1;
            }
        }

        return evicted;
    }

    /** The time between two evictions of idle spaces, absent without an idle window. */
    get idleInterval(): number | undefined {
        const { policy } = this;
        const isIdling = policy.kind === "on-demand" && policy.idleMilliseconds !== undefined;

        return isIdling ? Math.max(1000, Math.floor(policy.idleMilliseconds / 2)) : undefined;
    }

    /** Evict the spaces idle for longer than the policy's idle window. */
    async evictIdle(now: number = this.#options.now()): Promise<number> {
        // skip eviction under eager policy or when no idle window is configured
        if (this.policy.kind !== "on-demand" || this.policy.idleMilliseconds === undefined) {
            return 0;
        }
        let evicted = 0;
        const idleBefore = now - this.policy.idleMilliseconds;
        for (const [space, active] of this.#spaces) {
            if (active.closing === undefined && active.touchedAt <= idleBefore) {
                if (await this.evict(space, idleBefore)) {
                    evicted += 1;
                }
            }
        }

        // forget the builds of the spaces that left
        if (evicted > 0) {
            await this.#options.prune(await this.#options.list());
        }

        return evicted;
    }

    /** Close every active space, closing each as soon as its own start settles. */
    async closeAll(): Promise<void> {
        // release any callers waiting on asleep spaces
        for (const waiters of this.#waiters.values()) {
            for (const wake of waiters) {
                wake();
            }
        }
        this.#waiters.clear();

        // close each space as soon as its own start settles, independent of hanging openings
        const closed = await Promise.allSettled(
            [...this.#spaces].map(async ([id, active]) => {
                // wait for an active close or for this space's own start, then close it
                if (active.closing !== undefined) {
                    await active.closing;

                    return;
                }
                const entry = await active.starting.catch(() => undefined);
                if (entry === undefined) {
                    return;
                }
                await this.#close(id, entry, active);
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

    /** Return whether `active` is still the current non-closing entry for `space`. */
    #isCurrent(space: Identifier<"space">, active: ActiveSpace<Entry>): boolean {
        return this.#spaces.get(space) === active && active.closing === undefined;
    }

    /** Close a space once and remove it from the pool. */
    #close(
        space: Identifier<"space">,
        entry: Entry,
        active: ActiveSpace<Entry>,
        options?: { readonly isParked?: boolean },
    ): Promise<void> {
        if (active.closing !== undefined) {
            return active.closing;
        }
        this.#stopUnplacedWatch(active);

        // mark closing before invoking close
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        active.closing = promise;
        entry
            .close(options)
            .finally(() => {
                this.#forget(space, active);
            })
            .then(resolve, reject);

        return promise;
    }

    /** Reconcile one started entry's role, destroying it if leaving. */
    async #reconcileEntry(
        id: Identifier<"space">,
        active: ActiveSpace<Entry>,
        entry: Entry,
        placedIds: ReadonlySet<Identifier<"space">>,
    ): Promise<void> {
        if (!this.#isCurrent(id, active)) {
            return;
        }
        let isDestroying = false;
        try {
            const role = await entry.restartIfRoleChanged();
            if (!this.#isCurrent(id, active)) {
                return;
            }
            this.#stopUnplacedWatch(active);
            if (role === "leaving") {
                isDestroying = true;
                const destroying = entry
                    .destroy()
                    .catch(async (error: unknown) => {
                        // close the entry, so that a retry opens the only instance
                        await entry.close().catch(this.#options.capture);
                        throw error;
                    })
                    .finally(() => {
                        this.#forget(id, active);
                    });
                active.closing = destroying;
                await destroying;
                this.#options.alarm?.drop(id);

                // restart immediately if it is already moving back here
                if (placedIds.has(id)) {
                    await this.activate(id);
                }
            }
        } catch (error) {
            // retry destroying with backoff if destroy failed
            if (isDestroying) {
                this.#options.alarm?.retry(id);
                this.#options.capture(error);

                return;
            }

            // ignore role reads interrupted by a concurrent close
            if (!this.#isCurrent(id, active)) {
                return;
            }

            // watch an unplaced open space so local deletion reconciles it again
            const isUnplaced =
                MachineError.is(error, "PLACEMENT_UNAVAILABLE") ||
                (error instanceof Error && MachineError.is(error.cause, "PLACEMENT_UNAVAILABLE"));
            if (isUnplaced) {
                this.#watchUnplaced(id, active, entry);
            } else {
                this.#options.capture(error);
            }
        }
    }

    /** Watch an unplaced open space for local deletion changes until reconciled or closed. */
    #watchUnplaced(id: Identifier<"space">, active: ActiveSpace<Entry>, entry: Entry): void {
        if (active.unplacedWatch !== undefined || !this.#isCurrent(id, active)) {
            return;
        }
        const controller = new AbortController();
        active.unplacedWatch = controller;
        void entry
            .watchDeletion(
                () => this.#reconcileEntry(id, active, entry, this.#lastPlacedIds),
                controller.signal,
            )
            .catch((error: unknown) => {
                if (!controller.signal.aborted && this.#isCurrent(id, active)) {
                    this.#options.capture(error);
                }
            })
            .finally(() => {
                if (active.unplacedWatch === controller) {
                    active.unplacedWatch = undefined;
                }
            });
    }

    /** Stop any active deletion watch on an entry. */
    #stopUnplacedWatch(active: ActiveSpace<Entry>): void {
        if (active.unplacedWatch !== undefined) {
            active.unplacedWatch.abort();
            active.unplacedWatch = undefined;
        }
    }

    /** Remove `active` from the map when it is still the registered entry for `space`. */
    #forget(space: Identifier<"space">, active: ActiveSpace<Entry>): void {
        this.#stopUnplacedWatch(active);
        if (this.#spaces.get(space) === active) {
            this.#spaces.delete(space);
        }
    }
}
