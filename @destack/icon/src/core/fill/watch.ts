import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled watch core icon. */
const icon = {
    body: '<mask id="cut-watch" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 9.5L12 12L13.5 13.5" stroke="#000"/></mask><g mask="url(#cut-watch)"><path vector-effect="non-scaling-stroke" d="M18 12A6 6 0 1 1 6 12A6 6 0 1 1 18 12Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8.5 7.25L9 2.5L15 2.5L15.5 7.25"/><path vector-effect="non-scaling-stroke" d="M8.5 16.75L9 21.5L15 21.5L15.5 16.75"/>',
} satisfies IconDrawing;

export default icon;
