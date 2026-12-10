import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cookie core icon. */
const icon = {
    body: '<mask id="cut-cookie" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 10A1 1 0 1 1 7.5 10A1 1 0 1 1 9.5 10ZM11 15.5A1 1 0 1 1 9 15.5A1 1 0 1 1 11 15.5ZM16 15A1 1 0 1 1 14 15A1 1 0 1 1 16 15Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-cookie)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 12 3.5A3 3 0 0 0 15.5 7A3 3 0 0 0 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
