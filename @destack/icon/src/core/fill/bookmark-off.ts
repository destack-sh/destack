import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bookmark-off core icon. */
const icon = {
    body: '<mask id="cut-bookmark-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bookmark-off)"><path vector-effect="non-scaling-stroke" d="M7 3.5L17 3.5L17 20.5L12 16.5L7 20.5L7 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
