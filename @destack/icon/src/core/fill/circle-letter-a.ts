import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-letter-a core icon. */
const icon = {
    body: '<mask id="cut-circle-letter-a" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5.5 20L12 4L18.5 20M8.1 13.5L15.9 13.5"/></g></g></mask><g mask="url(#cut-circle-letter-a)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
