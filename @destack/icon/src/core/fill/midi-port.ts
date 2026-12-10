import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled midi-port core icon. */
const icon = {
    body: '<mask id="cut-midi-port" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 11.5A1 1 0 1 1 6.5 11.5A1 1 0 1 1 8.5 11.5ZM17.5 11.5A1 1 0 1 1 15.5 11.5A1 1 0 1 1 17.5 11.5ZM10 15.5A1 1 0 1 1 8 15.5A1 1 0 1 1 10 15.5ZM16 15.5A1 1 0 1 1 14 15.5A1 1 0 1 1 16 15.5ZM13 17A1 1 0 1 1 11 17A1 1 0 1 1 13 17Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-midi-port)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
