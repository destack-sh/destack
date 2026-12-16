import { ObjectConnectionState, type ObjectSync } from "@destack/object";
import { ObjectTypeReference, type Refusal } from "@destack/sync";
import { canonicalize, present } from "@destack/schema";
import { Observable } from "@destack/object/client";
import { useMount } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { useFrames } from "../frame/frame.ts";
import type { FrameRefusal, FrameSync } from "../frame/method.ts";
import { type Accessor, createMemo, onCleanup } from "../solid/reactive.ts";

/** The sync of the view's replicas and frames. */
export interface ViewSync {
    /** The sync of the view's replicas and frames, combined. */
    readonly sync: Accessor<FrameSync>;
    /** Remove a refused change once its person dismisses it, where it was made. */
    readonly dismiss: (id: string) => Promise<void>;
}

/** Follow the sync of the view's replicas and frames. */
export function useSync(): ViewSync {
    // follow the sync of each of the view's replicas, in the browser only
    const mount = useMount();
    const frames = useFrames();
    const locale = useLocale();
    const replicas = createMemo<readonly ObjectSync[]>(() => {
        // follow anew whenever the view opens or closes a replica
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());
        const { signal: ending, clients } = mount();
        const signal = AbortSignal.any([stopping.signal, ending]);
        const observed = new Set([...clients().values()].map((replica) => replica.$sync));

        return Observable.latest(
            [...observed].map((each) => each.watch(signal)),
            (each) => each,
        );
    });

    // title the view's own refusals by their method's failure, beside each frame's titled ones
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

        return {
            ...refusal,
            title: locale().render(type.message(call.method, "failure", type.amount(1))),
        };
    };

    // combine the replicas' syncs with each frame's, changing only as the sync does
    const sync = createMemo(
        (): FrameSync => {
            // read the replicas' syncs, their refusals titled, and each frame's
            const all: readonly FrameSync[] = [
                ...replicas().map((each) => ({
                    ...each,
                    push: { ...each.push, refusals: each.push.refusals.map(title) },
                })),
                ...frames()
                    .frames()
                    .map((frame) => frame.sync()),
            ];

            // take each change once, as the frames of one app share its device's changes
            const waiting = new Set(all.flatMap((each) => each.push.waiting));
            const refusals = new Map(
                all.flatMap((each) => each.push.refusals).map((refusal) => [refusal.id, refusal]),
            );
            const isPending = all.some((each) => each.pull.isPending);

            return {
                connection: ObjectConnectionState.combine(all.map((each) => each.connection)),
                push: { waiting: [...waiting], refusals: [...refusals.values()] },
                pull: { isPending },
            };
        },
        { equals: (one, other) => canonicalize(one) === canonicalize(other), name: "view sync" },
    );

    return {
        sync,
        dismiss: async (id) => {
            // dismiss the refusal at each replica listing it
            const listing = [...mount().clients().values()].filter((replica) =>
                replica.$sync.value.push.refusals.some((refusal) => refusal.id === id),
            );
            await Promise.all(listing.map((replica) => replica.$dismiss(id)));

            // dismiss it at each frame listing it
            const framed = frames()
                .frames()
                .filter((frame) => frame.sync().push.refusals.some((refusal) => refusal.id === id));
            await Promise.all(framed.map((frame) => frame.dismiss(id)));
        },
    };
}
