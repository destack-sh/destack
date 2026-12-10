import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled warehouse core icon. */
const icon = {
    body: '<mask id="cut-warehouse" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 21L6.5 11.5L17.5 11.5L17.5 21M6.5 15L17.5 15M6.5 18L17.5 18" stroke="#000"/></mask><g mask="url(#cut-warehouse)"><path vector-effect="non-scaling-stroke" d="M2.5 21L2.5 8.5L12 3.5L21.5 8.5L21.5 21" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
