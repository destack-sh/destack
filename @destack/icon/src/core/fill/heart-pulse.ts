import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled heart-pulse core icon. */
const icon = {
    body: '<mask id="cut-heart-pulse" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 12.5L8.5 12.5L10 10L12.5 15L14 12.5L20.5 12.5" stroke="#000"/></mask><g mask="url(#cut-heart-pulse)"><path vector-effect="non-scaling-stroke" d="M12 20.5C12 20.5 3.5 15.5 3.5 9.25A4.25 4.25 0 0 1 12 7.5A4.25 4.25 0 0 1 20.5 9.25C20.5 15.5 12 20.5 12 20.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
