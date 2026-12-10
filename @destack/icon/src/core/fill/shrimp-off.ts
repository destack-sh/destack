import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shrimp-off core icon. */
const icon = {
    body: '<mask id="cut-shrimp-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-shrimp-off)"><mask id="cut-shrimp" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.29 12.7L18.05 14.07M12.2 14.79L13.57 18.55M8.99 14.37L6.7 17.64" stroke="#000"/></mask><g mask="url(#cut-shrimp)"><path vector-effect="non-scaling-stroke" d="M15.82 5.75A7.5 7.5 0 1 1 3.5 11.5L7.5 11.5A3.5 3.5 0 1 0 13.25 8.82L15.82 5.75Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5.5 11.5L3.5 8M5.5 11.5L7.5 8"/><path vector-effect="non-scaling-stroke" d="M15.5 6C17 4.25 18.75 3.25 20.5 3"/><path vector-effect="non-scaling-stroke" d="M15.35 8.25A0.6 0.6 0 1 1 14.15 8.25A0.6 0.6 0 1 1 15.35 8.25Z" fill="currentColor" stroke="none"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
