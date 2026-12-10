import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-digit core icon. */
const icon = {
    body: '<mask id="cut-file-digit" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.75 11.5L9.75 11.5A1.75 1.75 0 0 1 11.5 13.25L11.5 15.75A1.75 1.75 0 0 1 9.75 17.5L9.75 17.5A1.75 1.75 0 0 1 8 15.75L8 13.25A1.75 1.75 0 0 1 9.75 11.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 13L15.5 11.5L15.5 17.5" stroke="#000"/></mask><g mask="url(#cut-file-digit)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
