import { type LocationChange, LocationState } from "./location.ts";
import { useEnvironment } from "../page/context.ts";
import { type Accessor, createMemo, createSignal, onCleanup, untrack } from "../solid/reactive.ts";

/** Follow the state of the entry the app shows: its own, or the focused tab's in a panel. */
export function useLocationState(): {
    /** The key of the entry. */
    readonly key: Accessor<string>;
    /** The state of the entry. */
    readonly state: Accessor<LocationState>;
    /** Replace fields of the state, nothing once another entry is current. */
    readonly change: (change: LocationChange) => void;
} {
    // follow the entry the page shows, which a panel's shell sends as its tab's
    const { navigation } = useEnvironment();
    const [entry, setEntry] = createSignal(navigation.currentEntry, { ownedWrite: true });
    const listening = navigation.on((change) => setEntry(change.entry));
    onCleanup(() => listening[Symbol.dispose]());

    return {
        key: createMemo(() => entry().key),
        state: () => LocationState.read(entry()),
        change: (change) => LocationState.update(navigation, untrack(entry).key, change),
    };
}
