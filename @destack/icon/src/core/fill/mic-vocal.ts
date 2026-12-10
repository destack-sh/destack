import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mic-vocal core icon. */
const icon = {
    body: '<mask id="cut-mic-vocal" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12.9 5.4L18.6 11.1M15.4 3.65L20.5 8.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.98 11.68L12.32 14.02" stroke="#000"/></mask><g mask="url(#cut-mic-vocal)"><path vector-effect="non-scaling-stroke" d="M20.5 8.25A4.75 4.75 0 1 1 11 8.25A4.75 4.75 0 1 1 20.5 8.25Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M10.97 10.55L4.97 17.27A1.25 1.25 0 0 0 6.73 19.03L13.45 13.03" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
