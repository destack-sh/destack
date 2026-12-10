import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled worm core icon. */
const icon = {
    body: '<mask id="cut-worm" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.75 12A0.25 0.25 0 1 1 3.25 12A0.25 0.25 0 1 1 3.75 12Z" stroke="#000"/></mask><g mask="url(#cut-worm)"><path vector-effect="non-scaling-stroke" d="M2 14L2 11A5.25 5.25 0 0 1 12.5 11L12.5 13A2.25 2.25 0 0 0 17 13L17 9.5L18.5 7L20 9.5L20 13A5.25 5.25 0 0 1 9.5 13L9.5 11A2.25 2.25 0 0 0 5 11L5 14A1.5 1.5 0 0 1 2 14Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
