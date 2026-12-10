import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled folder-user core icon. */
const icon = {
    body: '<mask id="cut-folder-user" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 13.25) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M15.75 8A3.75 3.75 0 1 1 8.25 8A3.75 3.75 0 1 1 15.75 8Z"/><path vector-effect="non-scaling-stroke" d="M5 20.5C5.75 16.75 8.5 14.75 12 14.75C15.5 14.75 18.25 16.75 19 20.5"/></g></g></mask><g mask="url(#cut-folder-user)"><path vector-effect="non-scaling-stroke" d="M2.5 6.5A1.5 1.5 0 0 1 4 5L9 5L11 7.5L20 7.5A1.5 1.5 0 0 1 21.5 9L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
