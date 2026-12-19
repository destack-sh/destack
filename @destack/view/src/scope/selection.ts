import { ObjectReference } from "@destack/sync";
import { LocationState } from "../location/location.ts";
import { useEnvironment } from "../page/context.ts";
import { type Accessor, createMemo, createSignal, onCleanup, untrack } from "../solid/reactive.ts";

/** A history entry's selection and focus, as its app writes them and its panels read them. */
export interface SelectionState {
    /** The selected objects, in the order the person selected them. */
    readonly items: Accessor<readonly ObjectReference[]>;
    /** The object the person points at, such as the thread under the caret. */
    readonly focused: Accessor<ObjectReference | null>;
    /** Select objects in the entry, replacing the selection. */
    readonly select: (items: readonly ObjectReference[]) => void;
    /** Point at an object in the entry, or at none. */
    readonly focus: (item: ObjectReference | null) => void;
}

/** Follow the selection of the entry the app shows: its own, or the focused tab's in a panel. */
export function useSelection(): SelectionState {
    // follow the entry the page shows, which a panel's shell sends as its tab's
    const { navigation } = useEnvironment();
    const [entry, setEntry] = createSignal(navigation.currentEntry, { ownedWrite: true });
    const listening = navigation.on((change) => setEntry(change.entry));
    onCleanup(() => listening[Symbol.dispose]());

    // read the entry's selection and focus, anew only when they name other objects
    const items = createMemo(() => LocationState.read(entry()).selection, {
        equals: isSameSelection,
    });
    const focused = createMemo(() => LocationState.read(entry()).focus, {
        equals: isSameFocus,
    });

    // write into the entry shown now, skipping stale or unchanged writes
    const update = (change: Partial<LocationState>): void => {
        // ignore writes after another entry became current
        const active = navigation.currentEntry;
        if (active.key !== untrack(entry).key) {
            return;
        }

        // skip writing when the entry already carries the same state
        const current = LocationState.read(active);
        const next = { ...current, ...change };
        if (
            isSameSelection(current.selection, next.selection) &&
            isSameFocus(current.focus, next.focus)
        ) {
            return;
        }

        // update the current entry
        navigation.updateCurrentEntry({ state: next });
    };

    return {
        items,
        focused,
        select: (selected) => update({ selection: [...selected] }),
        focus: (item) => update({ focus: item }),
    };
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

/** Report whether two focused objects are the same, or both none. */
function isSameFocus(one: ObjectReference | null, other: ObjectReference | null): boolean {
    return one === null || other === null ? one === other : ObjectReference.isSame(one, other);
}
