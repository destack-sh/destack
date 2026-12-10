import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled citrus core icon. */
const icon = {
    body: '<mask id="cut-citrus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.55 12.83A6 6 330 0 0 15.95 6.83" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.75 9.83L13.75 15.03M10.75 9.83L16.56 11.39M10.75 9.83L9.19 15.64" stroke="#000"/></mask><g mask="url(#cut-citrus)"><path vector-effect="non-scaling-stroke" d="M3.39 14.08L18.11 5.58A8.5 8.5 330 0 1 3.39 14.08Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
