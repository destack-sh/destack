import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled calendar-cog core icon. */
const icon = {
    body: '<mask id="cut-calendar-cog" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 15.25) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17.5 12A5.5 5.5 0 1 1 6.5 12A5.5 5.5 0 1 1 17.5 12ZM12 6.5L12 3.5M16.76 9.25L19.36 7.75M16.76 14.75L19.36 16.25M12 17.5L12 20.5M7.24 14.75L4.64 16.25M7.24 9.25L4.64 7.75"/></g></g></mask><g mask="url(#cut-calendar-cog)"><mask id="cut-calendar" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 10L20.5 10" stroke="#000"/></mask><g mask="url(#cut-calendar)"><path vector-effect="non-scaling-stroke" d="M5 5L19 5A1.5 1.5 0 0 1 20.5 6.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 6.5A1.5 1.5 0 0 1 5 5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 3L8 7M16 3L16 7"/></g>',
} satisfies IconDrawing;

export default icon;
