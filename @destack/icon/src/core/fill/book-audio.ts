import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled book-audio core icon. */
const icon = {
    body: '<mask id="cut-book-audio" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M19 17.5L7 17.5A2 2 0 0 0 5 19.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 8L10 12M12.5 7L12.5 13M15 9L15 11" stroke="#000"/></mask><g mask="url(#cut-book-audio)"><path vector-effect="non-scaling-stroke" d="M5 19.5L5 5.5A2 2 0 0 1 7 3.5L19 3.5L19 21.5L7 21.5A2 2 0 0 1 5 19.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
