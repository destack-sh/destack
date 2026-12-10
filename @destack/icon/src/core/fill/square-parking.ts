import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-parking core icon. */
const icon = {
    body: '<mask id="cut-square-parking" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 17L9.5 7.5L12.5 7.5A3 3 0 0 1 12.5 13.5L9.5 13.5" stroke="#000"/></mask><g mask="url(#cut-square-parking)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
