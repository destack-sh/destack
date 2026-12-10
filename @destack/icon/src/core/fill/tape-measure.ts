import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tape-measure core icon. */
const icon = {
    body: '<mask id="cut-tape-measure" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12.5 11A2.5 2.5 0 1 1 7.5 11A2.5 2.5 0 1 1 12.5 11Z" stroke="#000"/></mask><g mask="url(#cut-tape-measure)"><path vector-effect="non-scaling-stroke" d="M10 3.5A7.5 7.5 0 0 1 17.5 11L17.5 18.5L10 18.5A7.5 7.5 0 0 1 10 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M17.5 16L21.5 16M21.5 14.5L21.5 17.5"/>',
} satisfies IconDrawing;

export default icon;
