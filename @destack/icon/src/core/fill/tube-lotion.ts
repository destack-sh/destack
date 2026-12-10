import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tube-lotion core icon. */
const icon = {
    body: '<mask id="cut-tube-lotion" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 6.5L14 6.5" stroke="#000"/></mask><g mask="url(#cut-tube-lotion)"><path vector-effect="non-scaling-stroke" d="M7 3L8.5 16.5L15.5 16.5L17 3" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M10.5 16.5L13.5 16.5A1 1 0 0 1 14.5 17.5L14.5 20.5A1 1 0 0 1 13.5 21.5L10.5 21.5A1 1 0 0 1 9.5 20.5L9.5 17.5A1 1 0 0 1 10.5 16.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6.5 3L17.5 3"/>',
} satisfies IconDrawing;

export default icon;
