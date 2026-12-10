import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled key-check core icon. */
const icon = {
    body: '<mask id="cut-key-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-key-check)"><mask id="cut-key" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M18.19 8.64A2 2 45 1 1 15.36 5.81A2 2 45 1 1 18.19 8.64Z" stroke="#000"/></mask><g mask="url(#cut-key)"><path vector-effect="non-scaling-stroke" d="M19.42 12.35A5.5 5.5 45 1 1 11.65 4.58A5.5 5.5 45 1 1 19.42 12.35Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M11.65 12.35L4.93 19.07M9.17 14.83L11.65 17.3M6.7 17.3L8.46 19.07"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
