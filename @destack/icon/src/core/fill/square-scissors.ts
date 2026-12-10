import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-scissors core icon. */
const icon = {
    body: '<mask id="cut-square-scissors" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8.75 6A2.75 2.75 0 1 1 3.25 6A2.75 2.75 0 1 1 8.75 6ZM8.75 18A2.75 2.75 0 1 1 3.25 18A2.75 2.75 0 1 1 8.75 18ZM8.5 7.5L20.5 17M8.5 16.5L20.5 7"/></g></g></mask><g mask="url(#cut-square-scissors)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
