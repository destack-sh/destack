import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled refrigerator core icon. */
const icon = {
    body: '<mask id="cut-refrigerator" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5 10L19 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 5.5L8.5 7.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 13L8.5 16" stroke="#000"/></mask><g mask="url(#cut-refrigerator)"><path vector-effect="non-scaling-stroke" d="M7 2.5L17 2.5A2 2 0 0 1 19 4.5L19 19.5A2 2 0 0 1 17 21.5L7 21.5A2 2 0 0 1 5 19.5L5 4.5A2 2 0 0 1 7 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
