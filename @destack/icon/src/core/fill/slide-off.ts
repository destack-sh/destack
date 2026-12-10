import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled slide-off core icon. */
const icon = {
    body: '<mask id="cut-slide-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-slide-off)"><mask id="cut-slide" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 8.5L13 8.5M7 11.5L17 11.5A1 1 0 0 1 18 12.5L18 15A1 1 0 0 1 17 16L7 16A1 1 0 0 1 6 15L6 12.5A1 1 0 0 1 7 11.5Z" stroke="#000"/></mask><g mask="url(#cut-slide)"><path vector-effect="non-scaling-stroke" d="M4 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 17.5A1.5 1.5 0 0 1 20 19L4 19A1.5 1.5 0 0 1 2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
