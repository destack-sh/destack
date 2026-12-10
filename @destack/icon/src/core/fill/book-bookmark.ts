import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled book-bookmark core icon. */
const icon = {
    body: '<mask id="cut-book-bookmark" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M19 17.5L7 17.5A2 2 0 0 0 5 19.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13 3.5L13 10.5L15 9L17 10.5L17 3.5" stroke="#000"/></mask><g mask="url(#cut-book-bookmark)"><path vector-effect="non-scaling-stroke" d="M5 19.5L5 5.5A2 2 0 0 1 7 3.5L19 3.5L19 21.5L7 21.5A2 2 0 0 1 5 19.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
