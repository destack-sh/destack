import { ObjectReference } from "@destack/sync";
import { LocationState } from "../location/location.ts";
import { useEnvironment } from "../page/context.ts";
import { type Accessor, createMemo, createSignal, onCleanup, untrack } from "../solid/reactive.ts";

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
        equals: isSameSelection,
    });

    // write the selection into the entry shown now, skipping stale or unchanged writes
    const select = (selected: readonly ObjectReference[]): void => {
        // ignore selection writes after another entry became current
        const active = navigation.currentEntry;
        if (active.key !== untrack(entry).key) {
            return;
        }

        // skip writing when the entry already carries the same selection
        const current = LocationState.read(active);
        if (isSameSelection(current.selection, selected)) {
            return;
        }

        // update the current entry with the new selection
        navigation.updateCurrentEntry({ state: { ...current, selection: [...selected] } });
    };

    return { items, select };
}

/** Report whether two object reference selections match in order. */
function isSameSelection(
    one: readonly ObjectReference[],
    other: readonly ObjectReference[],
): boolean {
    return (
        one.length === other.length &&
        one.every((each, index) => ObjectReference.isSame(each, other[index]))
    );
}
