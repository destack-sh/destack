import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled wheelbarrow core icon. */
const icon = {
    body: '<mask id="cut-wheelbarrow" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M19.5 18A2.5 2.5 0 1 1 14.5 18A2.5 2.5 0 1 1 19.5 18Z" fill="#000" stroke="#000" stroke-width="4.5"/></mask><g mask="url(#cut-wheelbarrow)"><path vector-effect="non-scaling-stroke" d="M5 8.5L19.5 8.5L16.5 13.5L8 13.5L5 8.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M19.5 18A2.5 2.5 0 1 1 14.5 18A2.5 2.5 0 1 1 19.5 18Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M2.5 6.5L8 13.5L15 16.75M9 13.5L7.5 20"/>',
} satisfies IconDrawing;

export default icon;
