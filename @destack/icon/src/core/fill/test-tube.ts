import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled test-tube core icon. */
const icon = {
    body: '<mask id="cut-test-tube" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 11L14.5 11" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12.9 15.5A0.9 0.9 0 1 1 11.1 15.5A0.9 0.9 0 1 1 12.9 15.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-test-tube)"><path vector-effect="non-scaling-stroke" d="M9.5 2.5L9.5 18A2.5 2.5 0 0 0 14.5 18L14.5 2.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8.5 2.5L15.5 2.5"/>',
} satisfies IconDrawing;

export default icon;
