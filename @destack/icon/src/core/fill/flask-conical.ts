import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled flask-conical core icon. */
const icon = {
    body: '<mask id="cut-flask-conical" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 15.5L17 15.5" stroke="#000"/></mask><g mask="url(#cut-flask-conical)"><path vector-effect="non-scaling-stroke" d="M10 2.5L10 9L4.5 19A1.5 1.5 0 0 0 5.8 21.25L18.2 21.25A1.5 1.5 0 0 0 19.5 19L14 9L14 2.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 2.5L15 2.5"/>',
} satisfies IconDrawing;

export default icon;
