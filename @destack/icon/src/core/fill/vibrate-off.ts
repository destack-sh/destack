import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled vibrate-off core icon. */
const icon = {
    body: '<mask id="cut-vibrate-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-vibrate-off)"><path vector-effect="non-scaling-stroke" d="M9.5 4.5L14.5 4.5A1.5 1.5 0 0 1 16 6L16 18A1.5 1.5 0 0 1 14.5 19.5L9.5 19.5A1.5 1.5 0 0 1 8 18L8 6A1.5 1.5 0 0 1 9.5 4.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M3.5 8.5L5 10L3.5 12L5 14L3.5 15.5"/><path vector-effect="non-scaling-stroke" d="M20.5 8.5L19 10L20.5 12L19 14L20.5 15.5"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
