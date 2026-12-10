import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled notebook-text core icon. */
const icon = {
    body: '<mask id="cut-notebook-text" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 8L15 8" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 11.5L15 11.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 15L13 15" stroke="#000"/></mask><g mask="url(#cut-notebook-text)"><path vector-effect="non-scaling-stroke" d="M6.5 2.5L17.5 2.5A1.5 1.5 0 0 1 19 4L19 20A1.5 1.5 0 0 1 17.5 21.5L6.5 21.5A1.5 1.5 0 0 1 5 20L5 4A1.5 1.5 0 0 1 6.5 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 6.5L7 6.5"/><path vector-effect="non-scaling-stroke" d="M3 10.5L7 10.5"/><path vector-effect="non-scaling-stroke" d="M3 14.5L7 14.5"/><path vector-effect="non-scaling-stroke" d="M3 18.5L7 18.5"/>',
} satisfies IconDrawing;

export default icon;
