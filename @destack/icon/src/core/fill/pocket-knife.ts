import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pocket-knife core icon. */
const icon = {
    body: '<mask id="cut-pocket-knife" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.5 16L16 16M14.75 14.75L14.75 17.25" stroke="#000"/></mask><g mask="url(#cut-pocket-knife)"><path vector-effect="non-scaling-stroke" d="M5 13.5L18 13.5A2.5 2.5 0 0 1 18 18.5L5 18.5A2.5 2.5 0 0 1 5 13.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5 13.5L17 4.5L18.25 6.25L9.5 13.5" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
