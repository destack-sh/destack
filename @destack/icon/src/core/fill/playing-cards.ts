import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled playing-cards core icon. */
const icon = {
    body: '<mask id="cut-playing-cards" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 15L12 12.5A1.6 1.6 0 0 1 14.5 10.5A1.6 1.6 0 0 1 17 12.5L14.5 15Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-playing-cards)"><path vector-effect="non-scaling-stroke" d="M10.5 3.5L18.5 3.5A1.5 1.5 0 0 1 20 5L20 18A1.5 1.5 0 0 1 18.5 19.5L10.5 19.5A1.5 1.5 0 0 1 9 18L9 5A1.5 1.5 0 0 1 10.5 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 6L5.4 6.9A1.5 1.5 0 0 0 4.3 8.7L7.3 20.3A1.5 1.5 0 0 0 9.1 21.4L13.5 20.25"/>',
} satisfies IconDrawing;

export default icon;
