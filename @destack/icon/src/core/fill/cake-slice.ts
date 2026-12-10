import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cake-slice core icon. */
const icon = {
    body: '<mask id="cut-cake-slice" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 13L20.5 10M3.5 16.5L20.5 13.5" stroke="#000"/></mask><g mask="url(#cut-cake-slice)"><path vector-effect="non-scaling-stroke" d="M3.5 13L14.5 7.5L20.5 10L20.5 17L3.5 20L3.5 13Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M15.5 6A1.75 1.75 0 1 1 12 6A1.75 1.75 0 1 1 15.5 6Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
