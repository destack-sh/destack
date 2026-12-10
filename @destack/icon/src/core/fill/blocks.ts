import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled blocks core icon. */
const icon = {
    body: '<mask id="cut-blocks" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 13.5L10.5 13.5L10.5 20.5" stroke="#000"/></mask><g mask="url(#cut-blocks)"><path vector-effect="non-scaling-stroke" d="M3.5 6.5L10.5 6.5L10.5 13.5L17.5 13.5L17.5 20.5L3.5 20.5L3.5 6.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M15 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 9A1.5 1.5 0 0 1 19 10.5L15 10.5A1.5 1.5 0 0 1 13.5 9L13.5 5A1.5 1.5 0 0 1 15 3.5Z"/>',
} satisfies IconDrawing;

export default icon;
