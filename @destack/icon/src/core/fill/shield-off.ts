import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shield-off core icon. */
const icon = {
    body: '<mask id="cut-shield-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-shield-off)"><path vector-effect="non-scaling-stroke" d="M12 3.25L5 6L5 11.5C5 15.75 8 19 12 20.5C16 19 19 15.75 19 11.5L19 6L12 3.25Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
