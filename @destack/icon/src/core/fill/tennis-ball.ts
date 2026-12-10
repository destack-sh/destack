import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tennis-ball core icon. */
const icon = {
    body: '<mask id="cut-tennis-ball" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4.5 8C7.5 9.5 7.5 14.5 4.5 16" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M19.5 8C16.5 9.5 16.5 14.5 19.5 16" stroke="#000"/></mask><g mask="url(#cut-tennis-ball)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
