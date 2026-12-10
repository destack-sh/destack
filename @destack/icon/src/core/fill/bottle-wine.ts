import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bottle-wine core icon. */
const icon = {
    body: '<mask id="cut-bottle-wine" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 13.5L16 13.5L16 17.5L8 17.5" stroke="#000"/></mask><g mask="url(#cut-bottle-wine)"><path vector-effect="non-scaling-stroke" d="M10.5 2.5L13.5 2.5L13.5 7C13.5 8.5 16 9.25 16 11.75L16 20.5A1 1 0 0 1 15 21.5L9 21.5A1 1 0 0 1 8 20.5L8 11.75C8 9.25 10.5 8.5 10.5 7L10.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
