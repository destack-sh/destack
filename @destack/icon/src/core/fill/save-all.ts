import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled save-all core icon. */
const icon = {
    body: '<mask id="cut-save-all" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 6.5L10 10L16 10L16 6.5M9.5 21L9.5 16L17.5 16L17.5 21" stroke="#000"/></mask><g mask="url(#cut-save-all)"><path vector-effect="non-scaling-stroke" d="M8 6.5L17.5 6.5L21 10L21 19.5A1.5 1.5 0 0 1 19.5 21L8 21A1.5 1.5 0 0 1 6.5 19.5L6.5 8A1.5 1.5 0 0 1 8 6.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3.5 16.5L3.5 5A1.5 1.5 0 0 1 5 3.5L14.5 3.5L17.5 6.5"/>',
} satisfies IconDrawing;

export default icon;
