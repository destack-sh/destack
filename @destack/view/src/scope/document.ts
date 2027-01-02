import { canonicalize } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import type { LocationList } from "../location/location.ts";
import { useLocationState } from "../location/state.ts";
import { type Accessor, createMemo } from "../solid/reactive.ts";

/** What a tab's page shows. */
export interface PageDocument {
    /** The object beside the page, else the innermost of its address, null for none. */
    readonly object: ObjectReference | null;
    /** The list, null for none, absent until the page settles. */
    readonly list?: LocationList | null;
}

/** Follow what the page shows: the app's own, or the focused tab's in a panel. */
export function useDocument(): Accessor<PageDocument> {
    const { state } = useLocationState();

    return createMemo(
        () => {
            const { objects, list, peek } = state();
            const object = objectOf(peek?.objects) ?? objectOf(objects);

            return list === undefined ? { object } : { object, list };
        },
        { equals: (one, other) => canonicalize(one) === canonicalize(other) },
    );
}

/** Follow the object beside the page, null for none. */
export function usePeek(): Accessor<ObjectReference | null> {
    const { state } = useLocationState();

    return createMemo(() => objectOf(state().peek?.objects), {
        equals: (one, other) =>
            one === null || other === null ? one === other : ObjectReference.isSame(one, other),
    });
}

/** Read the innermost of a location's objects, null for none. */
function objectOf(objects: Readonly<Record<string, ObjectReference>> = {}): ObjectReference | null {
    return Object.values(objects).at(-1) ?? null;
}
