import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled eye-off core icon. */
const icon = {
    body: '<mask id="cut-eye-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-eye-off)"><mask id="cut-eye" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12Z" stroke="#000"/></mask><g mask="url(#cut-eye)"><path vector-effect="non-scaling-stroke" d="M2.75 12C2.75 12 6.25 5.5 12 5.5C17.75 5.5 21.25 12 21.25 12C21.25 12 17.75 18.5 12 18.5C6.25 18.5 2.75 12 2.75 12Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
