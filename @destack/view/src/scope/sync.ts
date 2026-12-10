import { ObjectConnectionState } from "@destack/object";
import { ObjectTypeReference, type Refusal } from "@destack/sync";
import { present } from "@destack/schema";
import { Observable, type ObjectReplica } from "@destack/object/client";
import { useMount } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { useFrames } from "../frame/frame.ts";
import type { FrameRefusal } from "../frame/method.ts";
import { type Accessor, createMemo, onCleanup } from "../solid/reactive.ts";

/** Whether the view's changes reach their homes, its frames' with its own, followed live. */
export interface ViewSync {
    /** Whether the replicas answer: offline once any is, online once any answered. */
    readonly connection: Accessor<ObjectConnectionState>;
    /** How many changes made in the view wait for their homes. */
    readonly waiting: Accessor<number>;
    /** The changes made in the view that their homes refused, titled, until dismissed. */
    readonly refusals: Accessor<readonly FrameRefusal[]>;
    /** Remove a refused change once its person dismisses it, where it was made. */
    readonly dismiss: (id: string) => Promise<void>;
}

/** Follow the sync of the view's replicas and frames: connection, waiting and refused changes. */
export function useSync(): ViewSync {
    // follow each connection and count of the view's replicas, in the browser only
    const mount = useMount();
    const frames = useFrames();
    const locale = useLocale();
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
    const connections = follow(
        (replica) => replica.$connection,
        (states) => states,
    );
    const counts = follow(
        (replica) => replica.$waiting,
        (each) => each,
    );
    const lists = follow(
        (replica) => replica.$refusals,
        (each) => each.flat(),
    );

    // title the view's own refusals by their call's method, beside each frame's titled ones
    const title = (refusal: Refusal): FrameRefusal => {
        // read the change's leading call, as a grouped change makes several
        const call = present(refusal.calls[0], `the leading call of refusal '${refusal.id}'`);

        // find its type among the replicas' types
        const key = ObjectTypeReference.key(call.type);
        const types = [...mount().clients().values()].flatMap((replica) => replica.$objects.value);
        const type = present(
            types.find((each) => ObjectTypeReference.key(each.typeReference) === key),
            `the type ${key}`,
        );

        return { ...refusal, title: locale.render(type.methodTitle(call.method)) };
    };

    return {
        connection: () =>
            ObjectConnectionState.combine([
                ...connections(),
                ...frames()
                    .frames()
                    .map((frame) => frame.sync().connection),
            ]),
        waiting: () =>
            [
                ...counts(),
                ...frames()
                    .frames()
                    .map((frame) => frame.sync().waiting),
            ].reduce((total, count) => total + count, 0),
        refusals: () => [
            ...lists().map(title),
            ...frames()
                .frames()
                .flatMap((frame) => frame.sync().refusals),
        ],
        dismiss: async (id) => {
            // dismiss the refusal at each replica listing it
            const listing = [...mount().clients().values()].filter((replica) =>
                replica.$refusals.value.some((refusal) => refusal.id === id),
            );
            await Promise.all(listing.map((replica) => replica.$dismiss(id)));

            // dismiss it at each frame listing it
            const framed = frames()
                .frames()
                .filter((frame) => frame.sync().refusals.some((refusal) => refusal.id === id));
            await Promise.all(framed.map((frame) => frame.dismiss(id)));
        },
    };
}
