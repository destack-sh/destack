import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled table-cells-split core icon. */
const icon = {
    body: '<mask id="cut-table-cells-split" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 9L20.5 9" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M3.5 15L20.5 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 9L12 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.5 12L9.5 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 12L17.5 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 10.5L6.5 12L8 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16 10.5L17.5 12L16 13.5" stroke="#000"/></mask><g mask="url(#cut-table-cells-split)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
