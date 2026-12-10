import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pill-bottle core icon. */
const icon = {
    body: '<mask id="cut-pill-bottle" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 11L12 16" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 13.5L14.5 13.5" stroke="#000"/></mask><g mask="url(#cut-pill-bottle)"><path vector-effect="non-scaling-stroke" d="M6.5 6.5L17.5 6.5L17.5 19.5A2 2 0 0 1 15.5 21.5L8.5 21.5A2 2 0 0 1 6.5 19.5L6.5 6.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6.5 2.5L17.5 2.5A1 1 0 0 1 18.5 3.5L18.5 5.5A1 1 0 0 1 17.5 6.5L6.5 6.5A1 1 0 0 1 5.5 5.5L5.5 3.5A1 1 0 0 1 6.5 2.5Z"/><path vector-effect="non-scaling-stroke" d="M8.5 2.5L8.5 6.5"/><path vector-effect="non-scaling-stroke" d="M12 2.5L12 6.5"/><path vector-effect="non-scaling-stroke" d="M15.5 2.5L15.5 6.5"/>',
} satisfies IconDrawing;

export default icon;
