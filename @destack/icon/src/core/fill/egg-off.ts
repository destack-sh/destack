import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled egg-off core icon. */
const icon = {
    body: '<mask id="cut-egg-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-egg-off)"><path vector-effect="non-scaling-stroke" d="M12 21.5C8.1 21.5 5 18.5 5 14.25C5 9 8 2.5 12 2.5C16 2.5 19 9 19 14.25C19 18.5 15.9 21.5 12 21.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
