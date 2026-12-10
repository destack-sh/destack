import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ambulance core icon. */
const icon = {
    body: '<mask id="cut-ambulance" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.25 8.5L8.25 13.5M5.75 11L10.75 11" stroke="#000"/></mask><g mask="url(#cut-ambulance)"><path vector-effect="non-scaling-stroke" d="M2.5 17.5L2.5 7A1.5 1.5 0 0 1 4 5.5L14 5.5L14 17.5M14 9L18 9L21.5 13L21.5 17.5L19 17.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9.25 17.75A2 2 0 1 1 5.25 17.75A2 2 0 1 1 9.25 17.75ZM18.75 17.75A2 2 0 1 1 14.75 17.75A2 2 0 1 1 18.75 17.75Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 17.5L5.25 17.5M9.25 17.5L14.75 17.5"/>',
} satisfies IconDrawing;

export default icon;
