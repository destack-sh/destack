import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled flask-round core icon. */
const icon = {
    body: '<mask id="cut-flask-round" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.25 14L17.75 14" stroke="#000"/></mask><g mask="url(#cut-flask-round)"><path vector-effect="non-scaling-stroke" d="M10.5 2.5L10.5 8.7A6.5 6.5 0 1 0 13.5 8.7L13.5 2.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10 2.5L14 2.5"/>',
} satisfies IconDrawing;

export default icon;
