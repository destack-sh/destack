import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled navigation-off core icon. */
const icon = {
    body: '<mask id="cut-navigation-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-navigation-off)"><path vector-effect="non-scaling-stroke" d="M3.5 11L20.5 3.5L13 20.5L11 13L3.5 11Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
