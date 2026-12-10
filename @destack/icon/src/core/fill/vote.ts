import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled vote core icon. */
const icon = {
    body: '<mask id="cut-vote" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 10.5L11 13L15.5 8.5" stroke="#000"/></mask><g mask="url(#cut-vote)"><path vector-effect="non-scaling-stroke" d="M4 15.5L4 4.5A1.5 1.5 0 0 1 5.5 3L18.5 3A1.5 1.5 0 0 1 20 4.5L20 15.5M2.5 15.5L21.5 15.5L21.5 20A1.5 1.5 0 0 1 20 21.5L4 21.5A1.5 1.5 0 0 1 2.5 20L2.5 15.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
