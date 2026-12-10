import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled flashlight-off core icon. */
const icon = {
    body: '<mask id="cut-flashlight-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-flashlight-off)"><mask id="cut-flashlight" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 6.5L17 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 13.5L12 15.5" stroke="#000"/></mask><g mask="url(#cut-flashlight)"><path vector-effect="non-scaling-stroke" d="M7 2.5L17 2.5L17 6.5L14.5 10.5L14.5 21.5L9.5 21.5L9.5 10.5L7 6.5L7 2.5Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
