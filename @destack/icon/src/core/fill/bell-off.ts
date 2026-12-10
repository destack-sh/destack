import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bell-off core icon. */
const icon = {
    body: '<mask id="cut-bell-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bell-off)"><path vector-effect="non-scaling-stroke" d="M4 17.5C5.5 16 6 14.25 6 10A6 6 0 0 1 18 10C18 14.25 18.5 16 20 17.5L4 17.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M10 20A2 2 0 0 0 14 20"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
