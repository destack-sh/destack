import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled monitor-speaker core icon. */
const icon = {
    body: '<mask id="cut-monitor-speaker" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M20.5 14A1.5 1.5 0 1 1 17.5 14A1.5 1.5 0 1 1 20.5 14Z" stroke="#000"/></mask><g mask="url(#cut-monitor-speaker)"><path vector-effect="non-scaling-stroke" d="M4 4L13 4A1.5 1.5 0 0 1 14.5 5.5L14.5 12A1.5 1.5 0 0 1 13 13.5L4 13.5A1.5 1.5 0 0 1 2.5 12L2.5 5.5A1.5 1.5 0 0 1 4 4Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M17.5 4L20.5 4A1 1 0 0 1 21.5 5L21.5 18A1 1 0 0 1 20.5 19L17.5 19A1 1 0 0 1 16.5 18L16.5 5A1 1 0 0 1 17.5 4Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6 17L11 17M8.5 13.5L8.5 17"/>',
} satisfies IconDrawing;

export default icon;
