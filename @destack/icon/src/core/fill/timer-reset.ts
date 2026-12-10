import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled timer-reset core icon. */
const icon = {
    body: '<mask id="cut-timer-reset" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 13.5L12 9.5" stroke="#000"/></mask><g mask="url(#cut-timer-reset)"><path vector-effect="non-scaling-stroke" d="M4.5 13.5A7.5 7.5 180 1 0 6.7 8.2L4.5 10.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M10.5 2L13.5 2A0.5 0.5 0 0 1 14 2.5L14 3.25A0.5 0.5 0 0 1 13.5 3.75L10.5 3.75A0.5 0.5 0 0 1 10 3.25L10 2.5A0.5 0.5 0 0 1 10.5 2Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M4.5 6.5L4.5 10.5L8.5 10.5"/><path vector-effect="non-scaling-stroke" d="M12 3.75L12 6"/>',
} satisfies IconDrawing;

export default icon;
