import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled calendar-question-mark core icon. */
const icon = {
    body: '<mask id="cut-calendar-question-mark" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 15.25) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8.5 8.5A3.5 3.5 0 1 1 13.4 11.7C12.55 12.1 12 12.95 12 13.9L12 14.75"/></g><path vector-effect="non-scaling-stroke" d="M13.1 18.17a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="#000" stroke="none"/></g></mask><g mask="url(#cut-calendar-question-mark)"><mask id="cut-calendar" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 10L20.5 10" stroke="#000"/></mask><g mask="url(#cut-calendar)"><path vector-effect="non-scaling-stroke" d="M5 5L19 5A1.5 1.5 0 0 1 20.5 6.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 6.5A1.5 1.5 0 0 1 5 5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 3L8 7M16 3L16 7"/></g>',
} satisfies IconDrawing;

export default icon;
