import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bank core icon. */
const icon = {
    body: '<mask id="cut-bank" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.1 7.75A1.1 1.1 0 1 1 10.9 7.75A1.1 1.1 0 1 1 13.1 7.75L13.1 7.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bank)"><path vector-effect="non-scaling-stroke" d="M3.5 10.5L20.5 10.5L12 3L3.5 10.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 21.5L21 21.5M5 18.5L19 18.5M6 18.5L6 10.5M10 18.5L10 10.5M14 18.5L14 10.5M18 18.5L18 10.5"/>',
} satisfies IconDrawing;

export default icon;
