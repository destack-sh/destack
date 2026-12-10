import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled user-key core icon. */
const icon = {
    body: '<mask id="cut-user-key" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-user-key)"><path vector-effect="non-scaling-stroke" d="M15.75 8A3.75 3.75 0 1 1 8.25 8A3.75 3.75 0 1 1 15.75 8Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5 20.5C5.75 16.75 8.5 14.75 12 14.75C15.5 14.75 18.25 16.75 19 20.5" fill="currentColor"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M19.42 12.35A5.5 5.5 45 1 1 11.65 4.58A5.5 5.5 45 1 1 19.42 12.35Z"/><path vector-effect="non-scaling-stroke" d="M18.19 8.64A2 2 45 1 1 15.36 5.81A2 2 45 1 1 18.19 8.64Z"/><path vector-effect="non-scaling-stroke" d="M11.65 12.35L4.93 19.07M9.17 14.83L11.65 17.3M6.7 17.3L8.46 19.07"/></g>',
} satisfies IconDrawing;

export default icon;
