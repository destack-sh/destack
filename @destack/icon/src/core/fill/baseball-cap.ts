import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled baseball-cap core icon. */
const icon = {
    body: '<mask id="cut-baseball-cap" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.25 8.75L10.25 15.5" stroke="#000"/></mask><g mask="url(#cut-baseball-cap)"><path vector-effect="non-scaling-stroke" d="M3.5 15.5A6.75 6.75 0 0 1 17 15.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M3.5 15.5L17 15.5C19 15.5 21 16 21.5 17.25C19 18.5 13 19 7.5 17.75C5 17.25 3.5 16.5 3.5 15.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M11 8A0.75 0.75 0 1 1 9.5 8A0.75 0.75 0 1 1 11 8Z"/>',
} satisfies IconDrawing;

export default icon;
