import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled heater core icon. */
const icon = {
    body: '<mask id="cut-heater" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 12L7.5 17.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 12L10.5 17.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.5 12L13.5 17.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.5 12L16.5 17.5" stroke="#000"/></mask><g mask="url(#cut-heater)"><path vector-effect="non-scaling-stroke" d="M5 9L19 9A1.5 1.5 0 0 1 20.5 10.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 10.5A1.5 1.5 0 0 1 5 9Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 3.5C7.25 4.5 8.75 5.5 8 7"/><path vector-effect="non-scaling-stroke" d="M12 3.5C11.25 4.5 12.75 5.5 12 7"/><path vector-effect="non-scaling-stroke" d="M16 3.5C15.25 4.5 16.75 5.5 16 7"/>',
} satisfies IconDrawing;

export default icon;
