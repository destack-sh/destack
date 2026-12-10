import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled popcorn core icon. */
const icon = {
    body: '<mask id="cut-popcorn" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 9.5L10.5 21.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 9.5L13.5 21.5" stroke="#000"/></mask><g mask="url(#cut-popcorn)"><path vector-effect="non-scaling-stroke" d="M5 9.5L19 9.5L17 21.5L7 21.5L5 9.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6 9.5A3 3 0 0 1 9 5.5A3 3 0 0 1 15 5.5A3 3 0 0 1 18 9.5"/>',
} satisfies IconDrawing;

export default icon;
