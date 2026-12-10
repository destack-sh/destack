import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled amphora core icon. */
const icon = {
    body: '<mask id="cut-amphora" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.75 12L18.25 12" stroke="#000"/></mask><g mask="url(#cut-amphora)"><path vector-effect="non-scaling-stroke" d="M10.5 3.5L13.5 3.5L13.5 6.5C17 7.5 18.5 10 18.5 13C18.5 16.5 15.5 19 13.5 19.5L13.5 20.5L10.5 20.5L10.5 19.5C8.5 19 5.5 16.5 5.5 13C5.5 10 7 7.5 10.5 6.5L10.5 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 3.5L15 3.5M10.5 5L8.25 5A1.75 1.75 0 0 0 6.5 6.75L6.5 9M13.5 5L15.75 5A1.75 1.75 0 0 1 17.5 6.75L17.5 9"/>',
} satisfies IconDrawing;

export default icon;
