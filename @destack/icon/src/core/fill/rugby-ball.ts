import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled rugby-ball core icon. */
const icon = {
    body: '<mask id="cut-rugby-ball" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 15L15 9" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 10.5L13.5 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 9L15 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 12L12 15" stroke="#000"/></mask><g mask="url(#cut-rugby-ball)"><path vector-effect="non-scaling-stroke" d="M19 5C21 7 20 13 15.5 17.5C11 22 7 21 5 19C3 17 4 11 8.5 6.5C13 2 17 3 19 5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
