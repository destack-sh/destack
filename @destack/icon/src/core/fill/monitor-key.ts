import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled monitor-key core icon. */
const icon = {
    body: '<mask id="cut-monitor-key" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 10) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M19.42 12.35A5.5 5.5 45 1 1 11.65 4.58A5.5 5.5 45 1 1 19.42 12.35Z"/><path vector-effect="non-scaling-stroke" d="M18.19 8.64A2 2 45 1 1 15.36 5.81A2 2 45 1 1 18.19 8.64Z"/><path vector-effect="non-scaling-stroke" d="M11.65 12.35L4.93 19.07M9.17 14.83L11.65 17.3M6.7 17.3L8.46 19.07"/></g></g></mask><g mask="url(#cut-monitor-key)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15A1.5 1.5 0 0 1 20 16.5L4 16.5A1.5 1.5 0 0 1 2.5 15L2.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8 21L16 21"/><path vector-effect="non-scaling-stroke" d="M12 16.5L12 21"/></g>',
} satisfies IconDrawing;

export default icon;
