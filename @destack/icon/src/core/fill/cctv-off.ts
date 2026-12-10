import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cctv-off core icon. */
const icon = {
    body: '<mask id="cut-cctv-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-cctv-off)"><mask id="cut-cctv" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 12A2.5 2.5 0 1 1 9.5 12A2.5 2.5 0 1 1 14.5 12Z" stroke="#000"/></mask><g mask="url(#cut-cctv)"><path vector-effect="non-scaling-stroke" d="M4.5 3L19.5 3A1.5 1.5 0 0 1 21 4.5L21 5.5A1.5 1.5 0 0 1 19.5 7L4.5 7A1.5 1.5 0 0 1 3 5.5L3 4.5A1.5 1.5 0 0 1 4.5 3Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5 7L5 10.5A7 7 0 0 0 19 10.5L19 7" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
