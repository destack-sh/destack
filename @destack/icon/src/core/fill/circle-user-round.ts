import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-user-round core icon. */
const icon = {
    body: '<mask id="cut-circle-user-round" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 9.75A3 3 0 1 1 9 9.75A3 3 0 1 1 15 9.75Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.25 18.25A6.25 6.25 0 0 1 17.75 18.25" stroke="#000"/></mask><g mask="url(#cut-circle-user-round)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
