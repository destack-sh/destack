import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled blender core icon. */
const icon = {
    body: '<mask id="cut-blender" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 7L12 7" stroke="#000"/></mask><g mask="url(#cut-blender)"><path vector-effect="non-scaling-stroke" d="M6.5 3L17.5 3L15.5 13.5L8.5 13.5L6.5 3Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7.5 13.5L16.5 13.5L17.5 21L6.5 21L7.5 13.5Z"/><path vector-effect="non-scaling-stroke" d="M17.25 5.5L19 5.5A1 1 0 0 1 20 6.5L20 10A1 1 0 0 1 19 11L16.5 11"/><path vector-effect="non-scaling-stroke" d="M13.1 17.25A1.1 1.1 0 1 1 10.9 17.25A1.1 1.1 0 1 1 13.1 17.25L13.1 17.25Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
