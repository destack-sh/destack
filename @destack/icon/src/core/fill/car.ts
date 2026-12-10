import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled car core icon. */
const icon = {
    body: '<mask id="cut-car" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 17.5L15 17.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.75 11L20.5 11" fill="#000" stroke="#000" stroke-width="4.5"/><path vector-effect="non-scaling-stroke" d="M9 17.5A2 2 0 1 1 5 17.5A2 2 0 1 1 9 17.5Z" fill="#000" stroke="#000" stroke-width="4.5"/></mask><g mask="url(#cut-car)"><path vector-effect="non-scaling-stroke" d="M5 17.5L3.5 17.5A1 1 0 0 1 2.5 16.5L2.5 13.1A1.5 1.5 0 0 1 3.7 11.63L6.75 11L9.55 6.4A2 2 0 0 1 11.26 5.5L15.66 5.5A2 2 0 0 1 17.28 6.33L20.5 11L20.7 11.1A1.5 1.5 0 0 1 21.5 12.43L21.5 16.5A1 1 0 0 1 20.5 17.5L19 17.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6.75 11L20.5 11" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9 17.5A2 2 0 1 1 5 17.5A2 2 0 1 1 9 17.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M13.25 5.5L13.25 11"/><path vector-effect="non-scaling-stroke" d="M19 17.5A2 2 0 1 1 15 17.5A2 2 0 1 1 19 17.5Z"/>',
} satisfies IconDrawing;

export default icon;
