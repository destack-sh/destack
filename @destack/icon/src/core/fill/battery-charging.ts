import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled battery-charging core icon. */
const icon = {
    body: '<mask id="cut-battery-charging" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 6.5L9 12L13 12L10 17.5" stroke="#000"/></mask><g mask="url(#cut-battery-charging)"><path vector-effect="non-scaling-stroke" d="M7 17L4 17A1.5 1.5 0 0 1 2.5 15.5L2.5 8.5A1.5 1.5 0 0 1 4 7L6.5 7M15 7L18 7A1.5 1.5 0 0 1 19.5 8.5L19.5 15.5A1.5 1.5 0 0 1 18 17L15.5 17" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M22 10.5L22 13.5"/>',
} satisfies IconDrawing;

export default icon;
