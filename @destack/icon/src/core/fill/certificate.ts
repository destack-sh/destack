import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled certificate core icon. */
const icon = {
    body: '<mask id="cut-certificate" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 7.5L17 7.5M7 11L12 11" stroke="#000"/></mask><g mask="url(#cut-certificate)"><path vector-effect="non-scaling-stroke" d="M13 18.5L5 18.5A1.5 1.5 0 0 1 3.5 17L3.5 5A1.5 1.5 0 0 1 5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 10" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M20 14.25A2.75 2.75 0 1 1 14.5 14.25A2.75 2.75 0 1 1 20 14.25Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15.75 16.5L15 21L17.25 20L19.5 21L18.75 16.5" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
