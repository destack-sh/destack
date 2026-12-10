import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled curves core icon. */
const icon = {
    body: '<mask id="cut-curves" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 18C12 18 12 6 18 6" stroke="#000"/></mask><g mask="url(#cut-curves)"><path vector-effect="non-scaling-stroke" d="M4.5 3L19.5 3A1.5 1.5 0 0 1 21 4.5L21 19.5A1.5 1.5 0 0 1 19.5 21L4.5 21A1.5 1.5 0 0 1 3 19.5L3 4.5A1.5 1.5 0 0 1 4.5 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
