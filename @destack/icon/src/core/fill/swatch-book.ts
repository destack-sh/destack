import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled swatch-book core icon. */
const icon = {
    body: '<mask id="cut-swatch-book" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 16.75A1.25 1.25 0 1 1 5.5 16.75A1.25 1.25 0 1 1 8 16.75Z" stroke="#000"/></mask><g mask="url(#cut-swatch-book)"><path vector-effect="non-scaling-stroke" d="M5 3.5L8.5 3.5A1.5 1.5 0 0 1 10 5L10 19A1.5 1.5 0 0 1 8.5 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10 9.5L15 4.5A1.5 1.5 0 0 1 17.1 4.5L19.5 6.9A1.5 1.5 0 0 1 19.5 9L10 18.5M10 14L19 14A1.5 1.5 0 0 1 20.5 15.5L20.5 19A1.5 1.5 0 0 1 19 20.5L6.75 20.5"/>',
} satisfies IconDrawing;

export default icon;
