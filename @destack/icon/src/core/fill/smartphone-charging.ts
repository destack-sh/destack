import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled smartphone-charging core icon. */
const icon = {
    body: '<mask id="cut-smartphone-charging" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-smartphone-charging)"><mask id="cut-smartphone" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.85 4.5L13.15 4.5A0.6 0.6 0 0 1 13.75 5.1L13.75 5.15A0.6 0.6 0 0 1 13.15 5.75L10.85 5.75A0.6 0.6 0 0 1 10.25 5.15L10.25 5.1A0.6 0.6 0 0 1 10.85 4.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 19L14 19" stroke="#000"/></mask><g mask="url(#cut-smartphone)"><path vector-effect="non-scaling-stroke" d="M9 2.5L15 2.5A2.5 2.5 0 0 1 17.5 5L17.5 19A2.5 2.5 0 0 1 15 21.5L9 21.5A2.5 2.5 0 0 1 6.5 19L6.5 5A2.5 2.5 0 0 1 9 2.5Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M13.5 2.5L4.5 13.5L11.5 13.5L10.5 21.5L19.5 10.5L12.5 10.5L13.5 2.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
