import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled droplet-off core icon. */
const icon = {
    body: '<mask id="cut-droplet-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-droplet-off)"><path vector-effect="non-scaling-stroke" d="M12 2.5C9 6.5 5.5 9.75 5.5 14A6.5 6.5 0 0 0 18.5 14C18.5 9.75 15 6.5 12 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
