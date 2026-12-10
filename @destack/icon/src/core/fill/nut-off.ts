import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled nut-off core icon. */
const icon = {
    body: '<mask id="cut-nut-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-nut-off)"><path vector-effect="non-scaling-stroke" d="M12 4C7.5 4 4 6.5 4 9.5L20 9.5C20 6.5 16.5 4 12 4Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5 9.5C5.5 15.5 8.5 19.5 12 21C15.5 19.5 18.5 15.5 19 9.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12 4L12 2.5"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
