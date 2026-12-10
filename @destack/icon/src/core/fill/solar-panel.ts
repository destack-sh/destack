import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled solar-panel core icon. */
const icon = {
    body: '<mask id="cut-solar-panel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 9L20.5 9" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.17 3.5L9.17 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.83 3.5L14.83 14.5" stroke="#000"/></mask><g mask="url(#cut-solar-panel)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 13A1.5 1.5 0 0 1 19 14.5L5 14.5A1.5 1.5 0 0 1 3.5 13L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 14.5L12 18.5"/><path vector-effect="non-scaling-stroke" d="M8 21L16 21"/>',
} satisfies IconDrawing;

export default icon;
