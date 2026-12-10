import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled backpack core icon. */
const icon = {
    body: '<mask id="cut-backpack" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 21L8.5 15.5L15.5 15.5L15.5 21" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 11L15.5 11" stroke="#000"/></mask><g mask="url(#cut-backpack)"><path vector-effect="non-scaling-stroke" d="M5 10A5 5 0 0 1 10 5L14 5A5 5 0 0 1 19 10L19 19.5A1.5 1.5 0 0 1 17.5 21L6.5 21A1.5 1.5 0 0 1 5 19.5L5 10Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 5L9.5 3.5L14.5 3.5L14.5 5"/>',
} satisfies IconDrawing;

export default icon;
