import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled touchpad-off core icon. */
const icon = {
    body: '<mask id="cut-touchpad-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-touchpad-off)"><mask id="cut-touchpad" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3 15L21 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 15L12 20" stroke="#000"/></mask><g mask="url(#cut-touchpad)"><path vector-effect="non-scaling-stroke" d="M4.5 4L19.5 4A1.5 1.5 0 0 1 21 5.5L21 18.5A1.5 1.5 0 0 1 19.5 20L4.5 20A1.5 1.5 0 0 1 3 18.5L3 5.5A1.5 1.5 0 0 1 4.5 4Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
