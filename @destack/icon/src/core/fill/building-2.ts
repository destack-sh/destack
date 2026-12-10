import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled building-2 core icon. */
const icon = {
    body: '<mask id="cut-building-2" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 7.5L11 7.5M8 11L11 11M8 14.5L11 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 21.5L8.5 18L10.5 18L10.5 21.5" stroke="#000"/></mask><g mask="url(#cut-building-2)"><path vector-effect="non-scaling-stroke" d="M4.5 21.5L4.5 5A1.5 1.5 0 0 1 6 3.5L13 3.5A1.5 1.5 0 0 1 14.5 5L14.5 21.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M14.5 9.5L18 9.5A1.5 1.5 0 0 1 19.5 11L19.5 21.5M2.5 21.5L21.5 21.5"/><path vector-effect="non-scaling-stroke" d="M17 13.5L17 14M17 17L17 17.5"/>',
} satisfies IconDrawing;

export default icon;
