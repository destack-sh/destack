import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tree-deciduous core icon. */
const icon = {
    body: '<mask id="cut-tree-deciduous" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 16.5L9 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 15L15 13" stroke="#000"/></mask><g mask="url(#cut-tree-deciduous)"><path vector-effect="non-scaling-stroke" d="M8 17.5A4.5 4.5 0 0 1 5.5 9.25A4 4 0 0 1 9.25 3.75A4.25 4.25 0 0 1 14.75 3.75A4 4 0 0 1 18.5 9.25A4.5 4.5 0 0 1 16 17.5L8 17.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 21.5L12 13"/>',
} satisfies IconDrawing;

export default icon;
