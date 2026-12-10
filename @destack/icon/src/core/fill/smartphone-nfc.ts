import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled smartphone-nfc core icon. */
const icon = {
    body: '<mask id="cut-smartphone-nfc" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-smartphone-nfc)"><mask id="cut-smartphone" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.85 4.5L13.15 4.5A0.6 0.6 0 0 1 13.75 5.1L13.75 5.15A0.6 0.6 0 0 1 13.15 5.75L10.85 5.75A0.6 0.6 0 0 1 10.25 5.15L10.25 5.1A0.6 0.6 0 0 1 10.85 4.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 19L14 19" stroke="#000"/></mask><g mask="url(#cut-smartphone)"><path vector-effect="non-scaling-stroke" d="M9 2.5L15 2.5A2.5 2.5 0 0 1 17.5 5L17.5 19A2.5 2.5 0 0 1 15 21.5L9 21.5A2.5 2.5 0 0 1 6.5 19L6.5 5A2.5 2.5 0 0 1 9 2.5Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8.75 8.5A5.5 5.5 0 0 1 8.75 15.5M12.25 6A9 9 0 0 1 12.25 18M15.75 3.5A12.5 12.5 0 0 1 15.75 20.5"/></g><path vector-effect="non-scaling-stroke" d="M16.04 17.75a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
