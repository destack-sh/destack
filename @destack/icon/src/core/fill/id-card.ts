import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled id-card core icon. */
const icon = {
    body: '<mask id="cut-id-card" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 11A2 2 0 1 1 6.5 11A2 2 0 1 1 10.5 11Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M5 16.5C5.6 14.9 7 14 8.5 14C10 14 11.4 14.9 12 16.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 10L18.5 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 13.5L18.5 13.5" stroke="#000"/></mask><g mask="url(#cut-id-card)"><path vector-effect="non-scaling-stroke" d="M4 4.5L20 4.5A1.5 1.5 0 0 1 21.5 6L21.5 18A1.5 1.5 0 0 1 20 19.5L4 19.5A1.5 1.5 0 0 1 2.5 18L2.5 6A1.5 1.5 0 0 1 4 4.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
