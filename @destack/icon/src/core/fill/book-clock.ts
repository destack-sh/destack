import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled book-clock core icon. */
const icon = {
    body: '<mask id="cut-book-clock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(13 10.5) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z"/><path vector-effect="non-scaling-stroke" d="M12 6.75L12 12L15.25 13.88"/><path vector-effect="non-scaling-stroke" d="M12.6 4.85A0.6 0.6 0 1 1 11.4 4.85A0.6 0.6 0 1 1 12.6 4.85ZM12.6 19.15A0.6 0.6 0 1 1 11.4 19.15A0.6 0.6 0 1 1 12.6 19.15ZM19.75 12A0.6 0.6 0 1 1 18.55 12A0.6 0.6 0 1 1 19.75 12ZM5.45 12A0.6 0.6 0 1 1 4.25 12A0.6 0.6 0 1 1 5.45 12Z" fill="#000" stroke="none"/></g></g></mask><g mask="url(#cut-book-clock)"><mask id="cut-book" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M19 17.5L7 17.5A2 2 0 0 0 5 19.5" stroke="#000"/></mask><g mask="url(#cut-book)"><path vector-effect="non-scaling-stroke" d="M5 19.5L5 5.5A2 2 0 0 1 7 3.5L19 3.5L19 21.5L7 21.5A2 2 0 0 1 5 19.5Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
