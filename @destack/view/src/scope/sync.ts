import { ObjectConnectionState, type ObjectRefusal, type ObjectSync } from "@destack/object";
import { canonicalize } from "@destack/schema";
import { Observable } from "@destack/object/client";
import { useEnvironment, useMount } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { useFrames } from "../frame/frame.ts";
import type { FrameRefusal, FrameSync } from "../frame/method.ts";
import { createEffect } from "../solid/effect.ts";
import { type Accessor, createMemo, onCleanup } from "../solid/reactive.ts";

/** The key of the refused change a person allows, in the tab's session storage. */
const ALLOWED = "destack.sync.allowed";

/** The sync of the view's replicas and frames. */
export interface ViewSync {
    /** The sync of the view's replicas and frames, combined. */
    readonly sync: Accessor<FrameSync>;
    /** Remove a refused or a failing change once its person dismisses it, where it was made. */
    readonly dismiss: (id: string) => Promise<void>;
    /** Push a failing change again at once, or a refused one as a new change, where it was made. */
    readonly retry: (id: string) => Promise<void>;
    /** Ask the person for what a refused change lacks, and send it once they return. */
    readonly allow: (id: string) => Promise<void>;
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

            return {
                connection: ObjectConnectionState.combine(all.map((each) => each.connection)),
                push: { waiting: [...waiting], refusals: [...refusals.values()], failing },
            };
        },
        { equals: (one, other) => canonicalize(one) === canonicalize(other), name: "view sync" },
    );

    // send the change the person allowed on the page they return from, once
    const { storage } = useEnvironment();
    createEffect(
        () => replicas().flatMap((each) => each.push.refusals.map(({ id }) => id)),
        (refused) => {
            const allowed = storage.session.getItem(ALLOWED);
            if (allowed !== null && refused.includes(allowed)) {
                storage.session.removeItem(ALLOWED);
                const replica = [...mount().clients().values()].find((each) =>
                    isListed(each.$sync.value, allowed),
                );
                replica?.$retry(allowed).catch(reportError);
            }
        },
    );

    // find where a change was made, once each: the replicas and the frames listing it
    const listing = (id: string) => ({
        replicas: [...mount().clients().values()].filter((replica) =>
            isListed(replica.$sync.value, id),
        ),
        frames: frames()
            .frames()
            .filter((frame) => isListed(frame.sync(), id)),
    });

    return {
        sync,
        dismiss: async (id) => {
            const { replicas: owning, frames: framed } = listing(id);
            await Promise.all([
                ...owning.map((replica) => replica.$dismiss(id)),
                ...framed.map((frame) => frame.dismiss(id)),
            ]);
        },
        retry: async (id) => {
            // retry it at one of them, as the replicas and frames of an app share its device's changes
            const { replicas: owning, frames: framed } = listing(id);
            const [replica] = owning;
            const [frame] = framed;
            await (replica === undefined ? frame?.retryChange(id) : replica.$retry(id));
        },
        allow: async (id) => {
            // ask in the frame that made it
            const { replicas: owning, frames: framed } = listing(id);
            const [replica] = owning;
            const [frame] = framed;
            const change = replica?.$sync.value.push.refusals.find((each) => each.id === id);
            if (change === undefined) {
                await frame?.allowChange(id);
            }
            // remember the change past the page the person answers on
            else {
                storage.session.setItem(ALLOWED, id);
                if (!mount().consent(change.error)) {
                    storage.session.removeItem(ALLOWED);
                }
            }
        },
    };
}

/** Report whether a sync lists a change as refused or failing. */
function isListed({ push }: ObjectSync | FrameSync, id: string): boolean {
    return push.failing?.id === id || push.refusals.some((refusal) => refusal.id === id);
}
