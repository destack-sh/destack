import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pen-off core icon. */
const icon = {
    body: '<mask id="cut-pen-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-pen-off)"><path vector-effect="non-scaling-stroke" d="M17 3.5A2.12 2.12 0 0 1 20 6.5L8.5 18L4 19.5L5.5 15L17 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
