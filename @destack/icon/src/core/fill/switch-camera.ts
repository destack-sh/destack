import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled switch-camera core icon. */
const icon = {
    body: '<mask id="cut-switch-camera" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 13.5A3.5 3.5 0 0 1 14.5 11.05" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.5 13.5A3.5 3.5 0 0 1 9.5 15.95" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.75 8.75L14.75 11.25L12.25 11.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.25 18.25L9.25 15.75L11.75 15.75" stroke="#000"/></mask><g mask="url(#cut-switch-camera)"><path vector-effect="non-scaling-stroke" d="M4 7L20 7A1.5 1.5 0 0 1 21.5 8.5L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 8.5A1.5 1.5 0 0 1 4 7Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 7L9.5 4L14.5 4L16 7"/>',
} satisfies IconDrawing;

export default icon;
