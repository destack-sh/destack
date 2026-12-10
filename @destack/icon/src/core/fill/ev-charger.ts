import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ev-charger core icon. */
const icon = {
    body: '<mask id="cut-ev-charger" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.75 7.5L8 11L11 11L9.25 14.5" stroke="#000"/></mask><g mask="url(#cut-ev-charger)"><path vector-effect="non-scaling-stroke" d="M4 21.5L4 4.5A1.5 1.5 0 0 1 5.5 3L12.5 3A1.5 1.5 0 0 1 14 4.5L14 21.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 21.5L15.5 21.5"/><path vector-effect="non-scaling-stroke" d="M14 13L16 13A1.5 1.5 0 0 1 17.5 14.5L17.5 17.5A1.5 1.5 0 0 0 20.5 17.5L20.5 8L18 5.5"/>',
} satisfies IconDrawing;

export default icon;
