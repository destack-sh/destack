import { cover, ObjectConnectionState, type ObjectType, revision } from "@destack/object";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { useEnvironment, useMount, useTelemetry } from "../page/context.ts";
import { usePageVisibility } from "../primitives/page-visibility.ts";
import { debounce } from "../primitives/scheduled.ts";
import { useClient, useQuery } from "../scope/query.ts";
import { createComponent, type JSX, lazy } from "../solid/component.ts";
import { createContext, useContext } from "../solid/context.ts";
import { Errored } from "../solid/errored.ts";
import { For } from "../solid/flow.ts";
import { Loading } from "../solid/loading.ts";
import {
    type Accessor,
    createEffect,
    createStream,
    createSignal,
    onCleanup,
    onSettled,
    type Setter,
    untrack,
} from "../solid/reactive.ts";

/** How long edits pause before a cover draws anew, so a burst of edits draws once. */
export const COVER_PAUSE = 2000;

/** An object whose cover a view draws. */
export interface CoverObject {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object. */
    readonly reference: ObjectReference;
}

/** The objects whose covers a view stores, one after another. */
export class CoverQueue {
    /** The objects, the next first. */
    readonly #objects: Accessor<readonly CoverObject[]>;
    /** Replace the objects. */
    readonly #setObjects: Setter<readonly CoverObject[]>;

    /** Start without objects. */
    constructor() {
        const [objects, setObjects] = createSignal<readonly CoverObject[]>([], {
            ownedWrite: true,
        });
        this.#objects = objects;
        this.#setObjects = setObjects;
    }

    /** The object whose cover draws, in a list for its render, empty for none. */
    get next(): readonly CoverObject[] {
        return this.#objects().slice(0, 1);
    }

    /** Add an object to the end, unless it waits already. */
    add(object: CoverObject): void {
        this.#setObjects((objects) =>
            objects.some(({ reference }) => isSame(reference, object.reference))
                ? objects
                : [...objects, object],
        );
    }

    /** Remove an object. */
    remove(object: CoverObject): void {
        this.#setObjects((objects) => objects.filter((each) => each !== object));
    }
}

/** The queue of the mounted view, null for one that draws no covers. */
export const CoverQueueContext = createContext<CoverQueue | null>(null);

/** The capture, loaded as the first cover draws. */
const CoverCapture = lazy(() => import("./capture.tsx"));

/** Render a view with the covers it stores, each drawn out of sight. */
export function CoverRoot(properties: {
    /** The view's components. */
    readonly children: JSX.Element;
}): JSX.Element {
    // queue the covers the view stores
    const queue = new CoverQueue();
    const telemetry = useTelemetry();

    // record a cover's failure and go on with the next
    const captured = (object: CoverObject) =>
        createComponent(Errored, {
            fallback: (thrown) => {
                onSettled(() => {
                    telemetry.captureException(thrown());
                    queue.remove(object);
                });

                return null;
            },
            get children() {
                return createComponent(Loading, {
                    fallback: null,
                    get children() {
                        return createComponent(CoverCapture, {
                            object,
                            onEnd: () => queue.remove(object),
                        });
                    },
                });
            },
        });

    return createComponent(CoverQueueContext, {
        value: queue,
        get children() {
            return [
                properties.children,
                createComponent(For, {
                    get each() {
                        return queue.next;
                    },
                    keyed: (object: CoverObject) => object,
                    children: (object: Accessor<CoverObject>) => captured(untrack(object)),
                }),
            ];
        },
    });
}

/** Follow an object's stored cover and when the object last changed. */
export function useCoverState({ reference }: CoverObject) {
    // read the stored cover
    const client = useClient({ cover, revision }, { scope: () => reference.scope });
    const { packageId, type, id } = reference;
    const parent = { packageId, type, id };
    const covers = useQuery(() => client.cover.findMany({ where: { parent } }));

    // date the last change by the newest revision
    const revisions = useQuery(() =>
        client.revision.findMany({ where: { parent }, orderBy: { endedAt: "desc" }, limit: 1 }),
    );
    const changedAt = () => revisions()[0]?.endedAt;

    return {
        /** The stored cover, absent for none. */
        stored: () => covers()[0],
        /** When the object last changed, absent before its history is read. */
        changedAt,
        /** Whether both are read from the object's home. */
        isRead: () => covers.status() === "complete" && revisions.status() === "complete",
        /** Whether the object changed since its cover was stored. */
        isOutdated: () => {
            const changed = changedAt();
            const stored = covers()[0];

            return changed !== undefined && (stored === undefined || stored.updatedAt < changed);
        },
    };
}

/** Follow an object's stored cover, absent for none. */
export function useStoredCover({ reference }: CoverObject) {
    // read it by its parent
    const client = useClient({ cover }, { scope: () => reference.scope });
    const { packageId, type, id } = reference;
    const covers = useQuery(() =>
        client.cover.findMany({ where: { parent: { packageId, type, id } } }),
    );

    return () => covers()[0];
}

/** Follow the stored cover of an object the view draws, absent and stored anew once outdated. */
export function useCover(object: CoverObject) {
    // follow its storage in the view's queue
    const queue = present(useContext(CoverQueueContext), "the cover queue of a view with covers");
    const { state } = useCoverStorage(object, queue);

    return () => (state.isOutdated() ? undefined : state.stored());
}

/** Store the cover of an object a page shows, at once as the person leaves it or its tab. */
export function useCoverPage(object: CoverObject, queue: CoverQueue): void {
    // store it as the tab hides
    const { store } = useCoverStorage(object, queue);
    const isVisible = usePageVisibility();
    createEffect(isVisible, (visible) => {
        if (!visible) {
            store();
        }
    });

    // store it as the page goes
    onCleanup(store);
}

/** Store an object's cover once its edits pause, or at once on a call. */
function useCoverStorage(object: CoverObject, queue: CoverQueue) {
    // follow whether its space is online
    const { scope } = object.reference;
    const mount = useMount();
    const sync = createStream(() => {
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());

        return mount().clients().get(scope)?.$sync.watch(stopping.signal);
    });
    const isOffline = () => {
        const current = sync();

        return current === undefined || ObjectConnectionState.isOffline(current.connection);
    };

    // add it to the queue once for each change
    const state = useCoverState(object);
    const { clock } = useEnvironment();
    let isWaiting = false;
    const store = () => {
        if (isWaiting) {
            isWaiting = false;
            queue.add(object);
        }
    };

    // wait for a pause after each change, and for the line once offline
    const paused = debounce(store, COVER_PAUSE, clock);
    createEffect(
        () => (state.isOutdated() && !isOffline() ? state.changedAt() : undefined),
        (changed) => {
            isWaiting = changed !== undefined;
            if (isWaiting) {
                paused();
            } else {
                paused.clear();
            }
        },
    );

    return { state, store };
}

/** Report whether two references are of one object. */
function isSame(one: ObjectReference, other: ObjectReference): boolean {
    return (
        one.id === other.id &&
        one.type === other.type &&
        one.packageId === other.packageId &&
        one.scope === other.scope
    );
}
