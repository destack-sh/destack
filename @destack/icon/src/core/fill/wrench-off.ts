import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled wrench-off core icon. */
const icon = {
    body: '<mask id="cut-wrench-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-wrench-off)"><path vector-effect="non-scaling-stroke" d="M21.32 5.79L18.32 8.79L16.82 8.29L16.32 6.79L19.32 3.79A4.75 4.75 0 0 0 12.82 9.79L3.82 18.79A1.77 1.77 0 0 0 6.32 21.29L15.32 12.29A4.75 4.75 0 0 0 21.32 5.79Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
