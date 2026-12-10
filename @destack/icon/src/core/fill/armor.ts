import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled armor core icon. */
const icon = {
    body: '<mask id="cut-armor" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 7L12 21" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 14C10.5 15 13.5 15 16 14" stroke="#000"/></mask><g mask="url(#cut-armor)"><path vector-effect="non-scaling-stroke" d="M4 6.5C5.5 5 7 4 8.5 3.5C8.5 5.5 10 7 12 7C14 7 15.5 5.5 15.5 3.5C17 4 18.5 5 20 6.5L18 10.5L18 15.5C18 18.25 15.5 20.75 12 21.25C8.5 20.75 6 18.25 6 15.5L6 10.5L4 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
