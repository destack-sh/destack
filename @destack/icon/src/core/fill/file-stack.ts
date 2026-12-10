import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-stack core icon. */
const icon = {
    body: '<mask id="cut-file-stack" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 2.5L15.5 6.5L19.5 6.5" stroke="#000"/></mask><g mask="url(#cut-file-stack)"><path vector-effect="non-scaling-stroke" d="M8.5 2.5L15.5 2.5L19.5 6.5L19.5 16.5L8.5 16.5L8.5 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5.5 5.5L5.5 19.5L16.5 19.5"/><path vector-effect="non-scaling-stroke" d="M2.5 8.5L2.5 21.5L13.5 21.5"/>',
} satisfies IconDrawing;

export default icon;
