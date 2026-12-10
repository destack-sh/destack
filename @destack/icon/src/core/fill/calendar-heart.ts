import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled calendar-heart core icon. */
const icon = {
    body: '<mask id="cut-calendar-heart" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 15.25) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 20.5C12 20.5 3.5 15.5 3.5 9.25A4.25 4.25 0 0 1 12 7.5A4.25 4.25 0 0 1 20.5 9.25C20.5 15.5 12 20.5 12 20.5Z"/></g></g></mask><g mask="url(#cut-calendar-heart)"><mask id="cut-calendar" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 10L20.5 10" stroke="#000"/></mask><g mask="url(#cut-calendar)"><path vector-effect="non-scaling-stroke" d="M5 5L19 5A1.5 1.5 0 0 1 20.5 6.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 6.5A1.5 1.5 0 0 1 5 5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 3L8 7M16 3L16 7"/></g>',
} satisfies IconDrawing;

export default icon;
