import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled yo-yo core icon. */
const icon = {
    body: '<mask id="cut-yo-yo" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 14A2 2 0 1 1 10 14A2 2 0 1 1 14 14Z" stroke="#000"/></mask><g mask="url(#cut-yo-yo)"><path vector-effect="non-scaling-stroke" d="M19 14A7 7 0 1 1 5 14A7 7 0 1 1 19 14Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 12L12 2.5"/>',
} satisfies IconDrawing;

export default icon;
