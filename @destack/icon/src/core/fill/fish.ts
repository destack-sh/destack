import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled fish core icon. */
const icon = {
    body: '<mask id="cut-fish" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 11.25A1 1 180 1 0 17.5 11.25A1 1 180 1 0 15.5 11.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-fish)"><path vector-effect="non-scaling-stroke" d="M2.5 6.5L2.5 17.5L6.5 14.5C10 18 16 18.5 21 12C16 5.5 10 6 6.5 9.5L2.5 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
