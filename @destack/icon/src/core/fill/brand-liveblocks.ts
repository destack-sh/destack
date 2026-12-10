import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brand-liveblocks core icon. */
const icon = {
    body: '<mask id="cut-brand-liveblocks" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 16.5L12 7.5L16 16.5" stroke="#000"/></mask><g mask="url(#cut-brand-liveblocks)"><path vector-effect="non-scaling-stroke" d="M3.5 6A2.5 2.5 0 0 1 6 3.5L18 3.5A2.5 2.5 0 0 1 20.5 6L20.5 18A2.5 2.5 0 0 1 18 20.5L6 20.5A2.5 2.5 0 0 1 3.5 18L3.5 6Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
