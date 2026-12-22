import { ObjectConnectionState, type ObjectRefusal, type ObjectSync } from "@destack/object";
import { canonicalize } from "@destack/schema";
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
    /** Remove a refused or a failing change once its person dismisses it, where it was made. */
    readonly dismiss: (id: string) => Promise<void>;
    /** Push the failing changes again at once, where they were made. */
    readonly retry: () => Promise<void>;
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

    // render each refusal's title in the person's language
    const title = (refusal: ObjectRefusal): FrameRefusal => ({
        ...refusal,
        title: locale().render(refusal.title),
    });

    // combine the replicas' syncs with each frame's, changing only as the sync does
    const sync = createMemo(
        (): FrameSync => {
            // read the replicas' syncs, their refusals titled, and each frame's
            const all: readonly FrameSync[] = [
                ...replicas().map((each) => ({
                    ...each,
                    push: {
                        ...each.push,
                        refusals: each.push.refusals.map(title),
                        failing: each.push.failing === null ? null : title(each.push.failing),
                    },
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
            const failing =
                all.map((each) => each.push.failing).find((each) => each !== null) ?? null;
            const isPending = all.some((each) => each.pull.isPending);

            return {
                connection: ObjectConnectionState.combine(all.map((each) => each.connection)),
                push: { waiting: [...waiting], refusals: [...refusals.values()], failing },
                pull: { isPending },
            };
        },
        { equals: (one, other) => canonicalize(one) === canonicalize(other), name: "view sync" },
    );

    return {
        sync,
        dismiss: async (id) => {
            // dismiss the change at each replica listing it
            const listing = [...mount().clients().values()].filter((replica) =>
                isListed(replica.$sync.value, id),
            );
            await Promise.all(listing.map((replica) => replica.$dismiss(id)));

            // dismiss it at each frame listing it
            const framed = frames()
                .frames()
                .filter((frame) => isListed(frame.sync(), id));
            await Promise.all(framed.map((frame) => frame.dismiss(id)));
        },
        retry: async () => {
            // retry at each replica and frame with a failing change
            const listing = [...mount().clients().values()].filter(
                (replica) => replica.$sync.value.push.failing !== null,
            );
            const framed = frames()
                .frames()
                .filter((frame) => frame.sync().push.failing !== null);
            await Promise.all([
                ...listing.map((replica) => replica.$retry()),
                ...framed.map((frame) => frame.retryChanges()),
            ]);
        },
    };
}

/** Report whether a sync lists a change as refused or failing. */
function isListed({ push }: ObjectSync | FrameSync, id: string): boolean {
    return push.failing?.id === id || push.refusals.some((refusal) => refusal.id === id);
}
