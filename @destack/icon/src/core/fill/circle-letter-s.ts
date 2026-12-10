import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-letter-s core icon. */
const icon = {
    body: '<mask id="cut-circle-letter-s" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M16.5 6.75C15.75 5 14.25 4 12 4C9.25 4 7.5 5.5 7.5 7.75C7.5 13 16.75 10.75 16.75 16C16.75 18.5 14.75 20 12 20C9.75 20 8 19 7.25 17"/></g></g></mask><g mask="url(#cut-circle-letter-s)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
