import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mouse-pointer-2-off core icon. */
const icon = {
    body: '<mask id="cut-mouse-pointer-2-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-mouse-pointer-2-off)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L18.5 9.5L12.5 11.5L10 18L4.5 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
