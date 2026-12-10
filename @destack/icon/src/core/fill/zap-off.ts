import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled zap-off core icon. */
const icon = {
    body: '<mask id="cut-zap-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-zap-off)"><path vector-effect="non-scaling-stroke" d="M13.5 2.5L4.5 13.5L11.5 13.5L10.5 21.5L19.5 10.5L12.5 10.5L13.5 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
