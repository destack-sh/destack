import { type LocationChange, LocationState } from "./location.ts";
import { useEnvironment } from "../page/context.ts";
import { usePageEntry } from "../page/entry.ts";
import { type Accessor, createMemo, onFlush, untrack } from "../solid/reactive.ts";

/** Follow the state of the entry the app shows: its own, or the focused tab's in a panel. */
export function useLocationState(): {
    /** The key of the entry. */
    readonly key: Accessor<string>;
    /** The state of the entry. */
    readonly state: Accessor<LocationState>;
    /** Replace fields of the state, nothing once another entry is current. */
    readonly change: (change: LocationChange) => void;
    /** Replace fields of the state in an update of its own, as an effect does. */
    readonly changeOnFlush: (change: LocationChange) => void;
} {
    // follow the entry the page shows, which a panel's shell sends as its tab's
    const { navigation } = useEnvironment();
    const { shown } = usePageEntry();
    const entry = () => shown().entry;

    return {
        key: createMemo(() => entry().key),
        state: () => LocationState.read(entry()),
        change: (change) => LocationState.update(navigation, untrack(entry).key, change),
        changeOnFlush: (change) => {
            const { key } = untrack(entry);
            onFlush(() => LocationState.update(navigation, key, change));
        },
    };
}
