import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled webcam-off core icon. */
const icon = {
    body: '<mask id="cut-webcam-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-webcam-off)"><mask id="cut-webcam" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 10A2.5 2.5 0 1 1 9.5 10A2.5 2.5 0 1 1 14.5 10Z" stroke="#000"/></mask><g mask="url(#cut-webcam)"><path vector-effect="non-scaling-stroke" d="M18.5 10A6.5 6.5 0 1 1 5.5 10A6.5 6.5 0 1 1 18.5 10Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 16.5L12 18.5"/><path vector-effect="non-scaling-stroke" d="M7.5 21.5L12 18.5L16.5 21.5"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
