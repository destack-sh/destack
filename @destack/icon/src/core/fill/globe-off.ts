import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled globe-off core icon. */
const icon = {
    body: '<mask id="cut-globe-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-globe-off)"><mask id="cut-globe" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 12L20.5 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 3.5C9.9 5.8 8.75 8.65 8.75 12C8.75 15.35 9.9 18.2 12 20.5C14.1 18.2 15.25 15.35 15.25 12C15.25 8.65 14.1 5.8 12 3.5Z" stroke="#000"/></mask><g mask="url(#cut-globe)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
