import { ObjectConnectionState } from "@destack/object";
import { Observable, type ObjectReplica } from "@destack/object/client";
import { useMount } from "../page/context.ts";
import { type Accessor, createMemo, onCleanup } from "../solid/reactive.ts";

/** Whether the view's changes reach their homes, followed live. */
export interface ViewSync {
    /** Whether the replicas answer: offline once any is, online once any answered. */
    readonly connection: Accessor<ObjectConnectionState>;
    /** How many changes made in the view wait for their homes. */
    readonly waiting: Accessor<number>;
}

/** Follow the connection of the view's replicas and the changes waiting for their homes. */
export function useSync(): ViewSync {
    // follow each distinct connection and count of the replicas the view opened, in the browser alone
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
    };
}
