import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled flag-off core icon. */
const icon = {
    body: '<mask id="cut-flag-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-flag-off)"><path vector-effect="non-scaling-stroke" d="M5 4L18 4L15.5 8.5L18 13L5 13" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5 21.5L5 3.5"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
