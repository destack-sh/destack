import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-letter-b core icon. */
const icon = {
    body: '<mask id="cut-circle-letter-b" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7 4L12.5 4A3.75 3.75 0 0 1 12.5 11.5L7 11.5L7 4ZM7 11.5L13.25 11.5A4.25 4.25 0 0 1 13.25 20L7 20L7 11.5Z"/></g></g></mask><g mask="url(#cut-circle-letter-b)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
