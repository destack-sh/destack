import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bird core icon. */
const icon = {
    body: '<mask id="cut-bird" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.9 7.25A0.9 0.9 0 1 1 15.1 7.25A0.9 0.9 0 1 1 16.9 7.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bird)"><path vector-effect="non-scaling-stroke" d="M3.5 18L12 18A8 8 0 0 0 20 10L20 7.5A4 4 0 0 0 12.75 5.2L2.5 20" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M20 7.5L22 8L20 8.5M10 18L10 21M14 17.75L14 21M7 18A6 6 0 0 0 10.85 7.4"/>',
} satisfies IconDrawing;

export default icon;
