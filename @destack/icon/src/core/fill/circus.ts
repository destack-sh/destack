import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circus core icon. */
const icon = {
    body: '<mask id="cut-circus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 20.5L12 14.5L14 20.5M8.5 11L8.5 20.5M15.5 11L15.5 20.5" stroke="#000"/></mask><g mask="url(#cut-circus)"><path vector-effect="non-scaling-stroke" d="M3.5 11C6.83 9.67 9.67 7.5 12 4.5C14.33 7.5 17.17 9.67 20.5 11L3.5 11Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5 11L5 20.5L19 20.5L19 11" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 4.5L12 2.5L14.5 3.5L12 4.5"/>',
} satisfies IconDrawing;

export default icon;
