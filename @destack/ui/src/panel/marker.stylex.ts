import { defineMarker } from "@destack/style";

/** An entry of a panel menu, whose badge follows whether the person is on it. */
export const entryMarker = defineMarker();

/** The marker of a sub-entry, whose action reads the pointer over it. */
export const subEntryMarker = defineMarker();

/** Marks the checkbox before an entry's button, which leaves it room. */
export const checkMarker = defineMarker();
