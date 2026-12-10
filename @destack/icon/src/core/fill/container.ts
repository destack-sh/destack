import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled container core icon. */
const icon = {
    body: '<mask id="cut-container" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 9.5L6 14.5M9 9.5L9 14.5M12 9.5L12 14.5M15 9.5L15 14.5M18.5 6.5L18.5 17.5" stroke="#000"/></mask><g mask="url(#cut-container)"><path vector-effect="non-scaling-stroke" d="M3.5 6.5L20.5 6.5A1 1 0 0 1 21.5 7.5L21.5 16.5A1 1 0 0 1 20.5 17.5L3.5 17.5A1 1 0 0 1 2.5 16.5L2.5 7.5A1 1 0 0 1 3.5 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
