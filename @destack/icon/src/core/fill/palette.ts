import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled palette core icon. */
const icon = {
    body: '<mask id="cut-palette" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.7 10A1.2 1.2 0 1 1 6.3 10A1.2 1.2 0 1 1 8.7 10ZM12.2 7A1.2 1.2 0 1 1 9.8 7A1.2 1.2 0 1 1 12.2 7ZM16.7 8.5A1.2 1.2 0 1 1 14.3 8.5A1.2 1.2 0 1 1 16.7 8.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-palette)"><path vector-effect="non-scaling-stroke" d="M12 2.75C6.8 2.75 2.75 6.6 2.75 11.65C2.75 16.7 6.6 21.25 11.5 21.25C13.5 21.25 14 19.85 14 18.45C14 16.85 15 15.85 16.6 15.85L18.6 15.85C20.6 15.85 21.6 14.65 21.6 12.35C21.6 6.95 17.6 2.75 12 2.75L12 2.75Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
