import { ObjectConnectionState, type ObjectRefusal, type ObjectSync } from "@destack/object";
import { canonicalize } from "@destack/schema";
import { Observable, type ObjectReplica } from "@destack/object/client";
import type { Failure } from "@destack/error";
import { useContext } from "solid-js";
import { QueryRetryContext, useEnvironment, useMount } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { useFrames } from "../frame/frame.ts";
import type { FrameRefusal, FrameSync } from "../frame/method.ts";
import { createEffect } from "../solid/effect.ts";
import { type Accessor, createMemo, onCleanup } from "../solid/reactive.ts";

/** The key of the change to retry once the person returns, in the tab's session storage. */
export const RETRY = "destack.sync.retry";

/** The sync of the view's replicas and frames. */
export interface SyncState {
    /** The sync of the view's replicas and frames, combined. */
    readonly sync: Accessor<FrameSync>;
    /** Remove a refused or a failing change once its person dismisses it, where it was made. */
    readonly dismiss: (id: string) => Promise<void>;
    /** Push a failing or refused change again where it was made, asking first for what it lacks. */
    readonly retry: (id: string) => Promise<void>;
}

/** Follow the sync of the view's replicas and frames. */
export function useSync(): SyncState {
    // follow the sync of each of the view's replicas, in the browser only
    const mount = useMount();
    const frames = useFrames();
    const locale = useLocale();
    const retry = useContext(QueryRetryContext);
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
            const framed = frames()
                .frames()
                .map((frame) => frame.sync());
            const all = [
                ...replicas().map((each) => ({
                    ...each,
                    push: {
                        ...each.push,
                        refusals: each.push.refusals.map(title),
                        failing: each.push.failing === null ? null : title(each.push.failing),
                    },
                })),
                ...framed,
            ];

            // take each outbox and change once, as the frames of one app share its device's
            const waiting = Object.fromEntries(
                all.flatMap((each) => Object.entries(each.push.waiting)),
            );
            const refusals = new Map(
                all.flatMap((each) => each.push.refusals).map((refusal) => [refusal.id, refusal]),
            );
            const failing =
                all.map((each) => each.push.failing).find((each) => each !== null) ?? null;

            // take the first failure behind rows of the view or a frame
            const pulls = [
                retry?.fault.failing() ?? null,
                ...framed.map(({ pull }) => pull.failing),
            ];

            return {
                pull: { failing: pulls.find((each) => each !== null) ?? null },
                connection: ObjectConnectionState.combine(all.map((each) => each.connection)),
                push: { waiting, refusals: [...refusals.values()], failing },
            };
        },
        { equals: (one, other) => canonicalize(one) === canonicalize(other), name: "view sync" },
    );

    // retry the change that waited for the person on the page they return to, once
    const { storage } = useEnvironment();
    createEffect(
        () => replicas().flatMap((each) => each.push.refusals.map(({ id }) => id)),
        (refused) => {
            const waiting = storage.session.getItem(RETRY);
            if (waiting !== null && refused.includes(waiting)) {
                storage.session.removeItem(RETRY);
                const replica = [...mount().clients().values()].find((each) =>
                    isListed(each.$sync.value, waiting),
                );
                replica?.$retry(waiting).catch(reportError);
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
            if (replica === undefined) {
                await frame?.retryChange(id);

                return;
            }

            // leave the page where the person lifts its refusal, else retry it at once
            const refusal = replica.$sync.value.push.refusals.find((each) => each.id === id);
            if (refusal === undefined || !mount().consent(refusal.error, id)) {
                await replica.$retry(id);
            }
        },
    };
}

/** Find the last change that homes refused for a reason, absent for a refused read. */
export function refusedChange(
    clients: ReadonlyMap<string, ObjectReplica>,
    refusal: Failure,
): string | undefined {
    const { reason, data = null } = refusal;
    const key = canonicalize([reason, data]);

    return [...clients.values()]
        .flatMap((replica) => replica.$sync.value.push.refusals)
        .findLast(({ error }) => canonicalize([error.reason, error.data ?? null]) === key)?.id;
}

/** Report whether a sync lists a change as refused or failing. */
function isListed({ push }: ObjectSync | FrameSync, id: string): boolean {
    return push.failing?.id === id || push.refusals.some((refusal) => refusal.id === id);
}
