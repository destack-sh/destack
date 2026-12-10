import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled building-complex core icon. */
const icon = {
    body: '<mask id="cut-building-complex" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 12L8 12M6 15.5L8 15.5M16 7L18 7M16 10.5L18 10.5M16 14L18 14M16 17.5L18 17.5" stroke="#000"/></mask><g mask="url(#cut-building-complex)"><path vector-effect="non-scaling-stroke" d="M4.5 8L9.5 8A1.5 1.5 0 0 1 11 9.5L11 20A1.5 1.5 0 0 1 9.5 21.5L4.5 21.5A1.5 1.5 0 0 1 3 20L3 9.5A1.5 1.5 0 0 1 4.5 8ZM14.5 3L19.5 3A1.5 1.5 0 0 1 21 4.5L21 20A1.5 1.5 0 0 1 19.5 21.5L14.5 21.5A1.5 1.5 0 0 1 13 20L13 4.5A1.5 1.5 0 0 1 14.5 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
