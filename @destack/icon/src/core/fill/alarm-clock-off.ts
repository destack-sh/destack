import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled alarm-clock-off core icon. */
const icon = {
    body: '<mask id="cut-alarm-clock-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-alarm-clock-off)"><mask id="cut-alarm-clock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 9.5L12 13L14.5 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.75 18.5L5 20.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.25 18.5L19 20.75" stroke="#000"/></mask><g mask="url(#cut-alarm-clock)"><path vector-effect="non-scaling-stroke" d="M19.5 13A7.5 7.5 0 1 1 4.5 13A7.5 7.5 0 1 1 19.5 13Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.71 8.67A10.25 10.25 0 0 1 7.67 3.71"/><path vector-effect="non-scaling-stroke" d="M16.33 3.71A10.25 10.25 0 0 1 21.29 8.67"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
