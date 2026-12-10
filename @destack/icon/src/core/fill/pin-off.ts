import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pin-off core icon. */
const icon = {
    body: '<mask id="cut-pin-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-pin-off)"><path vector-effect="non-scaling-stroke" d="M8.5 3L15.5 3L15.5 5L14 6L14 11L17 14L17 15.5L7 15.5L7 14L10 11L10 6L8.5 5L8.5 3Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12 15.5L12 21"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
