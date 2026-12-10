import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled delete core icon. */
const icon = {
    body: '<mask id="cut-delete" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.5 9.5L16.5 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.5 9.5L11.5 14.5" stroke="#000"/></mask><g mask="url(#cut-delete)"><path vector-effect="non-scaling-stroke" d="M8 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 17.5A1.5 1.5 0 0 1 20 19L8 19L2 12L8 5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
