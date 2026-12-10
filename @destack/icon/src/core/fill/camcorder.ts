import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled camcorder core icon. */
const icon = {
    body: '<mask id="cut-camcorder" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 12.5L11.5 12.5" stroke="#000"/></mask><g mask="url(#cut-camcorder)"><path vector-effect="non-scaling-stroke" d="M4 8.5L15 8.5A1.5 1.5 0 0 1 16.5 10L16.5 17A1.5 1.5 0 0 1 15 18.5L4 18.5A1.5 1.5 0 0 1 2.5 17L2.5 10A1.5 1.5 0 0 1 4 8.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M16.5 11.5L21.5 9L21.5 17L16.5 14.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5 8.5L5 5.5L12.5 5.5L12.5 8.5"/>',
} satisfies IconDrawing;

export default icon;
