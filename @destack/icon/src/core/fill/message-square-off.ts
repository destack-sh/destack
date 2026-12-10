import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled message-square-off core icon. */
const icon = {
    body: '<mask id="cut-message-square-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-message-square-off)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15.5A1.5 1.5 0 0 1 20 17L8 17L3.5 21L3.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
