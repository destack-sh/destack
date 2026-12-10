import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled octagon-pause core icon. */
const icon = {
    body: '<mask id="cut-octagon-pause" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7 4.75L9 4.75A1 1 0 0 1 10 5.75L10 18.25A1 1 0 0 1 9 19.25L7 19.25A1 1 0 0 1 6 18.25L6 5.75A1 1 0 0 1 7 4.75ZM15 4.75L17 4.75A1 1 0 0 1 18 5.75L18 18.25A1 1 0 0 1 17 19.25L15 19.25A1 1 0 0 1 14 18.25L14 5.75A1 1 0 0 1 15 4.75Z"/></g></g></mask><g mask="url(#cut-octagon-pause)"><path vector-effect="non-scaling-stroke" d="M8.56 3.69L15.44 3.69L20.31 8.56L20.31 15.44L15.44 20.31L8.56 20.31L3.69 15.44L3.69 8.56L8.56 3.69Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
