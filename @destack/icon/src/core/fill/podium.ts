import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled podium core icon. */
const icon = {
    body: '<mask id="cut-podium" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 10.5L8.5 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.5 12.5L15.5 18" stroke="#000"/></mask><g mask="url(#cut-podium)"><path vector-effect="non-scaling-stroke" d="M2.5 18L2.5 10.5L8.5 10.5L8.5 6L15.5 6L15.5 12.5L21.5 12.5L21.5 18L2.5 18Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
