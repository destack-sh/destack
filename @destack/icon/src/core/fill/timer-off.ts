import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled timer-off core icon. */
const icon = {
    body: '<mask id="cut-timer-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-timer-off)"><mask id="cut-timer" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.5 7.5L19 6" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 13.5L15 10.5" stroke="#000"/></mask><g mask="url(#cut-timer)"><path vector-effect="non-scaling-stroke" d="M19.5 13.5A7.5 7.5 0 1 1 4.5 13.5A7.5 7.5 0 1 1 19.5 13.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10.5 2L13.5 2A0.5 0.5 0 0 1 14 2.5L14 3.25A0.5 0.5 0 0 1 13.5 3.75L10.5 3.75A0.5 0.5 0 0 1 10 3.25L10 2.5A0.5 0.5 0 0 1 10.5 2Z" fill="currentColor" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 3.75L12 6"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
