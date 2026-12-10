import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled leaf core icon. */
const icon = {
    body: '<mask id="cut-leaf" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5 19.5L13 11.5" stroke="#000"/></mask><g mask="url(#cut-leaf)"><path vector-effect="non-scaling-stroke" d="M5 19.5C5 9.5 10 4.5 20 4.5C20 14.5 15 19.5 5 19.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3.5 21L5 19.5"/>',
} satisfies IconDrawing;

export default icon;
