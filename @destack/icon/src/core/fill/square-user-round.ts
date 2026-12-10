import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-user-round core icon. */
const icon = {
    body: '<mask id="cut-square-user-round" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 9.75A3 3 0 1 1 9 9.75A3 3 0 1 1 15 9.75Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M5.75 20.5A6.25 6.25 0 0 1 18.25 20.5" stroke="#000"/></mask><g mask="url(#cut-square-user-round)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
