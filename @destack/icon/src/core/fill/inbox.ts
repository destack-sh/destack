import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled inbox core icon. */
const icon = {
    body: '<mask id="cut-inbox" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M2.5 12.5L8 12.5L9.5 15L14.5 15L16 12.5L21.5 12.5" stroke="#000"/></mask><g mask="url(#cut-inbox)"><path vector-effect="non-scaling-stroke" d="M5.5 5L18.5 5L21.5 12.5L21.5 19A1.5 1.5 0 0 1 20 20.5L4 20.5A1.5 1.5 0 0 1 2.5 19L2.5 12.5L5.5 5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
