import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled house core icon. */
const icon = {
    body: '<mask id="cut-house" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 21L10 15.5L14 15.5L14 21" stroke="#000"/></mask><g mask="url(#cut-house)"><path vector-effect="non-scaling-stroke" d="M5 8.83L12 3L19 8.83L19 19.5A1.5 1.5 0 0 1 17.5 21L6.5 21A1.5 1.5 0 0 1 5 19.5L5 8.83Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 10.5L12 3L21 10.5"/>',
} satisfies IconDrawing;

export default icon;
