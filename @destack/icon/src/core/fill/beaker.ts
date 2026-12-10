import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled beaker core icon. */
const icon = {
    body: '<mask id="cut-beaker" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.5 15.5L18.5 15.5" stroke="#000"/></mask><g mask="url(#cut-beaker)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L5.5 19A2.5 2.5 0 0 0 8 21.5L16 21.5A2.5 2.5 0 0 0 18.5 19L18.5 2.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M4 2.5L20 2.5"/>',
} satisfies IconDrawing;

export default icon;
