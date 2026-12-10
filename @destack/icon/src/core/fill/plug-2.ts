import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled plug-2 core icon. */
const icon = {
    body: '<mask id="cut-plug-2" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 11.5L14.5 11.5" stroke="#000"/></mask><g mask="url(#cut-plug-2)"><path vector-effect="non-scaling-stroke" d="M6 7.5L18 7.5L18 11.5A6 6 0 0 1 6 11.5L6 7.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 2.5L9 7.5"/><path vector-effect="non-scaling-stroke" d="M15 2.5L15 7.5"/><path vector-effect="non-scaling-stroke" d="M12 17.5L12 21.5"/>',
} satisfies IconDrawing;

export default icon;
