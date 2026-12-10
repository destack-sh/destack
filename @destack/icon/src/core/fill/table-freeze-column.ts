import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled table-freeze-column core icon. */
const icon = {
    body: '<mask id="cut-table-freeze-column" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 3.5L8.5 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.75 3.5L10.75 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.75 10L20.5 10" stroke="#000"/></mask><g mask="url(#cut-table-freeze-column)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
