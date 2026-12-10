import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled barn core icon. */
const icon = {
    body: '<mask id="cut-barn" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 20.5L8.5 13L15.5 13L15.5 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 13L15.5 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.5 13L8.5 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11 7.5L13 7.5A0.5 0.5 0 0 1 13.5 8L13.5 9.5A0.5 0.5 0 0 1 13 10L11 10A0.5 0.5 0 0 1 10.5 9.5L10.5 8A0.5 0.5 0 0 1 11 7.5Z" stroke="#000"/></mask><g mask="url(#cut-barn)"><path vector-effect="non-scaling-stroke" d="M3.5 20.5L3.5 10L7 5L17 5L20.5 10L20.5 20.5L3.5 20.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
