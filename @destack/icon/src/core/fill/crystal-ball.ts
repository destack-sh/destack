import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled crystal-ball core icon. */
const icon = {
    body: '<mask id="cut-crystal-ball" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 8A3.5 3.5 0 0 1 12 5.5" stroke="#000"/></mask><g mask="url(#cut-crystal-ball)"><path vector-effect="non-scaling-stroke" d="M19 10A7 7 0 1 1 5 10A7 7 0 1 1 19 10Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7.5 15.5L6 20.5L18 20.5L16.5 15.5"/><path vector-effect="non-scaling-stroke" d="M4.5 20.5L19.5 20.5"/>',
} satisfies IconDrawing;

export default icon;
