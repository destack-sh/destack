import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tool-case core icon. */
const icon = {
    body: '<mask id="cut-tool-case" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M2.5 13.5L21.5 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 12L10.5 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.5 12L13.5 15" stroke="#000"/></mask><g mask="url(#cut-tool-case)"><path vector-effect="non-scaling-stroke" d="M4 8L20 8A1.5 1.5 0 0 1 21.5 9.5L21.5 19A1.5 1.5 0 0 1 20 20.5L4 20.5A1.5 1.5 0 0 1 2.5 19L2.5 9.5A1.5 1.5 0 0 1 4 8Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8.5 8L8.5 5.5A1.5 1.5 0 0 1 10 4L14 4A1.5 1.5 0 0 1 15.5 5.5L15.5 8"/>',
} satisfies IconDrawing;

export default icon;
