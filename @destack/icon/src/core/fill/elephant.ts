import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled elephant core icon. */
const icon = {
    body: '<mask id="cut-elephant" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.5 7L11.5 11.25A2.25 2.25 0 0 0 13.75 13.5L15 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.75 9.5A0.75 0.75 0 1 1 15.25 9.5A0.75 0.75 0 1 1 16.75 9.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-elephant)"><path vector-effect="non-scaling-stroke" d="M4 16L4 12A6 6 0 0 1 10 6L14 6A4.5 4.5 0 0 1 18.5 10.5L18.5 16A1.25 1.25 0 0 0 21 16L21 15.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M4 16L4 20L6.75 20L6.75 16.75L12.25 16.75L12.25 20L15 20L15 13.5" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
