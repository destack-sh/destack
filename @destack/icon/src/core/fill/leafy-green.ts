import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled leafy-green core icon. */
const icon = {
    body: '<mask id="cut-leafy-green" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 20.5L12 12.5M12 15L8.5 11.5M12 15L15.5 11.5" stroke="#000"/></mask><g mask="url(#cut-leafy-green)"><path vector-effect="non-scaling-stroke" d="M4 13A2.07 2.07 0 0 1 5.07 9A2.07 2.07 0 0 1 8 6.07A2.07 2.07 0 0 1 12 5A2.07 2.07 0 0 1 16 6.07A2.07 2.07 0 0 1 18.93 9A2.07 2.07 0 0 1 20 13A8 8 0 0 1 4 13Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
