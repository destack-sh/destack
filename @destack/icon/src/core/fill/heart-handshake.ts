import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled heart-handshake core icon. */
const icon = {
    body: '<mask id="cut-heart-handshake" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 6.5L9.25 9.25A1.75 1.75 0 0 0 11.75 11.75L13.75 10A2.25 2.25 0 0 1 16.75 10L19 12M16 15.5L14.25 13.75M13.5 17.75L11.75 16" stroke="#000"/></mask><g mask="url(#cut-heart-handshake)"><path vector-effect="non-scaling-stroke" d="M12 20.5C6.5 16.75 3 13.5 3 9.25A4.75 4.75 0 0 1 12 6.5A4.75 4.75 0 0 1 21 9.25C21 13.5 17.5 16.75 12 20.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
