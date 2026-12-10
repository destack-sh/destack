import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled caravan core icon. */
const icon = {
    body: '<mask id="cut-caravan" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5 7.5L9.5 7.5L9.5 10.5L5 10.5L5 7.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13 17.5L13 9.5L16 9.5L16 17.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11 17.5A2 2 0 1 1 7 17.5A2 2 0 1 1 11 17.5Z" fill="#000" stroke="#000" stroke-width="4.5"/></mask><g mask="url(#cut-caravan)"><path vector-effect="non-scaling-stroke" d="M7 17.5L2.5 17.5L2.5 7.5A3 3 0 0 1 5.5 4.5L15 4.5A4 4 0 0 1 19 8.5L19 17.5L11 17.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M11 17.5A2 2 0 1 1 7 17.5A2 2 0 1 1 11 17.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M19 15.5L21.5 15.5"/>',
} satisfies IconDrawing;

export default icon;
