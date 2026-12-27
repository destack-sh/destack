import { canonicalize } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import type { LocationList } from "../location/location.ts";
import { useLocationState } from "../location/state.ts";
import { type Accessor, createMemo } from "../solid/reactive.ts";

/** What a tab's page shows. */
export interface PageDocument {
    /** The innermost object of its address, null for none. */
    readonly object: ObjectReference | null;
    /** The list, null for none. */
    readonly list: LocationList | null;
}

/** Follow what the page shows: the app's own, or the focused tab's in a panel. */
export function useDocument(): Accessor<PageDocument> {
    const { state } = useLocationState();

    return createMemo(
        () => {
            const { objects, list } = state();

            return { object: Object.values(objects).at(-1) ?? null, list };
        },
        { equals: (one, other) => canonicalize(one) === canonicalize(other) },
    );
}
