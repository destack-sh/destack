import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled trailer core icon. */
const icon = {
    body: '<mask id="cut-trailer" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 6L6.5 14.5M10.5 6L10.5 14.5M2.5 14.5L16.5 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11 17.5A2 2 0 1 1 7 17.5A2 2 0 1 1 11 17.5Z" fill="#000" stroke="#000" stroke-width="4.5"/></mask><g mask="url(#cut-trailer)"><path vector-effect="non-scaling-stroke" d="M7 17.5L2.5 17.5L2.5 7.5A1.5 1.5 0 0 1 4 6L15 6A1.5 1.5 0 0 1 16.5 7.5L16.5 17.5L11 17.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M11 17.5A2 2 0 1 1 7 17.5A2 2 0 1 1 11 17.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M16.5 15.5L21.5 15.5"/>',
} satisfies IconDrawing;

export default icon;
