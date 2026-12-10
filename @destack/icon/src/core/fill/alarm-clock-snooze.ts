import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled alarm-clock-snooze core icon. */
const icon = {
    body: '<mask id="cut-alarm-clock-snooze" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 10.5L14 10.5L10 15.5L14 15.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.75 18.5L5 20.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.25 18.5L19 20.75" stroke="#000"/></mask><g mask="url(#cut-alarm-clock-snooze)"><path vector-effect="non-scaling-stroke" d="M19.5 13A7.5 7.5 0 1 1 4.5 13A7.5 7.5 0 1 1 19.5 13Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.71 8.67A10.25 10.25 0 0 1 7.67 3.71"/><path vector-effect="non-scaling-stroke" d="M16.33 3.71A10.25 10.25 0 0 1 21.29 8.67"/>',
} satisfies IconDrawing;

export default icon;
