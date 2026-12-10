import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled stadium core icon. */
const icon = {
    body: '<mask id="cut-stadium" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 11A8.5 3 0 0 0 20.5 11" stroke="#000"/></mask><g mask="url(#cut-stadium)"><path vector-effect="non-scaling-stroke" d="M3.5 11L3.5 17A8.5 3 0 0 0 20.5 17L20.5 11A8.5 3 0 0 0 3.5 11Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7 9L7 3.5L9.5 4.5L7 5.5M17 9L17 3.5L19.5 4.5L17 5.5"/>',
} satisfies IconDrawing;

export default icon;
