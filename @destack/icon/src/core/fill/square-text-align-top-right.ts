import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-text-align-top-right core icon. */
const icon = {
    body: '<mask id="cut-square-text-align-top-right" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 7.5L17 7.5M11 10L17 10" stroke="#000"/></mask><g mask="url(#cut-square-text-align-top-right)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
