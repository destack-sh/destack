import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled files core icon. */
const icon = {
    body: '<mask id="cut-files" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 2.5L15.5 6.5L19.5 6.5" stroke="#000"/></mask><g mask="url(#cut-files)"><path vector-effect="non-scaling-stroke" d="M8.5 2.5L15.5 2.5L19.5 6.5L19.5 18L8.5 18L8.5 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5.5 6L5.5 20.5L15.5 20.5"/>',
} satisfies IconDrawing;

export default icon;
