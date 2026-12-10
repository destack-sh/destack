import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled play-off core icon. */
const icon = {
    body: '<mask id="cut-play-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-play-off)"><path vector-effect="non-scaling-stroke" d="M6.75 4.75L6.75 19.25L18.35 12L6.75 4.75Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
