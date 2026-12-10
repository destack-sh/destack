import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled spell-book core icon. */
const icon = {
    body: '<mask id="cut-spell-book" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 6.5C12.25 8.25 13 9 14.75 9.25C13 9.5 12.25 10.25 12 12C11.75 10.25 11 9.5 9.25 9.25C11 9 11.75 8.25 12 6.5Z" stroke="#000"/></mask><g mask="url(#cut-spell-book)"><path vector-effect="non-scaling-stroke" d="M5 19.5L5 5.5A2 2 0 0 1 7 3.5L19 3.5L19 17.5L7 17.5A2 2 0 0 0 7 21.5L19 21.5L19 17.5" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
