import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled book-star core icon. */
const icon = {
    body: '<mask id="cut-book-star" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(13 10.5) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3.5L14.35 9.26L20.56 9.72L15.8 13.74L17.29 19.78L12 16.5L6.71 19.78L8.2 13.74L3.44 9.72L9.65 9.26L12 3.5Z"/></g></g></mask><g mask="url(#cut-book-star)"><mask id="cut-book" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M19 17.5L7 17.5A2 2 0 0 0 5 19.5" stroke="#000"/></mask><g mask="url(#cut-book)"><path vector-effect="non-scaling-stroke" d="M5 19.5L5 5.5A2 2 0 0 1 7 3.5L19 3.5L19 21.5L7 21.5A2 2 0 0 1 5 19.5Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
