import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled calendar-sync core icon. */
const icon = {
    body: '<mask id="cut-calendar-sync" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-calendar-sync)"><mask id="cut-calendar" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 10L20.5 10" stroke="#000"/></mask><g mask="url(#cut-calendar)"><path vector-effect="non-scaling-stroke" d="M5 5L19 5A1.5 1.5 0 0 1 20.5 6.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 6.5A1.5 1.5 0 0 1 5 5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 3L8 7M16 3L16 7"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20 11.5A8 8 0 0 0 6.5 6.2L4 8.5M4 4.5L4 8.5L8 8.5M4 12.5A8 8 0 0 0 17.5 17.8L20 15.5M20 19.5L20 15.5L16 15.5"/></g>',
} satisfies IconDrawing;

export default icon;
