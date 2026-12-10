import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled wine-off core icon. */
const icon = {
    body: '<mask id="cut-wine-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-wine-off)"><path vector-effect="non-scaling-stroke" d="M8 2.5L16 2.5L16.5 7.5A4.5 4.5 0 0 1 7.5 7.5L8 2.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12 12.5L12 20.5"/><path vector-effect="non-scaling-stroke" d="M8.5 20.5L15.5 20.5"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
