import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tent-tree core icon. */
const icon = {
    body: '<mask id="cut-tent-tree" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 21.5L10 17.5" stroke="#000"/></mask><g mask="url(#cut-tent-tree)"><path vector-effect="non-scaling-stroke" d="M3 21.5L10 10L17 21.5L3 21.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M17.5 10.5A3.5 3.5 0 1 0 17.49 10.5L17.5 10.5Z"/><path vector-effect="non-scaling-stroke" d="M17.5 10.5L17.5 21.5"/>',
} satisfies IconDrawing;

export default icon;
