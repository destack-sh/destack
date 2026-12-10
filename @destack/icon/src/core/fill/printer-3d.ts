import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled printer-3d core icon. */
const icon = {
    body: '<mask id="cut-printer-3d" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 6.5L20.5 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 6.5L10 9L14 9L14 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 9L12 11.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7 17.5L17 17.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 15L15.5 15" stroke="#000"/></mask><g mask="url(#cut-printer-3d)"><path vector-effect="non-scaling-stroke" d="M5 2.5L19 2.5A1.5 1.5 0 0 1 20.5 4L20.5 20A1.5 1.5 0 0 1 19 21.5L5 21.5A1.5 1.5 0 0 1 3.5 20L3.5 4A1.5 1.5 0 0 1 5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
