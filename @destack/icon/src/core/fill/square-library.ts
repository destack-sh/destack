import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-library core icon. */
const icon = {
    body: '<mask id="cut-square-library" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4 3.5L4 20.5M8.5 6.5L8.5 20.5M13 3.5L13 20.5"/><path vector-effect="non-scaling-stroke" d="M16.25 6.5L20 20.5"/></g></g></mask><g mask="url(#cut-square-library)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
