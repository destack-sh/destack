import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled dessert core icon. */
const icon = {
    body: '<mask id="cut-dessert" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 10C7.5 8.34 9.5 7 12 7C14.5 7 16.5 8.34 16.5 10M9.5 10L9.5 12.5M14.5 10L14.5 11.5" stroke="#000"/></mask><g mask="url(#cut-dessert)"><path vector-effect="non-scaling-stroke" d="M7.5 10L16.5 10L18.5 17.5L5.5 17.5L7.5 10Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3.5 17.5L20.5 17.5M6.5 20.5L17.5 20.5"/><path vector-effect="non-scaling-stroke" d="M13.5 4.5A1.5 1.5 0 1 1 10.5 4.5A1.5 1.5 0 1 1 13.5 4.5Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
