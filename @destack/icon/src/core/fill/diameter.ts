import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled diameter core icon. */
const icon = {
    body: '<mask id="cut-diameter" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 17L17 7" stroke="#000"/></mask><g mask="url(#cut-diameter)"><path vector-effect="non-scaling-stroke" d="M19 12A7 7 0 1 1 5 12A7 7 0 1 1 19 12Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3.5 3.5L6 6"/><path vector-effect="non-scaling-stroke" d="M18 18L20.5 20.5"/>',
} satisfies IconDrawing;

export default icon;
