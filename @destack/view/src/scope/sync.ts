import { ObjectConnectionState } from "@destack/object";
import type { Refusal } from "@destack/sync";
import { Observable, type ObjectReplica } from "@destack/object/client";
import { useMount } from "../page/context.ts";
import { type Accessor, createMemo, onCleanup } from "../solid/reactive.ts";

/** Whether the view's changes reach their homes, followed live. */
export interface ViewSync {
    /** Whether the replicas answer: offline once any is, online once any answered. */
    readonly connection: Accessor<ObjectConnectionState>;
    /** How many changes made in the view wait for their homes. */
    readonly waiting: Accessor<number>;
    /** The changes made in the view that their homes refused, until dismissed. */
    readonly refusals: Accessor<readonly Refusal[]>;
    /** Remove a refused change once its person dismisses it. */
    readonly dismiss: (id: string) => Promise<void>;
}

/** Follow the view's replicas: their connection, and the changes waiting or refused. */
export function useSync(): ViewSync {
    // follow each connection and count of the view's replicas, in the browser only
    const mount = useMount();
    const follow = <Value, Combined>(
        read: (replica: ObjectReplica) => Observable<Value>,
        combine: (values: readonly Value[]) => Combined,
    ): Accessor<Combined> =>
        createMemo<Combined>(
            () => {
                // follow anew whenever the view opens or closes a replica
                const stopping = new AbortController();
                onCleanup(() => stopping.abort());
                const { signal: ending, clients } = mount();
                const signal = AbortSignal.any([stopping.signal, ending]);
                const observed = new Set([...clients().values()].map(read));

                return Observable.latest(
                    [...observed].map((each) => each.watch(signal)),
                    combine,
                );
            },
            { ssrSource: "client", loadingValue: combine([]) },
        );

    return {
        connection: follow(
            (replica) => replica.$connection,
            (states) => ObjectConnectionState.combine(states),
        ),
        waiting: follow(
            (replica) => replica.$waiting,
            (counts) => counts.reduce((total, count) => total + count, 0),
        ),
        refusals: follow(
            (replica) => replica.$refusals,
            (lists) => lists.flat(),
        ),
        dismiss: async (id) => {
            // dismiss the refusal at each replica listing it
            const listing = [...mount().clients().values()].filter((replica) =>
                replica.$refusals.value.some((refusal) => refusal.id === id),
            );
            await Promise.all(listing.map((replica) => replica.$dismiss(id)));
        },
    };
}
