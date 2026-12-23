import { canonicalize } from "@destack/schema";
import { type LocationChange, LocationState } from "../location/location.ts";
import { useEnvironment } from "../page/context.ts";
import { type Accessor, createMemo, createSignal, onCleanup, untrack } from "../solid/reactive.ts";

/** The state of the history entry the page shows, and how to change it. */
export interface EntryState {
    /** The key of the entry. */
    readonly key: Accessor<string>;
    /** The state of the entry. */
    readonly state: Accessor<LocationState>;
    /** Replace fields of the state, nothing once another entry is current. */
    readonly change: (change: LocationChange) => void;
}

/** Follow the state of the entry the app shows: its own, or the focused tab's in a panel. */
export function useEntryState(): EntryState {
    // follow the entry the page shows, which a panel's shell sends as its tab's
    const { navigation } = useEnvironment();
    const [entry, setEntry] = createSignal(navigation.currentEntry, { ownedWrite: true });
    const listening = navigation.on((change) => setEntry(change.entry));
    onCleanup(() => listening[Symbol.dispose]());

    return {
        key: createMemo(() => entry().key),
        state: () => LocationState.read(entry()),
        change: (change) => {
            // skip a change that changes nothing
            const current = LocationState.read(navigation.currentEntry);
            const changes = LocationState.changes(current, { ...current, ...change });
            if (canonicalize(changes) !== canonicalize({})) {
                LocationState.update(navigation, untrack(entry).key, change);
            }
        },
    };
}
