import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mic-off core icon. */
const icon = {
    body: '<mask id="cut-mic-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-mic-off)"><path vector-effect="non-scaling-stroke" d="M9 6.5A3 3 0 0 1 15 6.5L15 12A3 3 0 0 1 9 12L9 6.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5.5 11.5A6.5 6.5 0 0 0 18.5 11.5M12 18L12 21.5M8.5 21.5L15.5 21.5"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
