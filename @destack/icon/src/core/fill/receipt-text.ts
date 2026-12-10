import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled receipt-text core icon. */
const icon = {
    body: '<mask id="cut-receipt-text" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 8.5L15.5 8.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 12L15.5 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 15.5L12.5 15.5" stroke="#000"/></mask><g mask="url(#cut-receipt-text)"><path vector-effect="non-scaling-stroke" d="M5 2.5L5 21.5L7.5 20L10 21.5L12 20L14 21.5L16.5 20L19 21.5L19 2.5L16.5 4L14 2.5L12 4L10 2.5L7.5 4L5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
