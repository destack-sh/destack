import { ObjectReference } from "@destack/sync";
import { LocationState } from "../location/location.ts";
import { useEnvironment } from "../page/context.ts";
import { type Accessor, createMemo, createSignal, onCleanup } from "../solid/reactive.ts";

/** A history entry's selection, as the entry's app writes it and its panels read it. */
export interface SelectionState {
    /** The selected objects, in the order the person selected them. */
    readonly items: Accessor<readonly ObjectReference[]>;
    /** Select objects in the entry, replacing the selection. */
    readonly select: (items: readonly ObjectReference[]) => void;
}

/** Follow the selection of the entry the app shows: its own, or the focused tab's in a panel. */
export function useSelection(): SelectionState {
    // follow the entry the page shows, which a panel's shell sends as its tab's
    const { navigation } = useEnvironment();
    const [entry, setEntry] = createSignal(navigation.currentEntry, { ownedWrite: true });
    const listening = navigation.on((change) => setEntry(change.entry));
    onCleanup(() => listening[Symbol.dispose]());

    // read the entry's selection, anew only when it selects other objects
    const items = createMemo(() => LocationState.read(entry()).selection, {
        equals: (one, other) =>
            one.length === other.length &&
            one.every((each, index) => ObjectReference.isSame(each, other[index])),
    });

    // write the selection into the entry shown now
    const select = (selected: readonly ObjectReference[]): void => {
        const current = LocationState.read(navigation.currentEntry);
        navigation.updateCurrentEntry({ state: { ...current, selection: [...selected] } });
    };

    return { items, select };
}
