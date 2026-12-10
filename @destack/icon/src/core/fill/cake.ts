import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cake core icon. */
const icon = {
    body: '<mask id="cut-cake" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5 14.75C6.2 15.55 7.3 15.55 8.5 14.75C9.7 13.95 10.8 13.95 12 14.75C13.2 15.55 14.3 15.55 15.5 14.75C16.7 13.95 17.8 13.95 19 14.75" stroke="#000"/></mask><g mask="url(#cut-cake)"><path vector-effect="non-scaling-stroke" d="M5 18.75L5 12.25A1.5 1.5 0 0 1 6.5 10.75L17.5 10.75A1.5 1.5 0 0 1 19 12.25L19 18.75L5 18.75Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M4 18.75L20 18.75"/><path vector-effect="non-scaling-stroke" d="M8 10.75L8 8.25M12 10.75L12 8.25M16 10.75L16 8.25"/><path vector-effect="non-scaling-stroke" d="M8.9 6A0.9 0.9 0 1 1 7.1 6A0.9 0.9 0 1 1 8.9 6ZM12.9 6A0.9 0.9 0 1 1 11.1 6A0.9 0.9 0 1 1 12.9 6ZM16.9 6A0.9 0.9 0 1 1 15.1 6A0.9 0.9 0 1 1 16.9 6Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
