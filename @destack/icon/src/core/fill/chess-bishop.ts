import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled chess-bishop core icon. */
const icon = {
    body: '<mask id="cut-chess-bishop" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12.5 8.5L14.5 10.5" stroke="#000"/></mask><g mask="url(#cut-chess-bishop)"><path vector-effect="non-scaling-stroke" d="M12 4.5C9.5 6.5 8 8.75 8 11A4 4 0 0 0 16 11C16 8.75 14.5 6.5 12 4.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M7.5 17.5L16.5 17.5L17.5 20.5L6.5 20.5L7.5 17.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M13 3A1 1 0 1 1 11 3A1 1 0 1 1 13 3Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 17.5L10 15L14 15L14.5 17.5M6 20.5L18 20.5"/>',
} satisfies IconDrawing;

export default icon;
