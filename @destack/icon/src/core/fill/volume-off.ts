import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled volume-off core icon. */
const icon = {
    body: '<mask id="cut-volume-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-volume-off)"><path vector-effect="non-scaling-stroke" d="M3.5 9L7 9L12 4.5L12 19.5L7 15L3.5 15L3.5 9Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
