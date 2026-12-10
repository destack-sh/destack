import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled igloo core icon. */
const icon = {
    body: '<mask id="cut-igloo" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.25 15.5L8.75 15.5M15.25 15.5L20.75 15.5M5.6 12.5L18.4 12.5M9 12.5L9 15.5M15 12.5L15 15.5M12 10L12 12.5" stroke="#000"/></mask><g mask="url(#cut-igloo)"><path vector-effect="non-scaling-stroke" d="M2.5 19.5A9.5 9.5 0 0 1 21.5 19.5L2.5 19.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8.5 19.5L8.5 16.5A3.5 3.5 0 0 1 15.5 16.5L15.5 19.5L8.5 19.5Z"/>',
} satisfies IconDrawing;

export default icon;
