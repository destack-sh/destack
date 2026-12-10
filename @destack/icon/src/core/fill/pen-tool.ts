import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pen-tool core icon. */
const icon = {
    body: '<mask id="cut-pen-tool" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 2.5L12 8" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.75 9.75A1.75 1.75 0 1 1 10.25 9.75A1.75 1.75 0 1 1 13.75 9.75Z" stroke="#000"/></mask><g mask="url(#cut-pen-tool)"><path vector-effect="non-scaling-stroke" d="M12 2.5L17.5 10L15 15.5L9 15.5L6.5 10L12 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 18L14.5 18A1 1 0 0 1 15.5 19L15.5 20.5A1 1 0 0 1 14.5 21.5L9.5 21.5A1 1 0 0 1 8.5 20.5L8.5 19A1 1 0 0 1 9.5 18Z"/>',
} satisfies IconDrawing;

export default icon;
