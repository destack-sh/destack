import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled table-insert-column core icon. */
const icon = {
    body: '<mask id="cut-table-insert-column" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 3.5L9 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 3.5L15 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 10L12 14" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 12L14 12" stroke="#000"/></mask><g mask="url(#cut-table-insert-column)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
