import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cuboid core icon. */
const icon = {
    body: '<mask id="cut-cuboid" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 8L16 8L16 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16 8L20.5 3.5" stroke="#000"/></mask><g mask="url(#cut-cuboid)"><path vector-effect="non-scaling-stroke" d="M3.5 8L8 3.5L20.5 3.5L20.5 16L16 20.5L3.5 20.5L3.5 8Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
