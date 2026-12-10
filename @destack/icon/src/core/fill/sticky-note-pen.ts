import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled sticky-note-pen core icon. */
const icon = {
    body: '<mask id="cut-sticky-note-pen" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(11 11) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17 3.5A2.12 2.12 0 0 1 20 6.5L8.5 18L4 19.5L5.5 15L17 3.5Z"/></g></g></mask><g mask="url(#cut-sticky-note-pen)"><mask id="cut-sticky-note" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M20.5 14.5L14.5 14.5L14.5 20.5" stroke="#000"/></mask><g mask="url(#cut-sticky-note)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 14.5L14.5 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
