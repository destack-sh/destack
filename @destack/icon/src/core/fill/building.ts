import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled building core icon. */
const icon = {
    body: '<mask id="cut-building" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 6.5L10 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 6.5L15.5 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 10L10 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 10L15.5 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 13.5L10 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 13.5L15.5 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 21.5L10 18L14 18L14 21.5" stroke="#000"/></mask><g mask="url(#cut-building)"><path vector-effect="non-scaling-stroke" d="M6 2.5L18 2.5A1.5 1.5 0 0 1 19.5 4L19.5 20A1.5 1.5 0 0 1 18 21.5L6 21.5A1.5 1.5 0 0 1 4.5 20L4.5 4A1.5 1.5 0 0 1 6 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
