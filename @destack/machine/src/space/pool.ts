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
    readonly #active = new Map<Identifier<"space">, Promise<Entry>>();
    /** Open spaces and those opening, before they start, by space identifier. */
    readonly #opened = new Map<Identifier<"space">, Promise<Entry>>();
    /** Spaces currently closing, by space identifier. */
    readonly #closing = new Map<Identifier<"space">, Promise<void>>();
    /** Last touch timestamp per active space for idle eviction. */
    readonly #touched = new Map<Identifier<"space">, number>();
    /** Callbacks awaiting a space's activation, by space identifier. */
    readonly #waiters = new Map<Identifier<"space">, Set<() => void>>();
    /** Pool options. */
    readonly #options: SpacePoolOptions<Entry>;

    /** Create a space pool with the given activation policy. */
    constructor(options: SpacePoolOptions<Entry>) {
        this.#options = options;
        this.policy = options.policy;
    }

    /** List active spaces, awaiting any still starting. */
    async list(): Promise<Entry[]> {
        return await Promise.all(this.#active.values());
    }

    /** Return entries of active or starting spaces. */
    entries(): readonly (readonly [Identifier<"space">, Promise<Entry>])[] {
        return [...this.#active];
    }

    /** Return an active space promise if already started. */
    get(space: Identifier<"space">): Promise<Entry> | undefined {
        return this.#active.get(space);
    }

    /** Wait until a space is activated, returning immediately when already active or aborted. */
    waitActive(space: Identifier<"space">, signal?: AbortSignal): Promise<void> {
        if (this.#active.has(space) || signal?.aborted === true) {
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

        return this.#opened.get(space) ?? starting;
    }

    /** Activate a space on demand, deduplicating concurrent starts. */
    activate(space: Identifier<"space">): Promise<Entry> {
        // touch and reuse an active or starting space
        this.#touched.set(space, this.#options.now());
        const existing = this.#active.get(space);
        if (existing !== undefined) {
            return existing;
        }

        // refuse activation while the machine is not serving
        const refused = this.#options.health.refusal();
        if (refused !== undefined) {
            return Promise.reject(refused);
        }

        // open and start once after any in-flight close settles, mapping failures to SERVER_UNAVAILABLE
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
            .then(() => this.#options.open(space))
            .catch(refuse);
        const starting = opening.then(async (entry) => {
            await entry.start().catch(refuse);

            return entry;
        });
        this.#opened.set(space, opening);
        starting.catch(() => {
            if (this.#active.get(space) === starting) {
                this.#forget(space);
            }
        });
        this.#active.set(space, starting);
        const waiters = this.#waiters.get(space);
        if (waiters !== undefined) {
            this.#waiters.delete(space);
            for (const wake of waiters) {
                wake();
            }
        }

        return starting;
    }

    /** Close a space once, forgetting only the closed entry when done. */
    #close(space: Identifier<"space">, entry: Entry, expected: Promise<Entry>): Promise<void> {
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
        const active = this.#active.get(space);
        if (active !== undefined) {
            const entry = await active;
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
        if (this.policy.kind === "eager") {
            const all = new Set([...stored, ...placedIds]);
            await Promise.all(
                [...all].map((space) =>
                    this.activate(space).catch((error: unknown) => this.#options.capture(error)),
                ),
            );
        }
        // on-demand policy activates incoming transfers, crash-recovered spaces and stale volumes
        else {
            const recovered = isFirstUp ? ((await this.#options.recover?.()) ?? []) : [];
            const incoming = rows.filter((row) => row.target?.id === this.#options.machineId);
            const wake = new Set([
                ...incoming.map((row) => row.space.id),
                ...recovered.filter((id) => placedIds.has(id)),
            ]);
            await Promise.all(
                [...wake].map((space) =>
                    this.activate(space).catch((error: unknown) => this.#options.capture(error)),
                ),
            );

            // open the stored spaces without a placement here, which leave when they moved or were deleted
            const unplaced: Identifier<"space">[] = [];
            for (const id of stored) {
                if (!placedIds.has(id) && !this.#active.has(id)) {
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

        // reconcile role changes on already-active spaces, ignoring failed starts handled by their callers
        const active = [...this.#active];
        await Promise.all(
            active.map(async ([id, starting]) => {
                const entry = await starting.catch(() => undefined);
                if (entry === undefined) {
                    return;
                }
                try {
                    const role = await entry.restartIfRoleChanged();
                    if (role === "leaving") {
                        this.#forget(id);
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
                        (error instanceof Error &&
                            MachineError.is(error.cause, "SPACE_UNAVAILABLE"));
                    if (!isUnplaced) {
                        this.#options.capture(error);
                    }
                }
            }),
        );
    }

    /** Evict an idle space, returning true if it was closed. */
    async evict(space: Identifier<"space">, idleBefore?: number): Promise<boolean> {
        // skip spaces that are not active or still busy
        const starting = this.#active.get(space);
        if (starting === undefined) {
            return false;
        }
        const entry = await starting.catch(() => undefined);

        // check active identity, idle window and busyness before detaching
        if (
            entry === undefined ||
            this.#active.get(space) !== starting ||
            (idleBefore !== undefined && (this.#touched.get(space) ?? Infinity) > idleBefore) ||
            (await entry.isIdle?.()) === false ||
            this.#active.get(space) !== starting ||
            (idleBefore !== undefined && (this.#touched.get(space) ?? Infinity) > idleBefore)
        ) {
            return false;
        }

        // detach before closing so calls arriving during archive upload wait and reopen
        this.#forget(space, starting);
        await this.#close(space, entry, starting);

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
            [...this.#active].map(async ([id, starting]) => ({
                id,
                starting,
                entry: await starting,
            })),
        );

        // close each started space and remove it from the active table
        const closed = await Promise.allSettled(
            started.flatMap((result) => {
                if (result.status !== "fulfilled") {
                    return [];
                }
                this.#forget(result.value.id, result.value.starting);

                return [this.#close(result.value.id, result.value.entry, result.value.starting)];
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

    /** Detach a space from active, opening and touched maps when it still holds expected. */
    #forget(space: Identifier<"space">, expected?: Promise<Entry>): void {
        if (expected !== undefined && this.#active.get(space) !== expected) {
            return;
        }
        this.#active.delete(space);
        this.#opened.delete(space);
        this.#touched.delete(space);
    }
}
