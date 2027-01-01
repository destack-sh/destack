import { defineMarker } from "@destack/style";

/** A list's group band, whose checkbox shows while it is pointed at. */
export const bandMarker = defineMarker();

/** A row's title and values, laid out by the parts it has. */
export const contentMarker = defineMarker();

/** A value at a row's end, whose words give way to the title before it does. */
export const endMarker = defineMarker();

/** What leads a row, whose checkbox takes the shape of an avatar there. */
export const controlMarker = defineMarker();
