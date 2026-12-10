import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled copy-key core icon. */
const icon = {
    body: '<mask id="cut-copy-key" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(15 15) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M19.42 12.35A5.5 5.5 45 1 1 11.65 4.58A5.5 5.5 45 1 1 19.42 12.35Z"/><path vector-effect="non-scaling-stroke" d="M18.19 8.64A2 2 45 1 1 15.36 5.81A2 2 45 1 1 18.19 8.64Z"/><path vector-effect="non-scaling-stroke" d="M11.65 12.35L4.93 19.07M9.17 14.83L11.65 17.3M6.7 17.3L8.46 19.07"/></g></g></mask><g mask="url(#cut-copy-key)"><path vector-effect="non-scaling-stroke" d="M10.5 9L19.5 9A1.5 1.5 0 0 1 21 10.5L21 19.5A1.5 1.5 0 0 1 19.5 21L10.5 21A1.5 1.5 0 0 1 9 19.5L9 10.5A1.5 1.5 0 0 1 10.5 9Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15 9L15 4A1 1 0 0 0 14 3L4 3A1 1 0 0 0 3 4L3 14A1 1 0 0 0 4 15L9 15"/></g>',
} satisfies IconDrawing;

export default icon;
