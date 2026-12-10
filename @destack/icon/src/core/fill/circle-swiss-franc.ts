import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-swiss-franc core icon. */
const icon = {
    body: '<mask id="cut-circle-swiss-franc" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M9 20.5L9 3.5L17 3.5M9 11.5L15 11.5M6 16.5L13 16.5"/></g></g></mask><g mask="url(#cut-circle-swiss-franc)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
