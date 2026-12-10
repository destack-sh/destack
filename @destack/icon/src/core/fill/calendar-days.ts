import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled calendar-days core icon. */
const icon = {
    body: '<mask id="cut-calendar-days" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 10L20.5 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 13.5A1 1 0 1 1 7 13.5A1 1 0 1 1 9 13.5ZM13 13.5A1 1 0 1 1 11 13.5A1 1 0 1 1 13 13.5ZM17 13.5A1 1 0 1 1 15 13.5A1 1 0 1 1 17 13.5ZM9 17A1 1 0 1 1 7 17A1 1 0 1 1 9 17ZM13 17A1 1 0 1 1 11 17A1 1 0 1 1 13 17ZM17 17A1 1 0 1 1 15 17A1 1 0 1 1 17 17Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-calendar-days)"><path vector-effect="non-scaling-stroke" d="M5 5L19 5A1.5 1.5 0 0 1 20.5 6.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 6.5A1.5 1.5 0 0 1 5 5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 3L8 7"/><path vector-effect="non-scaling-stroke" d="M16 3L16 7"/>',
} satisfies IconDrawing;

export default icon;
