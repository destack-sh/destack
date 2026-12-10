import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled monitor-dot core icon. */
const icon = {
    body: '<mask id="cut-monitor-dot" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 6a4.75 4.75 0 1 1 -9.5 0a4.75 4.75 0 1 1 9.5 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-monitor-dot)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15A1.5 1.5 0 0 1 20 16.5L4 16.5A1.5 1.5 0 0 1 2.5 15L2.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8 21L16 21"/><path vector-effect="non-scaling-stroke" d="M12 16.5L12 21"/></g><path vector-effect="non-scaling-stroke" d="M21 6a3 3 0 1 1 -6 0a3 3 0 1 1 6 0Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
