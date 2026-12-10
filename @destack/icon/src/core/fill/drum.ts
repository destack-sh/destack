import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled drum core icon. */
const icon = {
    body: '<mask id="cut-drum" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 13.5L6.5 19.5L9.5 13.5L12.5 20.5L15.5 13.5L18.5 19.5L20.5 15.5" stroke="#000"/></mask><g mask="url(#cut-drum)"><path vector-effect="non-scaling-stroke" d="M3.5 10C3.5 8.05 7.3 6.5 12 6.5C16.7 6.5 20.5 8.05 20.5 10C20.5 11.95 16.7 13.5 12 13.5C7.3 13.5 3.5 11.95 3.5 10Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M3.5 10L3.5 17C3.5 18.95 7.3 20.5 12 20.5C16.7 20.5 20.5 18.95 20.5 17L20.5 10" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 7.5L4 2.5M14.5 7.5L20 2.5"/>',
} satisfies IconDrawing;

export default icon;
