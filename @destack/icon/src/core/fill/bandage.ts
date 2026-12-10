import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bandage core icon. */
const icon = {
    body: '<mask id="cut-bandage" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.05 11.29L12.71 16.95" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11.29 7.05L16.95 12.71" stroke="#000"/></mask><g mask="url(#cut-bandage)"><path vector-effect="non-scaling-stroke" d="M5.28 13.06L13.06 5.28A4 4 315 0 1 18.72 5.28L18.72 5.28A4 4 315 0 1 18.72 10.94L10.94 18.72A4 4 315 0 1 5.28 18.72L5.28 18.72A4 4 315 0 1 5.28 13.06Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
