import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled table-pivot core icon. */
const icon = {
    body: '<mask id="cut-table-pivot" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 9L20.5 9" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 3.5L9.5 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12.5 13L15 13A2.5 2.5 0 0 1 17.5 15.5L17.5 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 11.5L12.5 13L14 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16 16.5L17.5 18L19 16.5" stroke="#000"/></mask><g mask="url(#cut-table-pivot)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
