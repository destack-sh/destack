import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled origami core icon. */
const icon = {
    body: '<mask id="cut-origami" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 14.5L12 19.75L14.25 14.5M5 5.5L3 7.25" stroke="#000"/></mask><g mask="url(#cut-origami)"><path vector-effect="non-scaling-stroke" d="M5 5.5L7.75 14.5L10 14.5L14 3.5L14.25 14.5L16.25 14.5L21.5 8.5L18.25 16.25L12 19.75L6 16.25L5 5.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
