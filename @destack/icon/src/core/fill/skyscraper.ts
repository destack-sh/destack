import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled skyscraper core icon. */
const icon = {
    body: '<mask id="cut-skyscraper" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.75 9.5L11.25 9.5M8.75 12.5L11.25 12.5M8.75 15.5L11.25 15.5M8.75 18.5L11.25 18.5" stroke="#000"/></mask><g mask="url(#cut-skyscraper)"><path vector-effect="non-scaling-stroke" d="M6.5 21.5L6.5 6.5L13.5 6.5L13.5 21.5L6.5 21.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M13.5 21.5L13.5 11.5L18 11.5L18 21.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10 6.5L10 2.5M4 21.5L20 21.5"/>',
} satisfies IconDrawing;

export default icon;
