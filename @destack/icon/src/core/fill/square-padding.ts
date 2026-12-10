import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-padding core icon. */
const icon = {
    body: '<mask id="cut-square-padding" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 7.5L16.5 7.5M7.5 16.5L16.5 16.5M7.5 7.5L7.5 16.5M16.5 7.5L16.5 16.5" stroke="#000"/></mask><g mask="url(#cut-square-padding)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
