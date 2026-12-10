import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled van core icon. */
const icon = {
    body: '<mask id="cut-van" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 17.5L15 17.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 5L15 11.5L21.5 11.5" fill="#000" stroke="#000" stroke-width="4.5"/><path vector-effect="non-scaling-stroke" d="M9 17.5A2 2 0 1 1 5 17.5A2 2 0 1 1 9 17.5Z" fill="#000" stroke="#000" stroke-width="4.5"/></mask><g mask="url(#cut-van)"><path vector-effect="non-scaling-stroke" d="M5 17.5L2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5L15 5L21.5 11.5L21.5 17.5L19 17.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M15 5L15 11.5L21.5 11.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9 17.5A2 2 0 1 1 5 17.5A2 2 0 1 1 9 17.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M2.5 11.5L15 11.5"/><path vector-effect="non-scaling-stroke" d="M19 17.5A2 2 0 1 1 15 17.5A2 2 0 1 1 19 17.5Z"/>',
} satisfies IconDrawing;

export default icon;
