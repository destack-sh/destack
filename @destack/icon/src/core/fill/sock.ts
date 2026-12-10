import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled sock core icon. */
const icon = {
    body: '<mask id="cut-sock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 6L15 6" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.25 17.5L16.25 14.5" stroke="#000"/></mask><g mask="url(#cut-sock)"><path vector-effect="non-scaling-stroke" d="M8 2.5L15 2.5L15 12L18.25 15.25A3 3 0 0 1 18.25 19.5L17.75 20A3 3 0 0 1 13.5 20L8 14.5L8 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
