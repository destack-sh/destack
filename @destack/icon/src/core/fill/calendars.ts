import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled calendars core icon. */
const icon = {
    body: '<mask id="cut-calendars" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4.97 10.5L19.43 10.5" stroke="#000"/></mask><g mask="url(#cut-calendars)"><path vector-effect="non-scaling-stroke" d="M6.25 6.25L18.15 6.25A1.27 1.27 0 0 1 19.43 7.53L19.43 18.15A1.27 1.27 0 0 1 18.15 19.43L6.25 19.43A1.27 1.27 0 0 1 4.97 18.15L4.97 7.53A1.27 1.27 0 0 1 6.25 6.25Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8.8 4.55L8.8 7.95M15.6 4.55L15.6 7.95"/><path vector-effect="non-scaling-stroke" d="M5.5 3.5L17 3.5"/>',
} satisfies IconDrawing;

export default icon;
