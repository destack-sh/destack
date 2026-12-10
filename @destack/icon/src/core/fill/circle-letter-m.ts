import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-letter-m core icon. */
const icon = {
    body: '<mask id="cut-circle-letter-m" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5.5 20L5.5 4L12 14L18.5 4L18.5 20"/></g></g></mask><g mask="url(#cut-circle-letter-m)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
