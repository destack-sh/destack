import { Failure } from "@destack/error";
import { ObjectError } from "@destack/object/error";
import { MachineError } from "../error/index.ts";
import type { Health } from "@destack/object/server";
import type { Identifier } from "@destack/schema";

/** Minimal placement fields a partition host reads during sync. */
export interface HostedPlacement {
    /** The placed space. */
    readonly space: { readonly id: Identifier<"space"> };
    /** The target machine while the space moves, null or absent when steady. */
    readonly target?: { readonly id: Identifier<"machine"> } | null;
}

/** How a SpaceHost activates and retains partitions. */
export type ActivationPolicy =
    | { readonly kind: "eager" }
    | { readonly kind: "on-demand"; readonly idleMilliseconds: number };

/** Default idle window before an on-demand partition is evicted. */
export const DEFAULT_IDLE_MILLISECONDS = 300_000;

/** Minimal lifecycle contract of an active hosted space partition. */
export interface HostedPartition {
    /** The space identifier. */
    readonly id: Identifier<"space">;
    /** Start the opened partition once. */
    readonly start: () => Promise<void>;
    /** Restart if the space's role in the directory changed, returning the current role. */
    readonly restartIfRoleChanged: () => Promise<"primary" | "standby" | "leaving">;
    /** Report whether this partition can be evicted without dropping active work. */
    readonly isIdle?: () => boolean;
    /** Close the partition and release its resources. */
    readonly close: () => Promise<void>;
    /** Close and delete the partition's stored volume. */
    readonly destroy: () => Promise<void>;
}

/** Options for constructing a SpaceHost. */
export interface SpaceHostOptions<Partition extends HostedPartition> {
    /** The hosting machine identifier. */
    readonly machineId: Identifier<"machine">;
    /** The machine's health gate. */
    readonly health: Health;
    /** List the spaces whose databases the machine keeps. */
    readonly list: () => Promise<readonly Identifier<"space">[]>;
    /** Activation policy: eager (always-on) or on-demand (scale-to-zero). */
    readonly policy: ActivationPolicy;
    /** Open a partition on demand, which the host then starts. */
    readonly open: (space: Identifier<"space">) => Promise<Partition>;
    /** Prune retained builds for spaces no longer stored on this machine. */
    readonly prune: (stored: readonly Identifier<"space">[]) => Promise<void>;
    /** Report the stored spaces that have no placement and stay. */
    readonly unplaced: (spaces: readonly Identifier<"space">[]) => void;
    /** Report background lifecycle errors. */
    readonly capture: (error: unknown) => void;
    /** Read current epoch milliseconds. */
    readonly now: () => number;
}

/** Manages active space partitions on a machine with composable activation. */
export class SpaceHost<Partition extends HostedPartition> {
    /** The activation policy. */
    readonly policy: ActivationPolicy;
    /** Active or starting partitions by space identifier. */
    readonly #active = new Map<Identifier<"space">, Promise<Partition>>();
    /** Open partitions and those opening, before they start, by space identifier. */
    readonly #opened = new Map<Identifier<"space">, Promise<Partition>>();
    /** Partitions that close, by space identifier. */
    readonly #closing = new Map<Identifier<"space">, Promise<void>>();
    /** Last touch timestamp per active space for idle eviction. */
    readonly #touched = new Map<Identifier<"space">, number>();
    /** Callbacks awaiting a space's activation, by space identifier. */
    readonly #waiters = new Map<Identifier<"space">, Set<() => void>>();
    /** Host options. */
    readonly #options: SpaceHostOptions<Partition>;

    /** Create a partition host with the given activation policy. */
    constructor(options: SpaceHostOptions<Partition>) {
        this.#options = options;
        this.policy = options.policy;
    }

    /** List active partitions, awaiting any still starting. */
    async list(): Promise<Partition[]> {
        return await Promise.all(this.#active.values());
    }

    /** Return entries of active or starting partitions. */
    entries(): readonly (readonly [Identifier<"space">, Promise<Partition>])[] {
        return [...this.#active];
    }

    /** Return an active partition promise if already started. */
    get(space: Identifier<"space">): Promise<Partition> | undefined {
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

    /** Open a space partition on demand and start it, answering before it started. */
    open(space: Identifier<"space">): Promise<Partition> {
        const starting = this.activate(space);

        return this.#opened.get(space) ?? starting;
    }

    /** Activate a space partition on demand, deduplicating concurrent starts. */
    activate(space: Identifier<"space">): Promise<Partition> {
        // touch and reuse an active or starting partition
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

        // open and start once, mapping unexpected failures to SERVER_UNAVAILABLE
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
        const opening = this.#options.open(space).catch(refuse);
        const starting = opening.then(async (partition) => {
            await partition.start().catch(refuse);

            return partition;
        });
        this.#opened.set(space, opening);
        starting.catch(() => {
            this.#active.delete(space);
            this.#opened.delete(space);
            this.#touched.delete(space);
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

    /** Close a partition once, and forget it once it closed. */
    #close(space: Identifier<"space">, partition: Partition): Promise<void> {
        // join a close under way
        const known = this.#closing.get(space);
        if (known !== undefined) {
            return known;
        }

        // answer calls with the closing partition until its database is free
        const closing = partition.close().finally(() => {
            // forget it
            this.#active.delete(space);
            this.#opened.delete(space);
            this.#touched.delete(space);
            this.#closing.delete(space);
        });
        this.#closing.set(space, closing);

        return closing;
    }

    /** Close an active partition and open it again. */
    async reopen(space: Identifier<"space">): Promise<Partition> {
        const partition = await this.#active.get(space);
        if (partition !== undefined) {
            await this.#close(space, partition);
        }

        return await this.activate(space);
    }

    /** Sync hosted partitions against the machine's current placements. */
    async sync(rows: readonly HostedPlacement[], isFirstUp: boolean): Promise<void> {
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
        // on-demand policy only activates spaces moving here and removes stale volumes
        else {
            const incoming = rows.filter((row) => row.target?.id === this.#options.machineId);
            await Promise.all(
                incoming.map((row) =>
                    this.activate(row.space.id).catch((error: unknown) =>
                        this.#options.capture(error),
                    ),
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

        // reconcile role changes on already-active partitions, ignoring failed starts handled by their callers
        const active = [...this.#active];
        await Promise.all(
            active.map(async ([id, starting]) => {
                const partition = await starting.catch(() => undefined);
                if (partition === undefined) {
                    return;
                }
                try {
                    const role = await partition.restartIfRoleChanged();
                    if (role === "leaving") {
                        try {
                            await partition.destroy();
                        } finally {
                            this.#active.delete(id);
                            this.#opened.delete(id);
                            this.#touched.delete(id);
                        }

                        // restart immediately if it is already moving back here
                        if (placedIds.has(id)) {
                            await this.activate(id);
                        }
                    }
                } catch (error) {
                    // leave a space without a placement to its callers
                    if (!MachineError.is(error, "SPACE_UNAVAILABLE")) {
                        this.#options.capture(error);
                    }
                }
            }),
        );
    }

    /** Evict an idle partition, returning true if it was closed. */
    async evict(space: Identifier<"space">): Promise<boolean> {
        // skip spaces that are not active or still busy
        const starting = this.#active.get(space);
        if (starting === undefined) {
            return false;
        }
        const partition = await starting.catch(() => undefined);
        if (partition === undefined || partition.isIdle?.() === false) {
            return false;
        }

        // close the idle partition
        await this.#close(space, partition);

        return true;
    }

    /** Evict all idle partitions past the policy's idle window. */
    async sweepIdle(now: number = this.#options.now()): Promise<number> {
        // skip eviction under eager policy
        if (this.policy.kind !== "on-demand") {
            return 0;
        }

        // evict every partition past the idle window
        let evicted = 0;
        for (const [space, lastUsed] of this.#touched) {
            if (now - lastUsed >= this.policy.idleMilliseconds) {
                if (await this.evict(space)) {
                    evicted += 1;
                }
            }
        }

        return evicted;
    }

    /** Close every active partition, refusing with any that failed to close. */
    async closeAll(): Promise<void> {
        // release any callers waiting on asleep spaces
        for (const waiters of this.#waiters.values()) {
            for (const wake of waiters) {
                wake();
            }
        }
        this.#waiters.clear();

        // await every starting partition even if one failed
        const started = await Promise.allSettled(
            [...this.#active].map(async ([id, partition]) => ({ id, partition: await partition })),
        );

        // close each started partition and remove it from the active table
        const closed = await Promise.allSettled(
            started.flatMap((result) =>
                result.status === "fulfilled"
                    ? [this.#close(result.value.id, result.value.partition)]
                    : [],
            ),
        );

        // surface every close failure
        const failures = closed.flatMap((result): unknown[] =>
            result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length > 0) {
            throw new AggregateError(failures, "some spaces did not close");
        }
    }
}
