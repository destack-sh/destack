import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bus-front core icon. */
const icon = {
    body: '<mask id="cut-bus-front" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4 11.5L20 11.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 15A1 1 0 1 1 7 15A1 1 0 1 1 9 15Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17 15A1 1 0 1 1 15 15A1 1 0 1 1 17 15Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 6L15 6" stroke="#000"/></mask><g mask="url(#cut-bus-front)"><path vector-effect="non-scaling-stroke" d="M6.5 3L17.5 3A2.5 2.5 0 0 1 20 5.5L20 16A2.5 2.5 0 0 1 17.5 18.5L6.5 18.5A2.5 2.5 0 0 1 4 16L4 5.5A2.5 2.5 0 0 1 6.5 3Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7 18.5L7 21M17 18.5L17 21"/><path vector-effect="non-scaling-stroke" d="M2.5 7.5L4 7.5M20 7.5L21.5 7.5"/>',
} satisfies IconDrawing;

export default icon;
