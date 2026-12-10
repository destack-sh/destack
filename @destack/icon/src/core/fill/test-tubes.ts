import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled test-tubes core icon. */
const icon = {
    body: '<mask id="cut-test-tubes" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 11L10 11M15 11L19 11" stroke="#000"/></mask><g mask="url(#cut-test-tubes)"><path vector-effect="non-scaling-stroke" d="M6 2.5L6 17.5A2 2 0 0 0 10 17.5L10 2.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15 2.5L15 17.5A2 2 0 0 0 19 17.5L19 2.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M4.5 2.5L10.5 2.5"/><path vector-effect="non-scaling-stroke" d="M13.5 2.5L19.5 2.5"/>',
} satisfies IconDrawing;

export default icon;
