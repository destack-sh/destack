import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled book-headphones core icon. */
const icon = {
    body: '<mask id="cut-book-headphones" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(13 10.5) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M3.5 18L3.5 12A8.5 8.5 0 0 1 20.5 12L20.5 18"/><path vector-effect="non-scaling-stroke" d="M3.5 14L6.5 14A1 1 0 0 1 7.5 15L7.5 19.5A1 1 0 0 1 6.5 20.5L4.5 20.5A1 1 0 0 1 3.5 19.5L3.5 14ZM20.5 14L17.5 14A1 1 0 0 0 16.5 15L16.5 19.5A1 1 0 0 0 17.5 20.5L19.5 20.5A1 1 0 0 0 20.5 19.5L20.5 14Z"/></g></g></mask><g mask="url(#cut-book-headphones)"><mask id="cut-book" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M19 17.5L7 17.5A2 2 0 0 0 5 19.5" stroke="#000"/></mask><g mask="url(#cut-book)"><path vector-effect="non-scaling-stroke" d="M5 19.5L5 5.5A2 2 0 0 1 7 3.5L19 3.5L19 21.5L7 21.5A2 2 0 0 1 5 19.5Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
