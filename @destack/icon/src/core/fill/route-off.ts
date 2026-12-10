import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled route-off core icon. */
const icon = {
    body: '<mask id="cut-route-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-route-off)"><path vector-effect="non-scaling-stroke" d="M8.5 19A2.5 2.5 0 1 1 3.5 19A2.5 2.5 0 1 1 8.5 19ZM20.5 5A2.5 2.5 0 1 1 15.5 5A2.5 2.5 0 1 1 20.5 5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8.5 19L17 19A3.5 3.5 0 0 0 17 12L7 12A3.5 3.5 0 0 1 7 5L15.5 5"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
