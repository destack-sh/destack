import { ObjectReference } from "@destack/sync";
import { type Accessor, createMemo } from "../solid/reactive.ts";
import { useLocationState } from "../location/state.ts";

/** A history entry's selection and focus. */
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
    // read the entry's selection and focus, anew only when they name other objects
    const { state, change } = useLocationState();
    const items = createMemo(() => state().selection, { equals: isSameSelection });
    const focused = createMemo(() => state().focus, { equals: isSameFocus });

    return {
        items,
        focused,
        select: (selected) => change({ selection: [...selected] }),
        focus: (item) => change({ focus: item }),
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
