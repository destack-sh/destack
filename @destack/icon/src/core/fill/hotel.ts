import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hotel core icon. */
const icon = {
    body: '<mask id="cut-hotel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 7L9.5 13M14.5 7L14.5 13M9.5 10L14.5 10M10.5 20.5L10.5 17L13.5 17L13.5 20.5" stroke="#000"/></mask><g mask="url(#cut-hotel)"><path vector-effect="non-scaling-stroke" d="M6 3.5L18 3.5A1 1 0 0 1 19 4.5L19 20.5L5 20.5L5 4.5A1 1 0 0 1 6 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 20.5L21 20.5"/>',
} satisfies IconDrawing;

export default icon;
