import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled umbrella-off core icon. */
const icon = {
    body: '<mask id="cut-umbrella-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-umbrella-off)"><path vector-effect="non-scaling-stroke" d="M2.5 12A9.5 9.5 0 0 1 21.5 12L2.5 12Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12 12L12 18.75A2 2 0 0 1 8 18.75"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
