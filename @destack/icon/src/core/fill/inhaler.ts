import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled inhaler core icon. */
const icon = {
    body: '<mask id="cut-inhaler" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 19L19.5 19" stroke="#000"/></mask><g mask="url(#cut-inhaler)"><path vector-effect="non-scaling-stroke" d="M8.5 8.5L15.5 8.5L15.5 16.5L19.5 16.5L19.5 21.5L10.5 21.5A2 2 0 0 1 8.5 19.5L8.5 8.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10 2.5L14 2.5L14 8.5L10 8.5L10 2.5Z"/>',
} satisfies IconDrawing;

export default icon;
