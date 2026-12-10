import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cloud-off core icon. */
const icon = {
    body: '<mask id="cut-cloud-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-cloud-off)"><path vector-effect="non-scaling-stroke" d="M7 18.5A4.5 4.5 0 0 1 6.4 9.54A6 6 0 0 1 17.9 11A3.75 3.75 0 0 1 17.25 18.5L7 18.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
