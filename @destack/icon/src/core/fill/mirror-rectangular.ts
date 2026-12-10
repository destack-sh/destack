import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mirror-rectangular core icon. */
const icon = {
    body: '<mask id="cut-mirror-rectangular" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 9L12.5 5.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 12.5L15 6.5" stroke="#000"/></mask><g mask="url(#cut-mirror-rectangular)"><path vector-effect="non-scaling-stroke" d="M7.5 2.5L16.5 2.5A2 2 0 0 1 18.5 4.5L18.5 19.5A2 2 0 0 1 16.5 21.5L7.5 21.5A2 2 0 0 1 5.5 19.5L5.5 4.5A2 2 0 0 1 7.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
