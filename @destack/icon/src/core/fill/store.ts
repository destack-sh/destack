import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled store core icon. */
const icon = {
    body: '<mask id="cut-store" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 20.5L9.5 15.5L14.5 15.5L14.5 20.5" stroke="#000"/></mask><g mask="url(#cut-store)"><path vector-effect="non-scaling-stroke" d="M3.5 9.5L5 3.5L19 3.5L20.5 9.5L3.5 9.5ZM5 12L5 20.5L19 20.5L19 12" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
