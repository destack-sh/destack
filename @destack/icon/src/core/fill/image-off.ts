import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled image-off core icon. */
const icon = {
    body: '<mask id="cut-image-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-image-off)"><mask id="cut-image" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.25 9A1.75 1.75 0 1 1 6.75 9A1.75 1.75 0 1 1 10.25 9Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M3.5 17L8.25 12.25L12.25 16.25L15 13.5L20.5 19" stroke="#000"/></mask><g mask="url(#cut-image)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L19.5 3.5A1.5 1.5 0 0 1 21 5L21 19A1.5 1.5 0 0 1 19.5 20.5L4.5 20.5A1.5 1.5 0 0 1 3 19L3 5A1.5 1.5 0 0 1 4.5 3.5Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
